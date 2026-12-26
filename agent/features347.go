package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Features requested 2026-12-26: (3) proxy node expiry warning,
// (4) device anomaly alerts, (7) scheduled daily speed test.

// ---------- 3. Proxy node expiry ----------

type nodeExpiryView struct {
	Configured bool    `json:"configured"`
	Label      string  `json:"label,omitempty"`
	ExpiryDate string  `json:"expiryDate,omitempty"`
	DaysLeft   *int    `json:"daysLeft,omitempty"`
	Level      string  `json:"level"` // ok|notice90|warn30|critical7|expired|unknown
	Online     *bool   `json:"online,omitempty"`
	LatencyMs  float64 `json:"latencyMs,omitempty"`
	Backup     string  `json:"backup,omitempty"`
	HasBackup  bool    `json:"hasBackup"`
}

func expiryLevel(days int) string {
	switch {
	case days < 0:
		return "expired"
	case days <= 7:
		return "critical7"
	case days <= 30:
		return "warn30"
	case days <= 90:
		return "notice90"
	default:
		return "ok"
	}
}

func (a *Agent) nodeExpiry(ctx context.Context) nodeExpiryView {
	cfg := a.siteConfig().ProxyNode
	v := nodeExpiryView{Level: "unknown", Label: cfg.Label, ExpiryDate: cfg.ExpiryDate,
		Backup: cfg.BackupLabel, HasBackup: strings.TrimSpace(cfg.BackupLabel) != ""}
	if cfg.ExpiryDate == "" {
		return v
	}
	exp, err := time.ParseInLocation("2006-01-02", cfg.ExpiryDate, time.Local)
	if err != nil {
		return v
	}
	v.Configured = true
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	days := int(exp.Sub(today).Hours() / 24)
	v.DaysLeft = &days
	v.Level = expiryLevel(days)
	if cfg.Host != "" {
		port := cfg.Port
		if port == 0 {
			port = 443
		}
		d := net.Dialer{Timeout: 4 * time.Second}
		start := time.Now()
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(cfg.Host, fmt.Sprint(port)))
		online := err == nil
		v.Online = &online
		if online {
			v.LatencyMs = float64(time.Since(start).Microseconds()) / 1000
			conn.Close()
		}
	}
	return v
}

// ---------- 4. Device anomaly alerts ----------

type deviceAlert struct {
	ID     string `json:"id"`
	AtMs   int64  `json:"atMs"`
	Kind   string `json:"kind"` // new-device|upload-surge|night-traffic|test
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Device string `json:"device,omitempty"`
	MAC    string `json:"mac,omitempty"`
}

type alertState struct {
	KnownMACs map[string]string `json:"knownMacs"`
	Alerts    []deviceAlert     `json:"alerts"`
	LastFired map[string]int64  `json:"lastFired"`
	Baselined bool              `json:"baselined"`
}

var alertMu sync.Mutex

func (a *Agent) alertStatePath() string {
	return filepath.Join(a.life.cfg.DataDir, "device-alerts.json")
}

func (a *Agent) loadAlertState() *alertState {
	st := &alertState{KnownMACs: map[string]string{}, LastFired: map[string]int64{}}
	if b, err := os.ReadFile(a.alertStatePath()); err == nil {
		_ = json.Unmarshal(b, st)
		if st.KnownMACs == nil {
			st.KnownMACs = map[string]string{}
		}
		if st.LastFired == nil {
			st.LastFired = map[string]int64{}
		}
	}
	return st
}

