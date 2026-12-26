package main

// 2026-12-26 batch: (2) device online history, (3) dual-line speed
// comparison, (4) AP roaming records, (6) one-click backup/restore.
// History/roaming derive from the existing per-minute Ruijie snapshot
// (local eWeb collection); granularity is therefore ~1 minute and the
// UI says so. Nothing is fabricated: unknown AP stays empty.

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"homelab-agent/internal/httpx"
)

// ---------- 2+4. Online history & roaming ----------

type deviceHistoryEvent struct {
	AtMs int64  `json:"atMs"`
	Kind string `json:"kind"` // online|offline|roam
	MAC  string `json:"mac"`
	Name string `json:"name"`
	IP   string `json:"ip,omitempty"`
	From string `json:"from,omitempty"` // AP host/label before roam
	To   string `json:"to,omitempty"`
	Band string `json:"band,omitempty"`
	RSSI string `json:"rssi,omitempty"`
}

type deviceHistoryEntry struct {
	MAC       string `json:"mac"`
	Name      string `json:"name"`
	IP        string `json:"ip,omitempty"`
	Online    bool   `json:"online"`
	FirstSeen int64  `json:"firstSeenMs"`
	LastSeen  int64  `json:"lastSeenMs"`
	APHost    string `json:"apHost,omitempty"`
	APLabel   string `json:"apLabel,omitempty"`
	Band      string `json:"band,omitempty"`
	RSSI      string `json:"rssi,omitempty"`
	Roams     int    `json:"roams"`
}

type deviceHistoryState struct {
	Devices map[string]*deviceHistoryEntry `json:"devices"`
	Events  []deviceHistoryEvent           `json:"events"`
}

var historyMu sync.Mutex

func (a *Agent) deviceHistoryPath() string {
	return filepath.Join(a.life.cfg.DataDir, "device-history.json")
}

func (a *Agent) loadDeviceHistory() *deviceHistoryState {
	st := &deviceHistoryState{Devices: map[string]*deviceHistoryEntry{}}
	if b, err := os.ReadFile(a.deviceHistoryPath()); err == nil {
		_ = json.Unmarshal(b, st)
		if st.Devices == nil {
			st.Devices = map[string]*deviceHistoryEntry{}
		}
	}
	return st
}

// recordDeviceHistory folds one Ruijie snapshot into history. Pure
// transition logic is split out for tests.
func applyHistorySnapshot(st *deviceHistoryState, terms []ruijieTerminal, nowMs int64) {
	// Purge phantom records stored before collection filtering existed.
	for mac, e := range st.Devices {
		if !validRuijieTerminal(e.MAC, e.IP) {
			delete(st.Devices, mac)
		}
	}
	kept := st.Events[:0]
	for _, ev := range st.Events {
		if validRuijieTerminal(ev.MAC, ev.IP) {
			kept = append(kept, ev)
		}
	}
	st.Events = kept
	seen := map[string]bool{}
	for _, t := range terms {
		if !validRuijieTerminal(t.MAC, t.IP) {
			continue
		}
		mac := strings.ToLower(strings.TrimSpace(t.MAC))
		seen[mac] = true
		name := t.Label
		if name == "" {
			name = t.Name
		}
		e, ok := st.Devices[mac]
		if !ok {
			e = &deviceHistoryEntry{MAC: t.MAC, FirstSeen: nowMs}
			st.Devices[mac] = e
		}
		if !e.Online {
			st.Events = append(st.Events, deviceHistoryEvent{AtMs: nowMs, Kind: "online",
				MAC: t.MAC, Name: name, IP: t.IP, To: apDisplay(t.APLabel, t.APHost), Band: t.Band, RSSI: t.RSSI})
		} else if e.APHost != "" && t.APHost != "" && e.APHost != t.APHost {
			e.Roams++
			st.Events = append(st.Events, deviceHistoryEvent{AtMs: nowMs, Kind: "roam",
				MAC: t.MAC, Name: name, IP: t.IP,
				From: apDisplay(e.APLabel, e.APHost), To: apDisplay(t.APLabel, t.APHost),
				Band: t.Band, RSSI: t.RSSI})
		}
		e.Name, e.IP, e.Online, e.LastSeen = name, t.IP, true, nowMs
		if t.APHost != "" {
			e.APHost, e.APLabel = t.APHost, t.APLabel
		}
		e.Band, e.RSSI = t.Band, t.RSSI
	}
	for mac, e := range st.Devices {
		if e.Online && !seen[mac] {
			e.Online = false
			st.Events = append(st.Events, deviceHistoryEvent{AtMs: nowMs, Kind: "offline",
				MAC: e.MAC, Name: e.Name, IP: e.IP, From: apDisplay(e.APLabel, e.APHost)})
		}
	}
	if len(st.Events) > 2000 {
		st.Events = st.Events[len(st.Events)-2000:]
	}
}

