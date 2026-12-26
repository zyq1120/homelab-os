package main

// Ruijie downstream gateway collection via its local eWeb API.
// The gateway (EG105G-V2, ReyeeOS) has no SSH/SNMP; the only data path is
// the LuCI-style JSON API on its LAN address, reached from the R5C's USB
// NIC plugged into the Ruijie LAN. Login mirrors the eWeb login page:
// GET the login page to learn the rotating AES key, POST api/auth with the
// GibberishAES (OpenSSL EVP_BytesToKey/MD5, AES-256-CBC) encrypted admin
// password read from a 600-permission file, then call api/cmd cmdArr with
// ?auth=<sid> and the session cookie. Sessions are renewed on 403.

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/md5"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type ruijieTerminal struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Kind        string `json:"kind"`
	Vendor      string `json:"vendor,omitempty"`
	Confidence  string `json:"confidence,omitempty"`
	Evidence    string `json:"evidence,omitempty"`
	IP          string `json:"ip"`
	MAC         string `json:"mac"`
	ConnectType string `json:"connectType"`
	Port        string `json:"port,omitempty"`
	SSID        string `json:"ssid,omitempty"`
	RSSI        string `json:"rssi,omitempty"`
	APLabel     string `json:"apLabel,omitempty"`
	APHost      string `json:"apHost,omitempty"`
	Band        string `json:"band,omitempty"`
	LinkMbps    int    `json:"linkMbps,omitempty"`
	UpBps       int64  `json:"upBps"`
	DownBps     int64  `json:"downBps"`
	OnlineSince int64  `json:"onlineSince,omitempty"`
	// RouteViaR5C: an enabled HL_R5C_* policy route pins this
	// terminal's source IP to WAN1, the line through the R5C.
	RouteViaR5C bool `json:"routeViaR5c,omitempty"`
}

type ruijieWAN struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	IP        string `json:"ip,omitempty"`
	Status    string `json:"status,omitempty"`
	SpeedMbps int64  `json:"speedMbps,omitempty"`
	Duplex    string `json:"duplex,omitempty"`
	UpBps     int64  `json:"upBps"`
	DownBps   int64  `json:"downBps"`
}

// ruijiePort is one physical panel port from eWeb devSta port_status:
// the only module that reports the dialed PPPoE WAN address (the network
// config module holds no ipaddr for PPPoE, flow only rates).
type ruijiePort struct {
	Name      string `json:"name"`
	PanelName string `json:"panelName"`
	IP        string `json:"ip,omitempty"`
	Status    string `json:"status"`
	SpeedMbps int64  `json:"speedMbps,omitempty"`
	Duplex    string `json:"duplex,omitempty"`
}

// ruijieMllb is the measured dual-WAN runtime state from eWeb
// devSta mllb (IPv4) / mllb6 (IPv6): mode is "master" (primary/backup)
// or "weight" (load balance by weight), master_list carries each
// interface's primary flag (m) and weight (w), and intf (IPv4 only)
// is the interface currently carrying the default route. Nothing here
// is assumed; the UI labels derive from these fields alone.
type ruijieMllbInterface struct {
	ID     string `json:"id"`
	Master bool   `json:"master"`
	Weight int64  `json:"weight"`
}

type ruijieMllb struct {
	Mode       string                `json:"mode"`
	Enable     bool                  `json:"enable"`
	Policy     string                `json:"policy,omitempty"`
	ActiveIntf string                `json:"activeIntf,omitempty"`
	Interfaces []ruijieMllbInterface `json:"interfaces"`
}

type ruijieDualWAN struct {
	IPv4 *ruijieMllb `json:"ipv4,omitempty"`
	IPv6 *ruijieMllb `json:"ipv6,omitempty"`
}

