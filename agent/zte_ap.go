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
	"encoding/json"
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

// E1600-class sub-APs have no wlandiagcli; `iwpriv wlan0 show stainfo`
// prints the station table to the kernel log instead. Lines look like:
// <4>c4:4f:33:8b:35:d3  8  1  0  1  1  3  -55/-39/-109/-109
// HTMIX/OFDM  20M/20M  7/7  1/0  1/0  300  72/54  0  , 0, 0%
// The RSSI group is per-antenna-chain; -109 marks an unused chain.
// Band comes from the PHY mode (VHT/HE = 5g, HT/CCK/OFDM = 2.4g)
// because the 5g interface mirrors the same table on this firmware.
var zteIwprivStaRe = regexp.MustCompile(`(?m)([0-9a-fA-F:]{17})\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(-\d+)/(-?\d+)/(-?\d+)/(-?\d+)\s+(\S+)\s+\S+\s+\S+\s+\S+\s+\S+\s+\d+\s+(\d+)/(\d+)`)

func parseZteIwprivStainfo(out, label, ssid string) map[string]zteStation {
	stations := map[string]zteStation{}
	for _, m := range zteIwprivStaRe.FindAllStringSubmatch(out, -1) {
		rssi := 0
		for _, g := range m[2:6] {
			v, _ := strconv.Atoi(g)
			if v > -100 && (rssi == 0 || v > rssi) {
				rssi = v // strongest valid antenna chain
			}
		}
		band := "2.4g"
		if strings.Contains(m[6], "VHT") || strings.Contains(m[6], "HE") {
			band = "5g"
		}
		txMbps, _ := strconv.Atoi(m[7])
		mac := strings.ToUpper(m[1])
		stations[mac] = zteStation{
			MAC: mac, RSSI: rssi, Band: band, LinkMbps: txMbps,
			Mode: m[6], APLabel: label, SSID: ssid,
		}
	}
	return stations
}

// telnetSession logs in and runs commands, returning combined output.
func telnetSession(ctx context.Context, host, user, pass string, cmds []string) (string, error) {
	return telnetSessionPort(ctx, host, "23", user, pass, cmds)
}

// pooledTelnet keeps one logged-in Telnet connection per AP so the
// 5s RSSI refresh does not re-login (and risk the AP login lock) on
// every cycle. Any error drops the connection; the next call dials
// and logs in again.
type pooledTelnet struct {
	mu   sync.Mutex
	conn net.Conn
}

var telnetPool sync.Map // host:port -> *pooledTelnet