func apDisplay(label, host string) string {
	if label != "" && host != "" {
		return label + " (" + host + ")"
	}
	if label != "" {
		return label
	}
	return host
}

func (a *Agent) recordDeviceHistory(st *ruijieStatus, now time.Time) {
	if st == nil || !st.OK || a.life.cfg.DataDir == "" {
		return
	}
	historyMu.Lock()
	defer historyMu.Unlock()
	s := a.loadDeviceHistory()
	applyHistorySnapshot(s, st.Terminals, now.UnixMilli())
	if b, err := json.MarshalIndent(s, "", "  "); err == nil {
		if err := atomicWriteFile(a.deviceHistoryPath(), b, 0o600); err != nil {
			log.Printf("device-history: persist failed: %v", err)
		}
	}
}

// ---------- 3. Dual-line speed comparison ----------

type dualLineResult struct {
	AtMs    int64      `json:"atMs"`
	Running bool       `json:"running"`
	R5C     *lineSpeed `json:"r5c,omitempty"`
	Ruijie  *lineSpeed `json:"ruijie,omitempty"`
	Note    string     `json:"note"`
}

type lineSpeed struct {
	OK        bool    `json:"ok"`
	DownMbps  float64 `json:"downMbps,omitempty"`
	UpMbps    float64 `json:"upMbps,omitempty"`
	LatencyMs float64 `json:"latencyMs,omitempty"`
	Target    string  `json:"target,omitempty"`
	Error     string  `json:"error,omitempty"`
}

var dualLineMu sync.Mutex
var dualLineState = dualLineResult{Note: dualLineNote}

const dualLineNote = "同一 Apple 国内 CDN 节点对比：R5C 线走自身 PPPoE；锐捷线经 eth2 源地址临时策略路由走锐捷移动 WAN，测完自动清除"

func (a *Agent) dualLinePath() string {
	return filepath.Join(a.life.cfg.DataDir, "dual-line-speed.json")
}

func (a *Agent) loadDualLine() dualLineResult {
	dualLineMu.Lock()
	defer dualLineMu.Unlock()
	if dualLineState.AtMs == 0 && a.life.cfg.DataDir != "" {
		if b, err := os.ReadFile(a.dualLinePath()); err == nil {
			var r dualLineResult
			if json.Unmarshal(b, &r) == nil {
				dualLineState = r
			}
		}
	}
	dualLineState.Note = dualLineNote
	return dualLineState
}