type ruijieStatus struct {
	OK         bool             `json:"ok"`
	Configured bool             `json:"configured"`
	Error      string           `json:"error,omitempty"`
	UpdatedAt  int64            `json:"updatedAt,omitempty"`
	Terminals  []ruijieTerminal `json:"terminals"`
	WANs       []ruijieWAN      `json:"wans"`
	Ports      []ruijiePort     `json:"ports,omitempty"`
	MeshAPs    []meshAP         `json:"meshAps,omitempty"`
	DualWAN    *ruijieDualWAN   `json:"dualWan,omitempty"`
}

// meshAP is a Mesh sub-AP behind the main ZTE AP (operator-confirmed);
// station attribution under a sub-AP is not collected, so no terminals
// are claimed for it.
type meshAP struct {
	ID         string `json:"id"`
	Host       string `json:"host"`
	MAC        string `json:"mac,omitempty"`
	Label      string `json:"label"`
	Model      string `json:"model,omitempty"`
	ParentHost string `json:"parentHost"`
	Note       string `json:"note,omitempty"`
	Source     string `json:"source"`
	Online     bool   `json:"online"`
}

type ruijieClient struct {
	mu       sync.Mutex
	base     string
	passFile string
	http     *http.Client
	sid      string
	cached   *ruijieStatus
	cachedAt time.Time
}

var ruijieGlobal = &ruijieClient{}

func (a *Agent) ruijieConfig() (base, passFile string, configured bool) {
	cfg := a.siteConfig().Ruijie
	base = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if base == "" {
		base = "http://192.168.110.1"
	}
	passFile = strings.TrimSpace(cfg.PasswordFile)
	if passFile == "" {
		passFile = filepath.Join(activeDataDir(), "ruijie.pass")
	}
	if _, err := os.Stat(passFile); err != nil {
		return base, passFile, false
	}
	return base, passFile, true
}

func gibberishAESEnc(plain, passphrase string) (string, error) {
	salt := make([]byte, 8)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	// EVP_BytesToKey with MD5, no iteration (OpenSSL enc default used by GibberishAES).
	var derived, prev []byte
	for len(derived) < 48 {
		h := md5.New()
		h.Write(prev)
		h.Write([]byte(passphrase))
		h.Write(salt)
		prev = h.Sum(nil)
		derived = append(derived, prev...)
	}
	block, err := aes.NewCipher(derived[:32])
	if err != nil {
		return "", err
	}
	data := []byte(plain)
	pad := aes.BlockSize - len(data)%aes.BlockSize
	for i := 0; i < pad; i++ {
		data = append(data, byte(pad))
	}
	out := make([]byte, len(data))
	cipher.NewCBCEncrypter(block, derived[32:48]).CryptBlocks(out, data)
	return base64.StdEncoding.EncodeToString(append(append([]byte("Salted__"), salt...), out...)), nil
}

var ruijieKeyRe = regexp.MustCompile(`GibberishAES\.enc\(passwordEl\.value,\s*"([0-9a-fA-F]{32})"`)

