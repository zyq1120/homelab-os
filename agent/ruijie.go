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
	IP          string `json:"ip"`
	MAC         string `json:"mac"`
	ConnectType string `json:"connectType"`
	Port        string `json:"port,omitempty"`
	SSID        string `json:"ssid,omitempty"`
	RSSI        string `json:"rssi,omitempty"`
	UpBps       int64  `json:"upBps"`
	DownBps     int64  `json:"downBps"`
	OnlineSince int64  `json:"onlineSince,omitempty"`
}

type ruijieWAN struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	UpBps   int64  `json:"upBps"`
	DownBps int64  `json:"downBps"`
}

type ruijieStatus struct {
	OK         bool             `json:"ok"`
	Configured bool             `json:"configured"`
	Error      string           `json:"error,omitempty"`
	UpdatedAt  int64            `json:"updatedAt,omitempty"`
	Terminals  []ruijieTerminal `json:"terminals"`
	WANs       []ruijieWAN      `json:"wans"`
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
				name := strings.TrimSpace(u.Name)
				if name == "" {
					name = strings.TrimSpace(u.HostName)
				}
				if name == "" || name == "*" {
					name = u.UserIP
				}
				// eWeb flowUp/flowDown and interface up/down are already
				// bits/sec on ReyeeOS; do not scale them.
				label, kind, vendor := classifyRuijieTerminal(name, u.MAC)
				st.Terminals = append(st.Terminals, ruijieTerminal{
					Name: name, Label: label, Kind: kind, Vendor: vendor,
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
	return st, nil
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
	if c.cached != nil && time.Since(c.cachedAt) < 4*time.Second {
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
}

// classifyRuijieTerminal identifies a downstream terminal from its DHCP
// hostname first, then the MAC OUI vendor. Vendor alone never decides the
// category: unknown hostnames stay 未知设备 with the vendor attached.
func classifyRuijieTerminal(name, mac string) (label, kind, vendor string) {
	oui := strings.ToLower(strings.ReplaceAll(mac, ":", ""))
	if len(oui) > 6 {
		oui = oui[:6]
	}
	vendor = ruijieOUIVendors[oui]
	n := strings.ToLower(name)
	switch {
	case strings.Contains(n, "istoreos"):
		return "主路由 R5C（eth2 上联）", "router-ap", vendor
	case vendor == "中兴 ZTE":
		// Owner-confirmed: the ZTE-OUI terminals downstream of the Ruijie
		// gateway are router APs broadcasting the household WiFi; most
		// downstream terminals join through them. eWeb user_list carries
		// ssid/rssi fields but they are empty and every terminal reports
		// connectType=wire on LAN2, so per-AP attribution is unknown.
		return "中兴路由器 AP · 发射 WiFi", "router-ap", vendor
	case strings.Contains(n, "chuangmi.camera"), strings.Contains(n, "ipcamera"),
		strings.Contains(n, "ja_ipc"), strings.Contains(n, "camera"):
		return "摄像头 · " + name, "camera", vendor
	case strings.HasPrefix(n, "esp_"), strings.HasPrefix(n, "esp-"):
		return "ESP 智能设备 · " + name, "iot", "乐鑫 Espressif"
	case strings.Contains(n, "miaisooundbox"), strings.Contains(n, "miaisoundbox"), strings.Contains(n, "soundbox"):
		return "小米小爱音箱 · " + name, "speaker", vendor
	case strings.Contains(n, "cuco-plug"), strings.Contains(n, "plug"):
		return "小米智能插座 · " + name, "smart-plug", vendor
	case strings.Contains(n, "washer"):
		return "米家洗衣机 · " + name, "washer", vendor
	case strings.Contains(n, "realme"):
		return "realme 手机 · " + name, "phone", vendor
	case strings.Contains(n, "iphone"):
		return "iPhone · " + name, "iphone", vendor
	case strings.Contains(n, "desktop-"), strings.Contains(n, "laptop"):
		return "电脑 · " + name, "pc-tower", vendor
	case name == "" || name == "*" || isRuijieIPName(name):
		if vendor != "" {
			return "未知设备（" + vendor + "）", "iot", vendor
		}
		return "未知设备", "iot", vendor
	default:
		if vendor != "" {
			return name + "（" + vendor + "）", "iot", vendor
		}
		return name, "iot", vendor
	}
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

// OUI prefixes seen on downstream IoT/camera/phone hardware. Generic
// vendor blocks only; no household device identity is hardcoded.
var ruijieOUIVendors = map[string]string{
	"94f827": "创米 Imilab", "607ea4": "创米 Imilab",
	"b850d8": "小米", "4cc64c": "小米", "58b623": "小米", "b460ed": "小米",
	"8cdc02": "中兴 ZTE", "cc29bd": "中兴 ZTE", "08aa89": "中兴 ZTE",
	"d4d7cf": "realme", "3cc5dd": "高盛达", "44291e": "AltoBeam",
	"48d890": "FN-LINK", "2cdd5f": "iComm",
	"dc4f22": "乐鑫 Espressif", "c44f33": "乐鑫 Espressif",
	"840d8e": "乐鑫 Espressif", "cc50e3": "乐鑫 Espressif",
}