// ruijieLineSpeed measures via eth2: temporary ip rule routes the
// eth2 source address through the Ruijie gateway (its own mobile
// WAN in master mode), HTTP transfer against Apple CDN, rule removed.
func ruijieLineSpeed(ctx context.Context) lineSpeed {
	out := lineSpeed{Target: "Apple 国内 CDN（经锐捷移动 WAN）"}
	src := "192.168.110.192"
	run := func(args ...string) error {
		c := exec.CommandContext(ctx, "ip", args...)
		c.Stdout, c.Stderr = io.Discard, io.Discard
		return c.Run()
	}
	// table 110: default via Ruijie LAN gateway
	_ = run("route", "replace", "default", "via", "192.168.110.1", "dev", "eth2", "table", "110")
	if err := run("rule", "add", "from", src, "lookup", "110", "priority", "1100"); err != nil {
		out.Error = "临时策略路由添加失败: " + err.Error()
		return out
	}
	defer func() {
		_ = run("rule", "del", "from", src, "lookup", "110", "priority", "1100")
		_ = run("route", "flush", "table", "110")
	}()
	local := &net.TCPAddr{IP: net.ParseIP(src)}
	resolver := &net.Resolver{PreferGo: true, Dial: func(c context.Context, network, _ string) (net.Conn, error) {
		d := net.Dialer{Timeout: 5 * time.Second, LocalAddr: &net.UDPAddr{IP: net.ParseIP(src)}}
		return d.DialContext(c, "udp", "223.5.5.5:53")
	}}
	dialer := &net.Dialer{Timeout: 8 * time.Second, LocalAddr: local, Resolver: resolver}
	client := &http.Client{Transport: &http.Transport{DialContext: dialer.DialContext, DisableCompression: true}}
	// latency
	start := time.Now()
	resp, err := client.Get("https://mensura.cdn-apple.com/api/v1/gm/small")
	if err != nil {
		out.Error = err.Error()
		return out
	}
	io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
	resp.Body.Close()
	out.LatencyMs = float64(time.Since(start).Microseconds()) / 1000
	// download 6s, 4 streams
	down, err := appleTransfer(ctx, client, true)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.DownMbps = down
	up, err := appleTransfer(ctx, client, false)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.UpMbps = up
	out.OK = true
	return out
}

func appleTransfer(ctx context.Context, client *http.Client, download bool) (float64, error) {
	const streams = 4
	const dur = 6 * time.Second
	tctx, cancel := context.WithTimeout(ctx, dur+15*time.Second)
	defer cancel()
	var mu sync.Mutex
	var total int64
	var wg sync.WaitGroup
	start := time.Now()
	deadline := start.Add(dur)
	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for time.Now().Before(deadline) {
				var n int64
				var err error
				if download {
					var resp *http.Response
					req, _ := http.NewRequestWithContext(tctx, http.MethodGet, "https://mensura.cdn-apple.com/api/v1/gm/large", nil)
					resp, err = client.Do(req)
					if err == nil {
						buf := make([]byte, 64*1024)
						for time.Now().Before(deadline) {
							var r int
							r, err = resp.Body.Read(buf)
							n += int64(r)
							if err != nil {
								break
							}
						}
						resp.Body.Close()
						err = nil
					}
				} else {
					body := &countingReader{remaining: 64 << 20, deadline: deadline}
					req, _ := http.NewRequestWithContext(tctx, http.MethodPost, "https://mensura.cdn-apple.com/api/v1/gm/slurp", body)
					req.ContentLength = 64 << 20
					var resp *http.Response
					resp, err = client.Do(req)
					if resp != nil {
						io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
						resp.Body.Close()
					}
					n = body.sent
					err = nil
				}
				mu.Lock()
				total += n
				mu.Unlock()
				if err != nil || n == 0 {
					return
				}
			}
		}()
	}
	wg.Wait()
	elapsed := time.Since(start).Seconds()
	if elapsed > dur.Seconds()+2 {
		elapsed = dur.Seconds()
	}
	if total == 0 {
		return 0, errors.New("无数据传输")
	}
	return float64(total) * 8 / elapsed / 1e6, nil
}

type countingReader struct {
	remaining int64
	sent      int64
	deadline  time.Time
	buf       [64 * 1024]byte
}

func (c *countingReader) Read(p []byte) (int, error) {
	if c.remaining <= 0 || time.Now().After(c.deadline) {
		return 0, io.EOF
	}
	n := int64(len(p))
	if n > c.remaining {
		n = c.remaining
	}
	c.remaining -= n
	c.sent += n
	return int(n), nil
}