func (a *Agent) saveAlertState(st *alertState) {
	if a.life.cfg.DataDir == "" {
		return
	}
	if len(st.Alerts) > 200 {
		st.Alerts = st.Alerts[len(st.Alerts)-200:]
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	if err := atomicWriteFile(a.alertStatePath(), b, 0o600); err != nil {
		log.Printf("device-alerts: persist failed: %v", err)
	}
}

func (a *Agent) alertThresholds() (surgeMbps, nightMbps float64, cooldown time.Duration) {
	c := a.siteConfig().DeviceAlerts
	surgeMbps, nightMbps = c.UploadSurgeMbps, c.NightTotalMbps
	if surgeMbps <= 0 {
		surgeMbps = 5
	}
	if nightMbps <= 0 {
		nightMbps = 50
	}
	cooldown = time.Duration(c.CooldownMinutes) * time.Minute
	if cooldown <= 0 {
		cooldown = time.Hour
	}
	return
}

// fireAlert records an alert unless the same key fired within cooldown.
// Returns true when recorded. Telegram/webhook goes through the existing
// notifier (no-op until configured in settings).
func (a *Agent) fireAlert(st *alertState, key string, al deviceAlert, cooldown time.Duration) bool {
	now := time.Now()
	if prev, ok := st.LastFired[key]; ok && now.UnixMilli()-prev < cooldown.Milliseconds() {
		return false
	}
	st.LastFired[key] = now.UnixMilli()
	al.ID = fmt.Sprintf("%d-%s", now.UnixMilli(), key)
	al.AtMs = now.UnixMilli()
	st.Alerts = append(st.Alerts, al)
	if a.sub.notify != nil {
		a.sub.notify.publish("device", key, al.Title, al.Detail)
	}
	return true
}

func isSurgeKind(kind string) bool {
	k := strings.ToLower(kind)
	return strings.Contains(k, "camera") || strings.Contains(k, "esp") ||
		strings.Contains(k, "iot") || strings.Contains(k, "摄像头") || strings.Contains(k, "智能")
}

// checkDeviceAlerts evaluates one ruijie snapshot. Split from the worker
// so tests and the simulate endpoint share the exact logic.
func (a *Agent) checkDeviceAlerts(st *ruijieStatus, now time.Time) int {
	alertMu.Lock()
	defer alertMu.Unlock()
	s := a.loadAlertState()
	surge, night, cooldown := a.alertThresholds()
	fired := 0
	if st == nil || !st.OK {
		return 0
	}
	for _, t := range st.Terminals {
		mac := strings.ToLower(t.MAC)
		if mac == "" {
			continue
		}
		name := t.Label
		if name == "" {
			name = t.Name
		}
		if _, known := s.KnownMACs[mac]; !known {
			s.KnownMACs[mac] = name
			if s.Baselined {
				if a.fireAlert(s, "new-"+mac, deviceAlert{Kind: "new-device",
					Title: "新设备接入", Device: name, MAC: t.MAC,
					Detail: fmt.Sprintf("%s (%s) 首次出现在锐捷下级", name, t.IP)}, cooldown) {
					fired++
				}
			}
		}
		if isSurgeKind(t.Kind) || isSurgeKind(t.Label) {
			upMbps := float64(t.UpBps) / 1e6
			if upMbps >= surge {
				if a.fireAlert(s, "surge-"+mac, deviceAlert{Kind: "upload-surge",
					Title: "设备上传突增", Device: name, MAC: t.MAC,
					Detail: fmt.Sprintf("%s 上传 %.1f Mbps，超过阈值 %.1f Mbps", name, upMbps, surge)}, cooldown) {
					fired++
				}
			}
		}
	}
	s.Baselined = true
	if h := now.Hour(); h < 6 {
		var totalBps int64
		for _, w := range st.WANs {
			totalBps += w.UpBps + w.DownBps
		}
		if mbps := float64(totalBps) / 1e6; mbps >= night {
			if a.fireAlert(s, "night", deviceAlert{Kind: "night-traffic",
				Title:  "半夜大流量",
				Detail: fmt.Sprintf("凌晨双线总流量 %.1f Mbps，超过阈值 %.1f Mbps", mbps, night)}, cooldown) {
				fired++
			}
		}
	}
	a.saveAlertState(s)
	return fired
}

func (a *Agent) deviceAlertWorker() {
	run := func() {
		ctx, cancel := context.WithTimeout(a.life.ctx, 20*time.Second)
		st := a.ruijieStatus(ctx)
		a.checkDeviceAlerts(st, time.Now())
		a.recordDeviceHistory(st, time.Now())
		a.syncIoTRoles(st)
		cancel()
	}
	run() // first snapshot immediately so IoT roles sync at startup
	tick := time.NewTicker(60 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-a.life.ctx.Done():
			return
		case <-tick.C:
			run()
		}
	}
}

// ---------- 7. Scheduled speed test ----------

type speedScheduleRun struct {
	AtMs     int64   `json:"atMs"`
	OK       bool    `json:"ok"`
	DownMbps float64 `json:"downMbps,omitempty"`
	UpMbps   float64 `json:"upMbps,omitempty"`
	Target   string  `json:"target,omitempty"`
	Error    string  `json:"error,omitempty"`
	Note     string  `json:"note"`
}

const ruijieSpeedNote = "锐捷侧线路无法从 R5C 直接测速（无该线路出口客户端），仅测 R5C 线；锐捷双 WAN 速率见拓扑实时值"

func (a *Agent) speedScheduleConfig() (enabled bool, hour, minute int) {
	c := a.siteConfig().SpeedSchedule
	enabled = c.Enabled == nil || *c.Enabled
	hour, minute = c.Hour, c.Minute
	if hour == 0 && minute == 0 {
		hour, minute = 4, 30
	}
	return
}

