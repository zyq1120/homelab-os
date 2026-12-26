package main

// ZTE AP station attribution via Telnet. The downstream ZTE APs emit the
// household WiFi but the Ruijie eWeb API reports every terminal as wired
// with empty SSID/RSSI, so per-AP attribution was unknown. The E2633 at
// the configured host exposes `wlandiagcli show stainfo {0|1}` over its
// factory Telnet shell: associated station MAC, RSSI, band and link rate.
//
// Credentials: permanent root login is tried first (effective after the
// AP reboots with the saved factory setting). Until then the temporary
// factory credentials rotate, so on login failure the collector re-runs
// the zteonu helper (path from config, default <dataDir>/zteonu) with the
// AP web password read from a 600-permission file and parses the fresh
// temp credentials from its output. No credential is stored in the repo
// or returned by the API. Any failure degrades to "attribution unknown".

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type zteStation struct {
	MAC       string
	RSSI      int
	Band      string // "2.4g" | "5g"
	LinkMbps  int
	Mode      string
	APLabel   string
	APHost    string
	SSID      string
}

type zteAPCollector struct {
	mu       sync.Mutex
	cached   map[string]zteStation
	cachedAt time.Time
	lastTry  time.Time
	lastErr  string
}

var zteAPGlobal = &zteAPCollector{}

func (a *Agent) zteAPConfig() (host, label, ssid, passFile, helper, iface string, configured bool) {
	cfg := a.siteConfig().ZteAP
	host = strings.TrimSpace(cfg.Host)
	if host == "" {
		host = "192.168.110.14"
	}
	label = strings.TrimSpace(cfg.Label)
	if label == "" {
		label = "中兴 E2633 AP"
	}
	ssid = strings.TrimSpace(cfg.SSID)
	passFile = strings.TrimSpace(cfg.PasswordFile)
	if passFile == "" {
		passFile = filepath.Join(activeDataDir(), "zte.pass")
	}
	helper = strings.TrimSpace(cfg.HelperPath)
	if helper == "" {
		helper = filepath.Join(activeDataDir(), "zteonu")
	}
	iface = strings.TrimSpace(cfg.Iface)
	if iface == "" {
		iface = "eth2"
	}
	if _, err := os.Stat(passFile); err != nil {
		return host, label, ssid, passFile, helper, iface, false
	}
	return host, label, ssid, passFile, helper, iface, true
}

var zteStaRe = regexp.MustCompile(`(?m)^wlan(5g)?\d+\s+([0-9a-fA-F:]{17})\s+(-\d+)\s+(\d+)\s+\d+\s+\d+\s+(\S+)\s+\S+\s+(\d+)\s+(\d+)`)

func parseZteStainfo(out, label, ssid string) map[string]zteStation {
	stations := map[string]zteStation{}
	for _, m := range zteStaRe.FindAllStringSubmatch(out, -1) {
		band := "2.4g"
		if m[1] == "5g" {
			band = "5g"
		}
		rssi, _ := strconv.Atoi(m[3])
		txKbps, _ := strconv.Atoi(m[6])
		mac := strings.ToUpper(m[2])
		stations[mac] = zteStation{
			MAC: mac, RSSI: rssi, Band: band, LinkMbps: txKbps / 1000,
			Mode: m[5], APLabel: label, SSID: ssid,
		}
	}
	return stations
}

// telnetSession logs in and runs commands, returning combined output.
func telnetSession(ctx context.Context, host, user, pass string, cmds []string) (string, error) {
	return telnetSessionPort(ctx, host, "23", user, pass, cmds)
}

func telnetSessionPort(ctx context.Context, host, port, user, pass string, cmds []string) (string, error) {
	d := net.Dialer{Timeout: 4 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	if err != nil {
		return "", err
	}
	defer conn.Close()
	var buf strings.Builder
	// readUntil searches only data received after the call starts. The
	// login banner already contains the "/ #" shell prompt, so searching
	// the cumulative buffer made every command return instantly before
	// its output arrived and stainfo parsing always found 0 stations.
	readUntil := func(needle string, timeout time.Duration) bool {
		mark := buf.Len()
		deadline := time.Now().Add(timeout)
		tmp := make([]byte, 8192)
		for time.Now().Before(deadline) {
			_ = conn.SetReadDeadline(time.Now().Add(600 * time.Millisecond))
			n, err := conn.Read(tmp)
			if n > 0 {
				buf.Write(tmp[:n])
				if strings.Contains(buf.String()[mark:], needle) {
					return true
				}
			}
			if err != nil {
				if ne, ok := err.(net.Error); ok && ne.Timeout() {
					continue
				}
				return strings.Contains(buf.String()[mark:], needle)
			}
		}
		return strings.Contains(buf.String()[mark:], needle)
	}
	if !readUntil("Login:", 5*time.Second) {
		return buf.String(), errors.New("telnet login prompt not seen")
	}
	if _, err := conn.Write([]byte(user + "\n")); err != nil {
		return buf.String(), err
	}
	if !readUntil("Password:", 5*time.Second) {
		return buf.String(), errors.New("telnet password prompt not seen")
	}
	if _, err := conn.Write([]byte(pass + "\n")); err != nil {
		return buf.String(), err
	}
	// Wrong credentials bounce back to a fresh "Login:" prompt; fail
	// fast on that instead of burning the full timeout (the permanent
	// login is expected to fail until the AP reboots).
	mark := buf.Len()
	deadline := time.Now().Add(6 * time.Second)
	tmp := make([]byte, 8192)
	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(time.Now().Add(600 * time.Millisecond))
		n, err := conn.Read(tmp)
		if n > 0 {
			buf.Write(tmp[:n])
			fresh := buf.String()[mark:]
			if strings.Contains(fresh, "/ #") {
				goto loggedIn
			}
			if strings.Contains(fresh, "Login:") {
				return buf.String(), errors.New("telnet login failed")
			}
		}
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			break
		}
	}
	return buf.String(), errors.New("telnet login failed")