func (a *Agent) runDualLineSpeed(ctx context.Context) {
	dualLineMu.Lock()
	if dualLineState.Running {
		dualLineMu.Unlock()
		return
	}
	dualLineState.Running = true
	dualLineMu.Unlock()
	res := dualLineResult{AtMs: time.Now().UnixMilli(), Note: dualLineNote}
	// R5C line first (same Apple node, strict).
	r5c := lineSpeed{Target: "Apple 国内 CDN（R5C PPPoE）"}
	cctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	sres, _, err := (gatewayBridge{a}).runWANServer(cctx, nil, "cn:apple-cdn")
	cancel()
	if err != nil {
		r5c.Error = err.Error()
	} else {
		r5c.OK, r5c.DownMbps, r5c.UpMbps, r5c.LatencyMs = true, sres.DownMbps, sres.UpMbps, sres.LatencyMs
	}
	res.R5C = &r5c
	rctx, cancel2 := context.WithTimeout(ctx, 2*time.Minute)
	rj := ruijieLineSpeed(rctx)
	cancel2()
	res.Ruijie = &rj
	dualLineMu.Lock()
	dualLineState = res
	dualLineMu.Unlock()
	if b, err := json.MarshalIndent(res, "", "  "); err == nil && a.life.cfg.DataDir != "" {
		if err := atomicWriteFile(a.dualLinePath(), b, 0o644); err != nil {
			log.Printf("dual-line: persist failed: %v", err)
		}
	}
}

// ---------- 6. One-click backup / restore ----------