func (c *ruijieClient) loginLocked(ctx context.Context) error {
	passBytes, err := os.ReadFile(c.passFile)
	if err != nil {
		return fmt.Errorf("read password file: %w", err)
	}
	password := strings.TrimSpace(string(passBytes))
	jar, _ := cookiejar.New(nil)
	c.http = &http.Client{Timeout: 8 * time.Second, Jar: jar}

	// The AES key rotates per login-page load.
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/cgi-bin/luci/?stamp=%d", c.base, time.Now().Unix()), nil)
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	page, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	resp.Body.Close()
	m := ruijieKeyRe.FindSubmatch(page)
	if m == nil {
		return errors.New("login key not found on eWeb page")
	}
	enc, err := gibberishAESEnc(password, string(m[1]))
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]any{
		"method": "login",
		"params": map[string]any{
			"username": "admin",
			"time":     strconv.FormatInt(time.Now().Unix(), 10),
			"encry":    true,
			"pwd":      enc,
		},
	})
	req, _ = http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/cgi-bin/luci/api/auth", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err = c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var out struct {
		Data struct {
			SID string `json:"sid"`
			Msg string `json:"msg"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return err
	}
	if out.Data.SID == "" {
		return fmt.Errorf("ruijie login failed: %s", out.Data.Msg)
	}
	c.sid = out.Data.SID
	return nil
}

func (c *ruijieClient) cmdArrLocked(ctx context.Context, modules []map[string]any) ([]json.RawMessage, error) {
	body, _ := json.Marshal(map[string]any{
		"method": "cmdArr",
		"params": map[string]any{"device": "pc", "params": modules},
	})
	url := fmt.Sprintf("%s/cgi-bin/luci/api/cmd?auth=%s", c.base, c.sid)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode == http.StatusForbidden || bytes.Contains(raw, []byte("auth is not passed")) {
		return nil, errRuijieAuth
	}
	var out struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out.Data, nil
}

var errRuijieAuth = errors.New("ruijie session expired")

func parseRuijieInt(s string) int64 {
	v, _ := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	return v
}

func (c *ruijieClient) fetchLocked(ctx context.Context) (*ruijieStatus, error) {
	modules := []map[string]any{
		{"method": "devSta.get", "params": map[string]any{"module": "user_list", "data": map[string]any{"devType": "all", "dataType": "timely"}}},
		{"method": "devSta.get", "params": map[string]any{"module": "flow", "data": map[string]any{"func": "interface_info"}}},
		{"method": "devSta.get", "params": map[string]any{"module": "port_status", "data": map[string]any{}}},
		{"method": "devSta.get", "params": map[string]any{"module": "policy_route", "data": map[string]any{}}},
		{"method": "devSta.get", "params": map[string]any{"module": "mllb", "data": map[string]any{}}},
		{"method": "devSta.get", "params": map[string]any{"module": "mllb6", "data": map[string]any{}}},
	}
	data, err := c.cmdArrLocked(ctx, modules)
	if errors.Is(err, errRuijieAuth) {
		if err := c.loginLocked(ctx); err != nil {
			return nil, err
		}
		data, err = c.cmdArrLocked(ctx, modules)
	}
	if err != nil {
		return nil, err
	}
	st := &ruijieStatus{OK: true, Configured: true, UpdatedAt: time.Now().Unix(),
		Terminals: []ruijieTerminal{}, WANs: []ruijieWAN{}}
	if len(data) > 0 {
		var users struct {
			List []struct {
				MAC         string `json:"mac"`
				UserIP      string `json:"userIp"`
				Name        string `json:"name"`
				HostName    string `json:"hostName"`
				OnlineTime  string `json:"onlinetime"`
				FlowUp      string `json:"flowUp"`
				FlowDown    string `json:"flowDown"`
				ConnectType string `json:"connectType"`
				Port        string `json:"port,omitempty"`
				SSID        string `json:"ssid,omitempty"`
				RSSI        string `json:"rssi,omitempty"`
			} `json:"list"`
		}
		if err := json.Unmarshal(data[0], &users); err == nil {
			for _, u := range users.List {
				if !validRuijieTerminal(u.MAC, u.UserIP) {
					continue // phantom NAT/session record, not a LAN device
				}
				name := strings.TrimSpace(u.Name)
				if name == "" {
					name = strings.TrimSpace(u.HostName)
				}
				if name == "" || name == "*" {
					name = u.UserIP
				}
				// eWeb flowUp/flowDown and interface up/down are already
				// bits/sec on ReyeeOS; do not scale them.
				cls := classifyDevice(name, u.MAC, parseRuijieInt(u.FlowUp), parseRuijieInt(u.FlowDown))
				label, kind, vendor := cls.Label, cls.Kind, cls.Vendor
				st.Terminals = append(st.Terminals, ruijieTerminal{
					Name: name, Label: label, Kind: kind, Vendor: vendor, Confidence: cls.Confidence, Evidence: cls.Evidence,
					IP: u.UserIP, MAC: u.MAC, ConnectType: u.ConnectType, Port: u.Port, SSID: u.SSID, RSSI: u.RSSI,
					UpBps: parseRuijieInt(u.FlowUp), DownBps: parseRuijieInt(u.FlowDown),
					OnlineSince: parseRuijieInt(u.OnlineTime),
				})
			}
		}
	}
	sort.Slice(st.Terminals, func(i, j int) bool {
		return st.Terminals[i].DownBps+st.Terminals[i].UpBps > st.Terminals[j].DownBps+st.Terminals[j].UpBps
	})
	if len(data) > 2 {
		st.Ports = parseRuijiePorts(data[2])
	}
	if len(data) > 1 {
		var flow struct {
			Data map[string]struct {
				Up   string `json:"up"`
				Down string `json:"down"`
			} `json:"data"`
		}
		if err := json.Unmarshal(data[1], &flow); err == nil {
			labels := map[string]string{"wan": "移动WAN", "wan1": "WAN1（经R5C）"}
			for _, id := range []string{"wan", "wan1"} {
				if f, ok := flow.Data[id]; ok {
					st.WANs = append(st.WANs, ruijieWAN{ID: id, Label: labels[id],
						UpBps: parseRuijieInt(f.Up), DownBps: parseRuijieInt(f.Down)})
				}
			}
		}
	}
	if len(data) > 3 {
		applyRouteViaR5C(st, parseRuijiePolicies(data[3]))
	}
	if len(data) > 5 {
		if v4, v6 := parseRuijieMllb(data[4]), parseRuijieMllb(data[5]); v4 != nil || v6 != nil {
			st.DualWAN = &ruijieDualWAN{IPv4: v4, IPv6: v6}
		}
	}
	for i := range st.WANs {
		for _, pt := range st.Ports {
			if strings.EqualFold(pt.Name, st.WANs[i].ID) {
				st.WANs[i].IP, st.WANs[i].Status = pt.IP, pt.Status
				st.WANs[i].SpeedMbps, st.WANs[i].Duplex = pt.SpeedMbps, pt.Duplex
			}
		}
	}
	return st, nil
}

func parseRuijiePorts(raw json.RawMessage) []ruijiePort {
	var out struct {
		List []struct {
			Name      string `json:"name"`
			PanelName string `json:"panel_name"`
			IPAddr    string `json:"ipaddr"`
			Status    string `json:"status"`
			Speed     string `json:"speed"`
			Duplex    string `json:"duplex"`
		} `json:"List"`
	}
	if json.Unmarshal(raw, &out) != nil {
		return nil
	}
	ports := make([]ruijiePort, 0, len(out.List))
	for _, p := range out.List {
		ports = append(ports, ruijiePort{Name: p.Name, PanelName: p.PanelName, IP: p.IPAddr,
			Status: p.Status, SpeedMbps: parseRuijieInt(p.Speed), Duplex: p.Duplex})
	}
	return ports
}

func parseRuijieMllb(raw json.RawMessage) *ruijieMllb {
	var out struct {
		Mode       string `json:"mode"`
		Enable     string `json:"enable"`
		Policy     string `json:"policy"`
		Intf       string `json:"intf"`
		MasterList []struct {
			Ifname string `json:"ifname"`
			M      string `json:"m"`
			W      string `json:"w"`
		} `json:"master_list"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Mode == "" {
		return nil
	}
	m := &ruijieMllb{Mode: out.Mode, Enable: out.Enable == "1",
		Policy: out.Policy, ActiveIntf: out.Intf, Interfaces: []ruijieMllbInterface{}}
	for _, it := range out.MasterList {
		m.Interfaces = append(m.Interfaces, ruijieMllbInterface{
			ID: it.Ifname, Master: it.M == "1", Weight: parseRuijieInt(it.W)})
	}
	return m
}