func (a *Agent) speedSchedulePath() string {
	return filepath.Join(a.life.cfg.DataDir, "speed-schedule-runs.json")
}

func (a *Agent) loadScheduleRuns() []speedScheduleRun {
	var runs []speedScheduleRun
	if b, err := os.ReadFile(a.speedSchedulePath()); err == nil {
		_ = json.Unmarshal(b, &runs)
	}
	if runs == nil {
		runs = []speedScheduleRun{}
	}
	return runs
}

var scheduleMu sync.Mutex

func (a *Agent) runScheduledSpeedTest(ctx context.Context) speedScheduleRun {
	scheduleMu.Lock()
	defer scheduleMu.Unlock()
	run := speedScheduleRun{AtMs: time.Now().UnixMilli(), Note: ruijieSpeedNote}
	cctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	res, _, err := (gatewayBridge{a}).runWAN(cctx, nil)
	if err != nil {
		run.Error = err.Error()
	} else {
		run.OK = true
		run.DownMbps, run.UpMbps, run.Target = res.DownMbps, res.UpMbps, res.Server
	}
	runs := append(a.loadScheduleRuns(), run)
	if len(runs) > 90 {
		runs = runs[len(runs)-90:]
	}
	if b, err := json.MarshalIndent(runs, "", "  "); err == nil && a.life.cfg.DataDir != "" {
		if err := atomicWriteFile(a.speedSchedulePath(), b, 0o644); err != nil {
			log.Printf("speed-schedule: persist failed: %v", err)
		}
	}
	return run
}

func (a *Agent) speedScheduleWorker() {
	for {
		enabled, hour, minute := a.speedScheduleConfig()
		now := time.Now()
		next := time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, time.Local)
		if !next.After(now) {
			next = next.Add(24 * time.Hour)
		}
		timer := time.NewTimer(time.Until(next))
		select {
		case <-a.life.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			if enabled {
				a.runScheduledSpeedTest(a.life.ctx)
			}
		}
	}
}

// ---------- routes ----------

type featuresRoutes struct{ a *Agent }

func (h featuresRoutes) register(mux *http.ServeMux) {
	mux.HandleFunc("/api/v1/node-expiry", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
		defer cancel()
		writeJSON(w, h.a.nodeExpiry(ctx))
	})
	mux.HandleFunc("/api/v1/device-alerts", func(w http.ResponseWriter, r *http.Request) {
		alertMu.Lock()
		st := h.a.loadAlertState()
		alertMu.Unlock()
		alerts := st.Alerts
		sort.Slice(alerts, func(i, j int) bool { return alerts[i].AtMs > alerts[j].AtMs })
		surge, night, cooldown := h.a.alertThresholds()
		writeJSON(w, map[string]any{
			"alerts": alerts, "knownDevices": len(st.KnownMACs),
			"thresholds": map[string]any{"uploadSurgeMbps": surge, "nightTotalMbps": night,
				"cooldownMinutes": int(cooldown.Minutes())},
			"notifyNote": "Telegram/通知通道在设置页通知面板配置后自动推送，未配置时仅页面告警",
		})
	})
	mux.HandleFunc("/api/v1/device-alerts/test", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		// Simulate: one unknown camera with a huge upload + night traffic.
		fake := &ruijieStatus{OK: true,
			Terminals: []ruijieTerminal{{Name: "sim-camera", Label: "模拟摄像头", Kind: "camera",
				IP: "192.168.110.250", MAC: "02:00:00:00:00:99", UpBps: 20_000_000, DownBps: 1_000_000}},
			WANs: []ruijieWAN{{ID: "sim", Label: "模拟", UpBps: 60_000_000, DownBps: 60_000_000}}}
		night := time.Date(2026, 1, 1, 3, 0, 0, 0, time.Local)
		fired := h.a.checkDeviceAlerts(fake, night)
		writeJSON(w, map[string]any{"ok": true, "fired": fired})
	})
	mux.HandleFunc("/api/v1/speed-schedule", func(w http.ResponseWriter, r *http.Request) {
		enabled, hour, minute := h.a.speedScheduleConfig()
		writeJSON(w, map[string]any{"enabled": enabled, "hour": hour, "minute": minute,
			"runs": h.a.loadScheduleRuns(), "note": ruijieSpeedNote})
	})
	mux.HandleFunc("/api/v1/speed-schedule/run", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		go h.a.runScheduledSpeedTest(context.Background())
		writeJSON(w, map[string]any{"ok": true, "started": true})
	})
}