// Bundle: tar.gz with openwrt-backup.tar.gz (sysupgrade -b) +
// homelab/ data files (json configs & history; password files are
// included because restore needs them, bundle is 600 and the UI
// warns to keep it private) + manifest.json.
func (a *Agent) buildBackupBundle(ctx context.Context) ([]byte, error) {
	owrt, err := exec.CommandContext(ctx, "sysupgrade", "-b", "-").Output()
	if err != nil || len(owrt) < 1024 {
		return nil, fmt.Errorf("sysupgrade 备份失败: %v", err)
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	add := func(name string, data []byte, mode int64) error {
		if err := tw.WriteHeader(&tar.Header{Name: name, Size: int64(len(data)), Mode: mode, ModTime: time.Now()}); err != nil {
			return err
		}
		_, err := tw.Write(data)
		return err
	}
	manifest, _ := json.MarshalIndent(map[string]any{
		"createdAtMs": time.Now().UnixMilli(), "kind": "homelab-r5c-backup", "version": 1}, "", "  ")
	if err := add("manifest.json", manifest, 0o644); err != nil {
		return nil, err
	}
	if err := add("openwrt-backup.tar.gz", owrt, 0o600); err != nil {
		return nil, err
	}
	entries, _ := os.ReadDir(a.life.cfg.DataDir)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !(strings.HasSuffix(name, ".json") || strings.HasSuffix(name, ".pass") || name == "auth.json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(a.life.cfg.DataDir, name))
		if err != nil || len(data) > 8<<20 {
			continue
		}
		if err := add("homelab/"+name, data, 0o600); err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// restoreBackupBundle validates then restores. Current state is
// snapshotted to DataDir/pre-restore-<ts>.tar.gz first.
func (a *Agent) restoreBackupBundle(ctx context.Context, bundle []byte) (map[string]any, error) {
	gz, err := gzip.NewReader(bytes.NewReader(bundle))
	if err != nil {
		return nil, errors.New("不是有效的 gzip 备份包")
	}
	tr := tar.NewReader(gz)
	var owrt []byte
	homelab := map[string][]byte{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("备份包损坏")
		}
		if hdr.Size > 32<<20 {
			return nil, errors.New("备份包内文件过大")
		}
		data, err := io.ReadAll(io.LimitReader(tr, 32<<20))
		if err != nil {
			return nil, err
		}
		switch {
		case hdr.Name == "openwrt-backup.tar.gz":
			owrt = data
		case strings.HasPrefix(hdr.Name, "homelab/"):
			base := filepath.Base(hdr.Name)
			if base != "." && base != "/" && !strings.Contains(base, "..") {
				homelab[base] = data
			}
		}
	}
	if len(owrt) < 1024 {
		return nil, errors.New("备份包缺少 OpenWrt 配置")
	}
	// Snapshot current state for rollback.
	snapName := ""
	if snap, err := a.buildBackupBundle(ctx); err == nil {
		snapName = fmt.Sprintf("pre-restore-%s.tar.gz", time.Now().Format("20060102-150405"))
		if err := atomicWriteFile(filepath.Join(a.life.cfg.DataDir, snapName), snap, 0o600); err != nil {
			log.Printf("backup: pre-restore snapshot failed: %v", err)
			snapName = ""
		}
	}
	// Restore OpenWrt config via sysupgrade -r (config only, no flash).
	tmp, err := os.CreateTemp(a.life.cfg.DataDir, ".restore-*.tar.gz")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(owrt); err != nil {
		tmp.Close()
		return nil, err
	}
	tmp.Close()
	out, err := exec.CommandContext(ctx, "sysupgrade", "-r", tmp.Name()).CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("sysupgrade 恢复失败: %v %s", err, strings.TrimSpace(string(out)))
	}
	restored := 0
	for name, data := range homelab {
		if err := atomicWriteFile(filepath.Join(a.life.cfg.DataDir, name), data, 0o600); err == nil {
			restored++
		}
	}
	return map[string]any{"ok": true, "homelabFiles": restored, "preRestoreSnapshot": snapName,
		"note": "OpenWrt 配置与 HomeLab 数据已恢复，建议重启路由器使全部配置生效"}, nil
}

// ---------- routes ----------

func (a *Agent) registerFeatures2346(mux *http.ServeMux) {
	mux.HandleFunc("/api/v1/device-history", func(w http.ResponseWriter, r *http.Request) {
		historyMu.Lock()
		st := a.loadDeviceHistory()
		historyMu.Unlock()
		devices := make([]*deviceHistoryEntry, 0, len(st.Devices))
		for _, d := range st.Devices {
			devices = append(devices, d)
		}
		sort.Slice(devices, func(i, j int) bool {
			if devices[i].Online != devices[j].Online {
				return devices[i].Online
			}
			return devices[i].LastSeen > devices[j].LastSeen
		})
		events := st.Events
		kind := r.URL.Query().Get("kind")
		if kind != "" {
			filtered := []deviceHistoryEvent{}
			for _, e := range events {
				if e.Kind == kind {
					filtered = append(filtered, e)
				}
			}
			events = filtered
		}
		if len(events) > 300 {
			events = events[len(events)-300:]
		}
		// newest first
		for i, j := 0, len(events)-1; i < j; i, j = i+1, j-1 {
			events[i], events[j] = events[j], events[i]
		}
		if events == nil {
			events = []deviceHistoryEvent{}
		}
		writeJSON(w, map[string]any{"devices": devices, "events": events,
			"note": "每分钟采集一次锐捷终端快照推导上下线与 AP 漫游，时间粒度约 1 分钟"})
	})
	mux.HandleFunc("/api/v1/dual-line-speed", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, a.loadDualLine())
	})
	mux.HandleFunc("/api/v1/dual-line-speed/run", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
			return
		}
		go a.runDualLineSpeed(context.Background())
		writeJSON(w, map[string]any{"ok": true, "started": true})
	})
	mux.HandleFunc("/api/v1/backup/bundle", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
		defer cancel()
		bundle, err := a.buildBackupBundle(ctx)
		if err != nil {
			writeAPIError(w, http.StatusInternalServerError, httpx.CodeInternalError, err.Error())
			return
		}
		a.recordAudit("operation", "info", "下载一键备份包", map[string]string{"client": requestClientIP(r)})
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/gzip")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="homelab-backup-%s.tar.gz"`, time.Now().Format("20060102-1504")))
		w.Header().Set("Content-Length", fmt.Sprint(len(bundle)))
		_, _ = w.Write(bundle)
	})
	mux.HandleFunc("/api/v1/backup/restore", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
			return
		}
		if !a.confirmed(r, "backup-restore", "backup") {
			writeAPIError(w, http.StatusPreconditionRequired, httpx.CodeConfirmRequired, "需要二次确认")
			return
		}
		data, err := io.ReadAll(io.LimitReader(r.Body, 33<<20))
		if err != nil || len(data) < 1024 {
			writeAPIError(w, http.StatusBadRequest, httpx.CodeBadRequest, "备份包无效或过大")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
		defer cancel()
		res, err := a.restoreBackupBundle(ctx, data)
		if err != nil {
			writeAPIError(w, http.StatusInternalServerError, httpx.CodeInternalError, err.Error())
			return
		}
		a.recordAudit("operation", "warn", "一键恢复备份包", map[string]string{"client": requestClientIP(r)})
		writeJSON(w, res)
	})
}