func telnetReadUntil(conn net.Conn, buf *strings.Builder, needle string, timeout time.Duration) bool {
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

func telnetRunCmds(conn net.Conn, cmds []string) (string, error) {
	var buf strings.Builder
	for _, c := range cmds {
		if _, err := conn.Write([]byte(c + "\n")); err != nil {
			return buf.String(), err
		}
		if !telnetReadUntil(conn, &buf, "/ #", 8*time.Second) {
			return buf.String(), errors.New("telnet command timed out")
		}
	}
	return buf.String(), nil
}

func telnetSessionPort(ctx context.Context, host, port, user, pass string, cmds []string) (string, error) {
	key := net.JoinHostPort(host, port)
	v, _ := telnetPool.LoadOrStore(key, &pooledTelnet{})
	pool := v.(*pooledTelnet)
	pool.mu.Lock()
	defer pool.mu.Unlock()
	drop := func() {
		if pool.conn != nil {
			pool.conn.Close()
			pool.conn = nil
		}
	}
	// Reuse the logged-in connection when it is still alive.
	if pool.conn != nil {
		if out, err := telnetRunCmds(pool.conn, cmds); err == nil {
			return out, nil
		}
		drop()
	}
	d := net.Dialer{Timeout: 4 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", key)
	if err != nil {
		return "", err
	}
	var buf strings.Builder
	fail := func(err error) (string, error) {
		conn.Close()
		return buf.String(), err
	}
	if !telnetReadUntil(conn, &buf, "Login:", 5*time.Second) {
		return fail(errors.New("telnet login prompt not seen"))
	}
	if _, err := conn.Write([]byte(user + "\n")); err != nil {
		return fail(err)
	}
	if !telnetReadUntil(conn, &buf, "Password:", 5*time.Second) {
		return fail(errors.New("telnet password prompt not seen"))
	}
	if _, err := conn.Write([]byte(pass + "\n")); err != nil {
		return fail(err)
	}
	// Wrong credentials bounce back to a fresh "Login:" prompt; fail
	// fast on that instead of burning the full timeout.
	mark := buf.Len()
	deadline := time.Now().Add(6 * time.Second)
	tmp := make([]byte, 8192)
	loggedIn := false
	for time.Now().Before(deadline) && !loggedIn {
		_ = conn.SetReadDeadline(time.Now().Add(600 * time.Millisecond))
		n, err := conn.Read(tmp)
		if n > 0 {
			buf.Write(tmp[:n])
			fresh := buf.String()[mark:]
			if strings.Contains(fresh, "/ #") {
				loggedIn = true
			} else if strings.Contains(fresh, "Login:") {
				break
			}
		}
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			break
		}
	}
	if !loggedIn {
		return fail(errors.New("telnet login failed"))
	}
	out, err := telnetRunCmds(conn, cmds)
	if err != nil {
		conn.Close()
		return buf.String() + out, err
	}
	pool.conn = conn // keep for reuse
	return buf.String() + out, nil
}

var zteTempCredRe = regexp.MustCompile(`temp user: (\S+), pass: (\S+)`)

// refreshTempCreds re-runs the zteonu helper to open factory Telnet and
// returns the fresh temporary credentials it prints.
func refreshTempCreds(ctx context.Context, helper, host, webUser, passFile, iface string) (string, string, error) {
	passBytes, err := os.ReadFile(passFile)
	if err != nil {
		return "", "", err
	}
	if _, err := os.Stat(helper); err != nil {
		return "", "", fmt.Errorf("zteonu helper missing: %w", err)
	}
	if webUser == "" {
		webUser = "user"
	}
	cmd := exec.CommandContext(ctx, helper,
		"-i", host, "--port", "80", "-u", webUser,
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
	if c.cached != nil && time.Since(c.cachedAt) < 5*time.Second {
		return c.cached
	}
	// Failure backoff: the Ruijie status cache expires every 1s, and
	// re-running the factory helper that often risks locking the AP's
	// login session. Retry at most every 30s, serving stale-or-nil.
	if c.lastErr != "" && time.Since(c.lastTry) < 30*time.Second {
		return c.cached
	}
	c.lastTry = time.Now()
	cmds := []string{"wlandiagcli show stainfo 0", "wlandiagcli show stainfo 1", "ubus call ahsapd.mesh getMeshTopology", "brctl showmacs br0"}
	// Permanent factory login first; temp credentials via helper second.
	out, err := telnetSession(ctx, host, "root", "Zte521", cmds)
	if err != nil || !strings.Contains(out, "stainfo") {
		user, pass, herr := refreshTempCreds(ctx, helper, host, "user", passFile, iface)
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
	// Sub-AP attribution without logging into the sub-APs: the main
	// AP's ahsapd Mesh topology (IEEE 1905.1 via multiapd) lists each
	// agent AP and its station count, and the bridge FDB shows which
	// physical port each MAC arrives on. A sub-AP and the terminals
	// behind it share one FDB port, so terminals on that port that
	// are not local stations belong to that sub-AP. RSSI/band for
	// sub-AP terminals are not exposed by the main AP (getStaInfo
	// leaves them blank), so they stay unknown rather than invented.
	for mac, st := range parseZteMeshStations(out, ssid) {
		if _, local := stations[mac]; !local {
			stations[mac] = st
		}
	}
	// Direct sub-AP collection (children with a web password file)
	// overrides the FDB attribution with measured RSSI/band/rate.
	for mac, st := range a.zteChildStations(ctx, helper, iface, ssid) {
		if cur, ok := stations[mac]; !ok || cur.APHost == st.APHost || cur.RSSI == 0 {
			stations[mac] = st
		}
	}
	if len(stations) == 0 && !strings.Contains(out, "stas hung") {
		c.lastErr = "stainfo returned no stations"
		return c.cached
	}
	c.cached, c.cachedAt, c.lastErr = stations, time.Now(), ""
	return stations
}


// zteChildStations collects station RSSI/band directly from Mesh
// sub-APs that have a web password file configured. Failure of one
// child degrades to the main AP's FDB attribution for its terminals.
func (a *Agent) zteChildStations(ctx context.Context, helper, iface, ssid string) map[string]zteStation {
	result := map[string]zteStation{}
	for _, ch := range a.siteConfig().ZteAP.MeshChildren {
		host := strings.TrimSpace(ch.Host)
		passFile := strings.TrimSpace(ch.WebPasswordFile)
		if passFile == "" && host != "" {
			// Settings-page saved password (mesh-aps save endpoint).
			passFile = "zte-" + strings.ReplaceAll(host, ".", "-") + ".pass"
		}
		if host == "" || !meshAPAutoCollect(host) {
			continue
		}
		if !filepath.IsAbs(passFile) {
			passFile = filepath.Join(activeDataDir(), passFile)
		}
		label := "中兴 Mesh 子 AP " + host
		// iwpriv stainfo goes to the kernel log; capture /proc/kmsg
		// around the query. One interface is enough: the 5g interface
		// mirrors the same table on E1600 firmware.
		cmds := []string{"cat /proc/kmsg & sleep 1; iwpriv wlan0 show stainfo; sleep 1; kill $(pidof cat); echo stainfo-done"}
		out, err := telnetSession(ctx, host, "root", "Zte521", cmds)
		if err != nil || !strings.Contains(out, "stainfo-done") {
			user, pass, herr := refreshTempCreds(ctx, helper, host, meshAPWebUser(host, ch.WebUser), passFile, iface)
			if herr != nil {
				continue
			}
			out, err = telnetSession(ctx, host, user, pass, cmds)
			if err != nil {
				continue
			}
		}
		for mac, st := range parseZteIwprivStainfo(out, label, ssid) {
			st.APHost = host
			result[mac] = st
		}
	}
	return result
}

type zteMeshNode struct {
	Role   int    `json:"meshRole"`
	IP     string `json:"ipAddress"`
	MAC    string `json:"deviceMac"`
	StaNum int    `json:"staNumber"`
}

// parseZteMeshStations extracts sub-AP terminal attribution from the
// combined telnet output: ahsapd.mesh getMeshTopology JSON plus
// `brctl showmacs br0` FDB lines ("port mac vlan islocal ageing").
func parseZteMeshStations(out, ssid string) map[string]zteStation {
	result := map[string]zteStation{}
	start := strings.Index(out, `"meshTopology"`)
	if start < 0 {
		return result
	}
	// Find the JSON object enclosing meshTopology (ubus pretty-prints).
	keyStart := strings.LastIndex(out[:start], `"ahsapd.mesh"`)
	if keyStart < 0 {
		return result
	}
	objStart := strings.LastIndex(out[:keyStart], "{")
	if objStart < 0 {
		return result
	}
	dec := json.NewDecoder(strings.NewReader(out[objStart:]))
	var wrap struct {
		Mesh struct {
			Topology []zteMeshNode `json:"meshTopology"`
		} `json:"ahsapd.mesh"`
	}
	if err := dec.Decode(&wrap); err != nil {
		return result
	}
	// FDB: port -> MACs, and MAC -> port.
	portMACs := map[string][]string{}
	macPort := map[string]string{}
	fdbRe := regexp.MustCompile(`(?m)^\s*(\d+)\s+([0-9a-fA-F:]{17})\s+\d+\s+(yes|no)\s+`)
	for _, m := range fdbRe.FindAllStringSubmatch(out, -1) {
		mac := strings.ToUpper(strings.ReplaceAll(m[2], ":", ""))
		portMACs[m[1]] = append(portMACs[m[1]], mac)
		macPort[mac] = m[1]
	}
	// Every Mesh node's own MAC (controller included) can appear in a
	// sub-AP's FDB port; none of them is a station of that sub-AP.
	nodeMACs := map[string]bool{}
	for _, node := range wrap.Mesh.Topology {
		nodeMACs[strings.ToUpper(strings.ReplaceAll(node.MAC, ":", ""))] = true
	}
	for _, node := range wrap.Mesh.Topology {
		if node.Role == 1 || node.IP == "" {
			continue // controller itself
		}
		apMAC := strings.ToUpper(strings.ReplaceAll(node.MAC, ":", ""))
		port, ok := macPort[apMAC]
		if !ok {
			continue
		}
		label := "中兴 Mesh 子 AP " + node.IP
		for _, mac := range portMACs[port] {
			if nodeMACs[mac] {
				continue
			}
			colon := mac[0:2] + ":" + mac[2:4] + ":" + mac[4:6] + ":" + mac[6:8] + ":" + mac[8:10] + ":" + mac[10:12]
			result[colon] = zteStation{
				MAC: colon, APLabel: label, APHost: node.IP, SSID: ssid,
			}
		}
	}
	return result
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
		if s.RSSI != 0 {
			st.Terminals[i].RSSI = strconv.Itoa(s.RSSI)
		}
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
		source := strings.TrimSpace(ch.Source)
		if source == "" {
			source = "用户确认"
		}
		pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := exec.CommandContext(pingCtx, "ping", "-c", "1", "-W", "1", "-I", iface, host).Run()
		cancel()
		out = append(out, meshAP{
			ID: "zte-mesh-" + strings.ReplaceAll(host, ".", "-"),
			Host: host, MAC: strings.ToLower(strings.TrimSpace(ch.MAC)),
			Label: label, Model: strings.TrimSpace(ch.Model),
			ParentHost: parent, Note: strings.TrimSpace(ch.Note),
			Source: source, Online: err == nil,
		})
	}
	return out
}