func (a *Agent) ruijieStatus(ctx context.Context) *ruijieStatus {
	base, passFile, configured := a.ruijieConfig()
	if !configured {
		return &ruijieStatus{OK: false, Configured: false, Error: "未配置锐捷管理密码文件",
			Terminals: []ruijieTerminal{}, WANs: []ruijieWAN{}}
	}
	c := ruijieGlobal
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.base != base || c.passFile != passFile {
		c.base, c.passFile, c.sid, c.cached = base, passFile, "", nil
	}
	if c.cached != nil && time.Since(c.cachedAt) < 1*time.Second {
		return c.cached
	}
	if c.sid == "" {
		if err := c.loginLocked(ctx); err != nil {
			return &ruijieStatus{OK: false, Configured: true, Error: err.Error(),
				Terminals: []ruijieTerminal{}, WANs: []ruijieWAN{}}
		}
	}
	st, err := c.fetchLocked(ctx)
	if err != nil {
		return &ruijieStatus{OK: false, Configured: true, Error: err.Error(),
			Terminals: []ruijieTerminal{}, WANs: []ruijieWAN{}}
	}
	// Per-AP WiFi attribution from the ZTE AP's Telnet station table;
	// failure degrades to the previous "attribution unknown" labels.
	// Detached context: callers pass short deadlines (6s merge path)
	// that would kill the factory helper mid-refresh.
	zteCtx, zteCancel := context.WithTimeout(context.Background(), 30*time.Second)
	applyZteAttribution(st, a.zteStations(zteCtx))
	zteCancel()
	st.MeshAPs = a.zteMeshAPs(ctx)
	c.cached, c.cachedAt = st, time.Now()
	return st
}