loggedIn:
	for _, c := range cmds {
		if _, err := conn.Write([]byte(c + "\n")); err != nil {
			return buf.String(), err
		}
		// stainfo output ends with the shell prompt; wait for it, but do
		// not hang forever on a slow radio query.
		readUntil("/ #", 8*time.Second)
	}
	return buf.String(), nil
}

var zteTempCredRe = regexp.MustCompile(`temp user: (\S+), pass: (\S+)`)

// refreshTempCreds re-runs the zteonu helper to open factory Telnet and
// returns the fresh temporary credentials it prints.
func refreshTempCreds(ctx context.Context, helper, host, passFile, iface string) (string, string, error) {
	passBytes, err := os.ReadFile(passFile)
	if err != nil {
		return "", "", err
	}
	if _, err := os.Stat(helper); err != nil {
		return "", "", fmt.Errorf("zteonu helper missing: %w", err)
	}
	cmd := exec.CommandContext(ctx, helper,
		"-i", host, "--port", "80", "-u", "user",
		"-p", strings.TrimSpace(string(passBytes)), "--iface", iface)
	out, err := cmd.CombinedOutput()
	m := zteTempCredRe.FindSubmatch(out)
	if m == nil {
		if err != nil {
			return "", "", fmt.Errorf("zteonu helper failed: %w", err)
		}
		return "", "", errors.New("zteonu helper returned no temp credentials")
	}
	return string(m[1]), string(m[2]), nil
}

func (a *Agent) zteStations(ctx context.Context) map[string]zteStation {
	host, label, ssid, passFile, helper, iface, configured := a.zteAPConfig()
	if !configured {
		return nil
	}
	c := zteAPGlobal
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cached != nil && time.Since(c.cachedAt) < 30*time.Second {
		return c.cached
	}
	// Failure backoff: the Ruijie status cache expires every 4s, and
	// re-running the factory helper that often risks locking the AP's
	// login session. Retry at most every 30s, serving stale-or-nil.
	if c.lastErr != "" && time.Since(c.lastTry) < 30*time.Second {
		return c.cached
	}
	c.lastTry = time.Now()
	cmds := []string{"wlandiagcli show stainfo 0", "wlandiagcli show stainfo 1"}
	// Permanent factory login first; temp credentials via helper second.
	out, err := telnetSession(ctx, host, "root", "Zte521", cmds)
	if err != nil || !strings.Contains(out, "stainfo") {
		user, pass, herr := refreshTempCreds(ctx, helper, host, passFile, iface)
		if herr != nil {
			c.lastErr = herr.Error()
			return c.cached // stale-or-nil: attribution degrades to unknown
		}
		out, err = telnetSession(ctx, host, user, pass, cmds)
		if err != nil {
			c.lastErr = err.Error()
			return c.cached
		}
	}
	stations := parseZteStainfo(out, label, ssid)
	for k, v := range stations { v.APHost = host; stations[k] = v }
	if len(stations) == 0 && !strings.Contains(out, "stas hung") {
		c.lastErr = "stainfo returned no stations"
		return c.cached
	}
	c.cached, c.cachedAt, c.lastErr = stations, time.Now(), ""
	return stations
}

// applyZteAttribution merges AP station data into Ruijie terminals by MAC.
func applyZteAttribution(st *ruijieStatus, stations map[string]zteStation) int {
	if st == nil || len(stations) == 0 {
		return 0
	}
	matched := 0
	for i := range st.Terminals {
		s, ok := stations[strings.ToUpper(strings.TrimSpace(st.Terminals[i].MAC))]
		if !ok {
			continue
		}
		matched++
		st.Terminals[i].APLabel = s.APLabel
		st.Terminals[i].APHost = s.APHost
		st.Terminals[i].Band = s.Band
		st.Terminals[i].RSSI = strconv.Itoa(s.RSSI)
		st.Terminals[i].LinkMbps = s.LinkMbps
		if s.SSID != "" {
			st.Terminals[i].SSID = s.SSID
		}
	}
	return matched
}

// zteMeshAPs lists configured Mesh sub-APs with a live ping check from
// the collection interface. Online means ICMP answered just now; a
// sub-AP that stopped answering stays listed, marked offline, rather
// than silently vanishing from the topology.
func (a *Agent) zteMeshAPs(ctx context.Context) []meshAP {
	cfg := a.siteConfig().ZteAP
	if len(cfg.MeshChildren) == 0 {
		return nil
	}
	parent, _, _, _, _, iface, _ := a.zteAPConfig()
	out := make([]meshAP, 0, len(cfg.MeshChildren))
	for _, ch := range cfg.MeshChildren {
		host := strings.TrimSpace(ch.Host)
		if host == "" {
			continue
		}
		label := strings.TrimSpace(ch.Label)
		if label == "" {
			label = "中兴 Mesh 子 AP"
		}
		pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := exec.CommandContext(pingCtx, "ping", "-c", "1", "-W", "1", "-I", iface, host).Run()
		cancel()
		out = append(out, meshAP{
			ID: "zte-mesh-" + strings.ReplaceAll(host, ".", "-"),
			Host: host, Label: label, Model: strings.TrimSpace(ch.Model),
			ParentHost: parent, Note: strings.TrimSpace(ch.Note),
			Source: "主 AP Web 拓扑", Online: err == nil,
		})
	}
	return out
}