type ruijieRoutes struct{ a *Agent }

func (h ruijieRoutes) register(mux *http.ServeMux) {
	mux.HandleFunc("/api/v1/ruijie/status", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		writeJSON(w, h.a.ruijieStatus(ctx))
	})
	mux.HandleFunc("/api/v1/ruijie/route-r5c", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		var req struct {
			MAC    string `json:"mac"`
			IP     string `json:"ip"`
			Enable bool   `json:"enable"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.MAC == "" || req.IP == "" {
			writeAPIError(w, http.StatusBadRequest, "bad_request", "需要 mac、ip、enable")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if err := h.a.setRouteViaR5C(ctx, req.MAC, req.IP, req.Enable); err != nil {
			writeAPIError(w, http.StatusBadGateway, "ruijie_failed", err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "routeViaR5c": req.Enable})
	})
	// Policy groups: one click pins a whole class of downstream
	// terminals (IoT / cameras / phones / ...) to the R5C line or
	// back to the Ruijie default exit. Same HL_R5C_* rules as the
	// per-device toggle, applied in one eWeb session and verified
	// by read-back; devices already in the target state are skipped.
	mux.HandleFunc("/api/v1/ruijie/route-r5c-group", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		var req struct {
			Group   string `json:"group"`
			Enable  bool   `json:"enable"`
			Devices []struct {
				MAC string `json:"mac"`
				IP  string `json:"ip"`
			} `json:"devices"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Devices) == 0 || len(req.Devices) > 64 {
			writeAPIError(w, http.StatusBadRequest, "bad_request", "需要 group、enable、devices（1-64 台）")
			return
		}
		devices := make([]routeGroupDevice, 0, len(req.Devices))
		seen := map[string]bool{}
		for _, d := range req.Devices {
			mac := strings.TrimSpace(d.MAC)
			ip := strings.TrimSpace(d.IP)
			if mac == "" || ip == "" {
				writeAPIError(w, http.StatusBadRequest, "bad_request", "devices 每台需要 mac、ip")
				return
			}
			if key := strings.ToUpper(mac); !seen[key] {
				seen[key] = true
				devices = append(devices, routeGroupDevice{MAC: mac, IP: ip})
			}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
		defer cancel()
		res, err := h.a.setRouteViaR5CGroup(ctx, devices, req.Enable)
		if err != nil {
			writeAPIError(w, http.StatusBadGateway, "ruijie_failed", err.Error())
			return
		}
		writeJSON(w, map[string]any{
			"ok": true, "group": req.Group, "routeViaR5c": req.Enable,
			"total": res.Total, "applied": res.Applied, "skipped": res.Skipped,
		})
	})
}

func isRuijieIPName(name string) bool {
	parts := strings.Split(name, ".")
	if len(parts) != 4 {
		return false
	}
	for _, p := range parts {
		if _, err := strconv.Atoi(p); err != nil {
			return false
		}
	}
	return true
}

// --- Per-device "route via R5C" policy routes -------------------------
// Whatever the measured dual-WAN mode (master/backup or weighted
// balance, see devSta mllb), a policy route
// (devConfig policy_route, highest priority) pins one terminal's
// source IP to WAN1, the line whose gateway is the R5C, so that
// device's traffic goes through the R5C network (its DNS/proxy
// rules) instead of the Ruijie's own PPPoE line. Rules created here
// are named HL_R5C_<MAC suffix> and are the only ones touched;
// deleting the rule fully rolls back. Enabling also adds a DHCP
// static binding for the MAC so the pinned IP cannot drift.

type ruijiePolicy struct {
	Name       string `json:"name"`
	Enable     string `json:"enable"`
	SIP        string `json:"sip"`
	SIPRange   string `json:"sipRange,omitempty"`
	DIP        string `json:"dip"`
	Proto      string `json:"proto"`
	Intf       string `json:"intf"`
	IntfSwitch string `json:"intf_switch,omitempty"`
}

func parseRuijiePolicies(raw json.RawMessage) []ruijiePolicy {
	var out struct {
		List []ruijiePolicy `json:"list"`
	}
	if json.Unmarshal(raw, &out) != nil {
		return nil
	}
	return out.List
}

func routeViaR5CName(mac string) string {
	clean := strings.NewReplacer(":", "", "-", "").Replace(strings.ToUpper(strings.TrimSpace(mac)))
	if len(clean) > 6 {
		clean = clean[len(clean)-6:]
	}
	return "HL_R5C_" + clean
}

func applyRouteViaR5C(st *ruijieStatus, policies []ruijiePolicy) {
	pinned := map[string]bool{}
	for _, p := range policies {
		if strings.HasPrefix(p.Name, "HL_R5C_") && p.Enable == "on" &&
			strings.EqualFold(p.Intf, "wan1") && p.SIPRange != "" {
			pinned[p.SIPRange] = true
		}
	}
	for i := range st.Terminals {
		if pinned[st.Terminals[i].IP] {
			st.Terminals[i].RouteViaR5C = true
		}
	}
}

// setRouteViaR5C adds or deletes the HL_R5C_* policy for one terminal
// and verifies by reading the policy list back.
func (a *Agent) setRouteViaR5C(ctx context.Context, mac, ip string, enable bool) error {
	base, passFile, configured := a.ruijieConfig()
	if !configured {
		return errors.New("未配置锐捷管理密码文件")
	}
	c := ruijieGlobal
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.base != base || c.passFile != passFile {
		c.base, c.passFile, c.sid, c.cached = base, passFile, "", nil
	}
	if c.sid == "" {
		if err := c.loginLocked(ctx); err != nil {
			return err
		}
	}
	call := func(modules []map[string]any) ([]json.RawMessage, error) {
		data, err := c.cmdArrLocked(ctx, modules)
		if errors.Is(err, errRuijieAuth) {
			if err := c.loginLocked(ctx); err != nil {
				return nil, err
			}
			data, err = c.cmdArrLocked(ctx, modules)
		}
		return data, err
	}
	name := routeViaR5CName(mac)
	if enable {
		// DHCP static binding first so the pinned IP stays put.
		if _, err := call([]map[string]any{
			{"method": "devConfig.add", "params": map[string]any{"module": "dhcp_static",
				"data": map[string]any{"list": []map[string]any{{"macaddr": strings.ToLower(mac), "ipaddr": ip}}}}},
		}); err != nil {
			return err
		}
		rule := map[string]any{"name": name, "enable": "on", "sip": "udef_src",
			"sipRange": ip, "dip": "all", "proto": "ip", "intf": "wan1", "intf_switch": "true"}
		if _, err := call([]map[string]any{
			{"method": "devConfig.add", "params": map[string]any{"module": "policy_route",
				"data": map[string]any{"list": []map[string]any{rule}}}},
		}); err != nil {
			return err
		}
	} else {
		if _, err := call([]map[string]any{
			{"method": "devConfig.del", "params": map[string]any{"module": "policy_route",
				"data": map[string]any{"rulename": []string{name}}}},
		}); err != nil {
			return err
		}
	}
	data, err := call([]map[string]any{
		{"method": "devSta.get", "params": map[string]any{"module": "policy_route", "data": map[string]any{}}},
	})
	if err != nil {
		return err
	}
	found := false
	if len(data) > 0 {
		for _, p := range parseRuijiePolicies(data[0]) {
			if p.Name == name && p.Enable == "on" {
				found = true
			}
		}
	}
	c.cached = nil
	if found != enable {
		return fmt.Errorf("策略路由回读不一致：期望 enable=%v，实际存在=%v", enable, found)
	}
	return nil
}

type routeGroupDevice struct {
	MAC string
	IP  string
}

type routeGroupResult struct {
	Total   int
	Applied int
	Skipped int
}

// planRouteGroup splits devices into those needing a change and those
// already in the target state, given the rule names currently enabled.
func planRouteGroup(devices []routeGroupDevice, enabledNames map[string]bool, enable bool) (todo, skipped []routeGroupDevice) {
	for _, d := range devices {
		if enabledNames[routeViaR5CName(d.MAC)] == enable {
			skipped = append(skipped, d)
		} else {
			todo = append(todo, d)
		}
	}
	return todo, skipped
}

// setRouteViaR5CGroup applies the per-device HL_R5C_* policy to a
// whole group in one eWeb session: DHCP static bindings and policy
// rules are added/deleted as lists, then the policy list is read back
// and every device's state must match the requested one.
func (a *Agent) setRouteViaR5CGroup(ctx context.Context, devices []routeGroupDevice, enable bool) (routeGroupResult, error) {
	res := routeGroupResult{Total: len(devices)}
	base, passFile, configured := a.ruijieConfig()
	if !configured {
		return res, errors.New("未配置锐捷管理密码文件")
	}
	c := ruijieGlobal
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.base != base || c.passFile != passFile {
		c.base, c.passFile, c.sid, c.cached = base, passFile, "", nil
	}
	if c.sid == "" {
		if err := c.loginLocked(ctx); err != nil {
			return res, err
		}
	}
	call := func(modules []map[string]any) ([]json.RawMessage, error) {
		data, err := c.cmdArrLocked(ctx, modules)
		if errors.Is(err, errRuijieAuth) {
			if err := c.loginLocked(ctx); err != nil {
				return nil, err
			}
			data, err = c.cmdArrLocked(ctx, modules)
		}
		return data, err
	}
	readPolicies := func() (map[string]bool, error) {
		data, err := call([]map[string]any{
			{"method": "devSta.get", "params": map[string]any{"module": "policy_route", "data": map[string]any{}}},
		})
		if err != nil {
			return nil, err
		}
		enabled := map[string]bool{}
		if len(data) > 0 {
			for _, p := range parseRuijiePolicies(data[0]) {
				if p.Enable == "on" {
					enabled[p.Name] = true
				}
			}
		}
		return enabled, nil
	}
	before, err := readPolicies()
	if err != nil {
		return res, err
	}
	todo, skipped := planRouteGroup(devices, before, enable)
	res.Skipped = len(skipped)
	if len(todo) > 0 {
		if enable {
			bindings := make([]map[string]any, 0, len(todo))
			rules := make([]map[string]any, 0, len(todo))
			for _, d := range todo {
				bindings = append(bindings, map[string]any{"macaddr": strings.ToLower(d.MAC), "ipaddr": d.IP})
				rules = append(rules, map[string]any{"name": routeViaR5CName(d.MAC), "enable": "on",
					"sip": "udef_src", "sipRange": d.IP, "dip": "all", "proto": "ip",
					"intf": "wan1", "intf_switch": "true"})
			}
			if _, err := call([]map[string]any{
				{"method": "devConfig.add", "params": map[string]any{"module": "dhcp_static",
					"data": map[string]any{"list": bindings}}},
			}); err != nil {
				return res, err
			}
			if _, err := call([]map[string]any{
				{"method": "devConfig.add", "params": map[string]any{"module": "policy_route",
					"data": map[string]any{"list": rules}}},
			}); err != nil {
				return res, err
			}
		} else {
			names := make([]string, 0, len(todo))
			for _, d := range todo {
				names = append(names, routeViaR5CName(d.MAC))
			}
			if _, err := call([]map[string]any{
				{"method": "devConfig.del", "params": map[string]any{"module": "policy_route",
					"data": map[string]any{"rulename": names}}},
			}); err != nil {
				return res, err
			}
		}
	}
	after, err := readPolicies()
	if err != nil {
		return res, err
	}
	c.cached = nil
	for _, d := range devices {
		if after[routeViaR5CName(d.MAC)] != enable {
			return res, fmt.Errorf("策略组回读不一致：%s 期望 enable=%v", d.MAC, enable)
		}
	}
	res.Applied = len(todo)
	return res, nil
}

// validRuijieTerminal rejects phantom eWeb terminal records: the
// gateway sometimes reports internal NAT/session rows with an all-zero
// or invalid MAC and a non-LAN (e.g. carrier CGNAT) IP. Real downstream
// terminals always have a unicast MAC and an RFC1918 address.
func validRuijieTerminal(mac, ip string) bool {
	hw, err := net.ParseMAC(strings.TrimSpace(mac))
	if err != nil || len(hw) != 6 || hw[0]&0x01 != 0 {
		return false
	}
	zero := true
	for _, b := range hw {
		if b != 0 {
			zero = false
		}
	}
	if zero {
		return false
	}
	parsed := net.ParseIP(strings.TrimSpace(ip))
	if parsed == nil {
		return false
	}
	v4 := parsed.To4()
	if v4 == nil {
		return false
	}
	switch {
	case v4[0] == 10:
		return true
	case v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31:
		return true
	case v4[0] == 192 && v4[1] == 168:
		return true
	}
	return false
}

var autoIoTKinds = map[string]bool{
	"camera": true, "speaker": true, "smart-plug": true,
	"washer": true, "appliance": true, "iot": true,
}

var confidentNonIoTKinds = map[string]bool{
	"phone": true, "iphone": true, "tablet": true, "macbook": true,
	"pc-tower": true, "tv": true, "router-ap": true, "printer": true,
	"nas": true,
}

// autoIoTVerdict: 1 = sync as IoT, -1 = revoke auto IoT, 0 = weak
// evidence, leave as-is. Only strong identification syncs: hostname
// match (确定) or an IoT-chip vendor OUI. Unknown devices that merely
// fall through to kind "iot" (推测) never sync.
func autoIoTVerdict(t ruijieTerminal) int {
	if autoIoTKinds[t.Kind] {
		if t.Confidence == "确定" {
			return 1
		}
		if t.Kind == "iot" && iotVendors[t.Vendor] {
			return 1
		}
		return 0
	}
	if confidentNonIoTKinds[t.Kind] {
		return -1
	}
	return 0
}

// syncIoTRoles folds the latest Ruijie snapshot's auto-identification
// into the firewall DeviceBook so the zone matrix IoT membership
// matches the device list IoT marking. Manual roles are untouched.
func (a *Agent) syncIoTRoles(st *ruijieStatus) {
	if st == nil || !st.OK || a.sub.ctl == nil || a.sub.ctl.devices == nil {
		return
	}
	var add, remove []string
	for _, t := range st.Terminals {
		switch autoIoTVerdict(t) {
		case 1:
			add = append(add, t.MAC)
		case -1:
			remove = append(remove, t.MAC)
		}
	}
	if _, err := a.sub.ctl.devices.SyncAutoIoT(add, remove); err != nil {
		log.Printf("iot role sync: %v", err)
	}
}
