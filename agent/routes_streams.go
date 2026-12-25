package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	gw "homelab-agent/internal/gateway"
	"homelab-agent/internal/httpx"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	proxyDownDuration = gw.ProxyDownDuration
	proxyDownWarmup   = gw.ProxyDownWarmup
	proxyUpDuration   = gw.ProxyUpDuration
	proxyUpWarmup     = gw.ProxyUpWarmup
)

type (
	proxyBenchMeta  = gw.ProxyBenchMeta
	proxyDownResult = gw.ProxyDownResult
	proxyUpResult   = gw.ProxyUpResult
)

var (
	orderedBenchMirrors = gw.OrderedBenchMirrors
	probeProxyBenchMeta = gw.ProbeProxyBenchMeta
)

type streamsRoutes struct{ a *Agent }

func (h streamsRoutes) register(mux *http.ServeMux) {
	mux.HandleFunc("/api/v1/speedtest/stream", h.handleSpeedtestStream)
	mux.HandleFunc("/api/v1/speedtest/status", h.handleSpeedtestStatus)
	mux.HandleFunc("/api/v1/proxy-speedtest/stream", h.handleProxySpeedtestStream)
}

func setSSEHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
}

func (h streamsRoutes) handleSpeedtestStream(w http.ResponseWriter, r *http.Request) {
	a := h.a
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeAPIError(w, http.StatusInternalServerError, httpx.CodeInternalError, "streaming unsupported")
		return
	}
	setSSEHeaders(w)

	var sseMu sync.Mutex
	closed := false
	sendSSE := func(payload map[string]any) {
		sseMu.Lock()
		defer sseMu.Unlock()
		if closed {
			return
		}
		b, _ := json.Marshal(payload)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
		flusher.Flush()
	}

	sendSSE(map[string]any{"phase": "ping", "message": "正在连接" + a.siteConfig().SpeedNodeDisplayLabel() + "..."})
	// Run detached from the request: the test saturates the WAN link, so
	// a remote console's SSE stream can drop mid-test. Disconnecting must
	// not cancel the measurement; the frontend polls /speedtest/status
	// to recover the outcome.
	serverID := strings.TrimSpace(r.URL.Query().Get("serverId"))
	a.speedJobStart("wan")
	events := make(chan map[string]any, 512)
	type wanOutcome struct {
		res   SpeedTestResult
		saved bool
		err   error
	}
	doneCh := make(chan wanOutcome, 1)
	go func() {
		defer recoverTask("wan_speedtest_job")
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		res, saved, err := (gatewayBridge{a}).runWANServer(ctx, func(event wanEvent) {
			payload := map[string]any{"phase": event.Phase, "ms": event.Ms, "mbps": event.Mbps}
			if event.Message != "" {
				payload["message"] = event.Message
			}
			select {
			case events <- payload:
			default:
			}
		}, serverID)
		if err != nil {
			msg := "外网测速未完成，请稍后重试"
			if strings.Contains(err.Error(), "正在进行中") {
				msg = "已有测速或探测正在进行中，请稍候"
			}
			a.speedJobFinish("wan", msg, 0, 0, 0, 0, "")
		} else {
			a.speedJobFinish("wan", "", res.DownMbps, res.UpMbps, res.LatencyMs, res.JitterMs, res.Server)
		}
		doneCh <- wanOutcome{res, saved, err}
	}()
	ticker := time.NewTicker(4 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			log.Printf("streams: wan speedtest client disconnected; job continues in background")
			sseMu.Lock()
			closed = true
			sseMu.Unlock()
			return
		case payload := <-events:
			sendSSE(payload)
		case <-ticker.C:
			sendSSE(map[string]any{"phase": "keepalive"})
		case out := <-doneCh:
			// Drain any samples queued before completion.
		drain:
			for {
				select {
				case payload := <-events:
					sendSSE(payload)
				default:
					break drain
				}
			}
			if out.err != nil {
				log.Printf("streams: wan speedtest failed: %v", out.err)
				msg := "外网测速未完成，请稍后重试"
				if strings.Contains(out.err.Error(), "正在进行中") {
					msg = "已有测速或探测正在进行中，请稍候"
				}
				sendSSE(map[string]any{"phase": "error", "error": msg})
			} else {
				sendSSE(map[string]any{"phase": "done", "result": out.res, "historySaved": out.saved})
			}
			sseMu.Lock()
			closed = true
			sseMu.Unlock()
			return
		}
	}
}

func parseProxySpeedtestParams(r *http.Request) (target string, streams int, sourcePref string) {
	target = strings.TrimSpace(r.URL.Query().Get("node"))
	streams = 6
	if rawStreams := strings.TrimSpace(r.URL.Query().Get("streams")); rawStreams != "" {
		if n, err := strconv.Atoi(rawStreams); err == nil {
			streams = min(max(n, 1), 8)
		}
	}
	sourcePref = strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	if sourcePref != "cloudflare" && sourcePref != "vultr" && sourcePref != "cachefly" {
		sourcePref = "auto"
	}
	return target, streams, sourcePref
}

func (h streamsRoutes) handleProxySpeedtestStream(w http.ResponseWriter, r *http.Request) {
	a := h.a
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeAPIError(w, http.StatusInternalServerError, httpx.CodeInternalError, "streaming unsupported")
		return
	}
	target, streams, sourcePref := parseProxySpeedtestParams(r)
	if target == "" {
		writeAPIError(w, http.StatusBadRequest, httpx.CodeBadRequest, "missing node")
		return
	}
	setSSEHeaders(w)
	var sseMu sync.Mutex
	closed := false
	sendSSE := func(payload map[string]any) {
		sseMu.Lock()
		defer sseMu.Unlock()
		if closed {
			return
		}
		b, _ := json.Marshal(payload)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
		flusher.Flush()
	}
	// Detached from the request like the WAN stream: a remote console's
	// SSE can drop when the test saturates the link; the job must finish
	// and save history regardless. Writes to a gone client fail silently.
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	a.speedJobStart("proxy")
	// Heartbeat like the WAN stream: proxy latency/meta probing can take
	// >25s on a slow node, and without keepalives the frontend idle
	// timeout kills the test before throughput starts.
	stopHB := make(chan struct{})
	hbDone := make(chan struct{})
	go func() {
		defer recoverTask("proxy_speedtest_heartbeat")
		defer close(hbDone)
		ticker := time.NewTicker(4 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stopHB:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				sendSSE(map[string]any{"phase": "keepalive"})
			}
		}
	}()
	defer func() {
		close(stopHB)
		<-hbDone
		sseMu.Lock()
		closed = true
		sseMu.Unlock()
	}()

	select {
	case a.ops.proxyTestSem <- struct{}{}:
		defer func() { <-a.ops.proxyTestSem }()
	case <-ctx.Done():
		a.speedJobFinish("proxy", "代理测速排队超时，请稍后重试", 0, 0, 0, 0, target)
		return
	}

	speedGroup := h.a.siteConfig().SpeedTest.ProxyGroup
	var (
		resolvedLeaf, speedTarget, prevSel, effGroup = h.resolveProxySpeedTarget(target, speedGroup)
		meta                                         proxyBenchMeta
		downRes                                      proxyDownResult
		upRes                                        proxyUpResult
	)
	sendSSE(map[string]any{"phase": "ping", "node": target, "resolvedNode": resolvedLeaf})

	latencyMs, aborted := h.measureProxyLatency(ctx, resolvedLeaf)
	if aborted {
		a.speedJobFinish("proxy", "代理测速未完成，请稍后重试", 0, 0, 0, 0, target)
		return
	}
	latencyOk := latencyMs > 0
	sendSSE(map[string]any{"phase": "ping_done", "latencyMs": latencyMs, "latencyOk": latencyOk, "resolvedNode": resolvedLeaf})

	inSpeedGroup := speedTarget != ""
	if inSpeedGroup {
		if restore, switched := h.switchSpeedtestGroup(effGroup, speedTarget, prevSel); switched {
			defer restore()
			proxyURL, proxyErr := readNikkiMixedProxyURL()
			if proxyErr != nil || proxyURL == nil {
				a.speedJobFinish("proxy", "无法解析本地代理地址，已中止测速防止误走直连", 0, 0, 0, 0, target)
				sendSSE(map[string]any{"phase": "error", "error": "无法解析本地代理地址，已中止测速防止误走直连"})
				return
			}
			cfg := gw.ProxyWorkerConfig{
				ProxyURL:   proxyURL.String(),
				Streams:    streams,
				SourcePref: sourcePref,
			}
			runRes, runErr := (gatewayBridge{a}).runProxy(ctx, cfg, func(ev gw.ProxyEvent) {
				switch ev.Phase {
				case "meta":
					if ev.Meta != nil && (ev.Meta.ExitIP != "" || ev.Meta.ExitColo != "") {
						sendSSE(map[string]any{
							"phase": "meta", "exitIp": ev.Meta.ExitIP, "colo": ev.Meta.ExitColo, "asOrg": ev.Meta.ExitOrg,
							"streams": streams, "source": sourcePref, "node": target, "resolved": resolvedLeaf,
						})
					}
				case "down":
					sendSSE(map[string]any{"phase": "down", "ms": ev.Ms, "mbps": ev.Mbps, "avgMbps": ev.AvgMbps, "streams": streams})
				case "up":
					sendSSE(map[string]any{"phase": "up", "ms": ev.Ms, "mbps": ev.Mbps})
				}
			})
			if runErr != nil {
				log.Printf("streams: proxy speedtest failed: %v", runErr)
				msg := "代理测速未完成，请稍后重试"
				if errors.Is(runErr, gw.ErrProxySpeedBusy) {
					msg = gw.ErrProxySpeedBusy.Error()
				}
				a.speedJobFinish("proxy", msg, 0, 0, float64(latencyMs), 0, target)
				sendSSE(map[string]any{"phase": "error", "error": msg})
				return
			}
			meta, downRes, upRes = runRes.Meta, runRes.Down, runRes.Up
		}
	}

	historySaved := h.saveProxySpeedHistory(target, resolvedLeaf, streams, latencyMs, downRes, upRes)
	if downRes.ThroughputOK {
		a.speedJobFinish("proxy", "", downRes.DownMbps, upRes.UpMbps, float64(latencyMs), 0, target)
	} else {
		a.speedJobFinish("proxy", "代理吞吐测速失败，请切换节点重试", downRes.DownMbps, upRes.UpMbps, float64(latencyMs), 0, target)
	}
	var upMbpsVal any
	if upRes.UpOK {
		upMbpsVal = upRes.UpMbps
	}
	sendSSE(map[string]any{
		"phase": "done", "ok": latencyOk || downRes.ThroughputOK,
		"latencyOk": latencyOk, "throughputOk": downRes.ThroughputOK, "downloadOk": downRes.ThroughputOK,
		"uploadOk": upRes.UpOK, "upOk": upRes.UpOK, "historySaved": historySaved,
		"routed": inSpeedGroup, "node": target, "resolvedNode": resolvedLeaf,
		"latencyMs": latencyMs, "downMbps": downRes.DownMbps, "peakDownMbps": downRes.PeakDownMbps,
		"upMbps": upMbpsVal, "bytes": downRes.BytesRead, "streams": streams, "source": downRes.UsedSource,
		"exitIp": meta.ExitIP, "colo": meta.ExitColo, "asOrg": meta.ExitOrg,
		"timestamp": time.Now().In(cstZone).Format("15:04:05"),
		"result":    map[string]any{"downMbps": downRes.DownMbps, "upMbps": upMbpsVal, "latencyMs": latencyMs, "jitterMs": 0},
	})
}

// resolveProxySpeedTarget finds the leaf node and the Selector group that
// can route the bench through it. When no dedicated speed-test group is
// configured (e.g. OpenClash setups with a single PROXY group), it falls
// back to any Selector group containing the target leaf; the group is
// switched for the test and restored afterwards by the caller.
func (h streamsRoutes) resolveProxySpeedTarget(target, speedGroup string) (resolvedLeaf, speedTarget, prevSel, effGroup string) {
	ob := opsBridge(h)
	ob.refreshMihomoMeta(true)
	mi := ob.readMihomoCached()
	type mProxy struct {
		Type string   `json:"type"`
		Now  string   `json:"now"`
		All  []string `json:"all"`
	}
	parsed := make(map[string]mProxy, len(mi.Proxies))
	for k, raw := range mi.Proxies {
		var mp mProxy
		if json.Unmarshal(raw, &mp) == nil {
			parsed[k] = mp
		}
	}
	resolvedLeaf = target
	for range 6 {
		mp, ok := parsed[resolvedLeaf]
		if !ok || mp.Now == "" {
			break
		}
		resolvedLeaf = mp.Now
	}
	matchIn := func(name string, sg mProxy) (string, bool) {
		for _, item := range sg.All {
			if item == target {
				return target, true
			}
		}
		if resolvedLeaf != "" && resolvedLeaf != target {
			for _, item := range sg.All {
				if item == resolvedLeaf {
					return resolvedLeaf, true
				}
			}
		}
		return "", false
	}
	if sg, ok := parsed[speedGroup]; ok && speedGroup != "" {
		if tgt, hit := matchIn(speedGroup, sg); hit {
			return resolvedLeaf, tgt, sg.Now, speedGroup
		}
		return resolvedLeaf, "", sg.Now, speedGroup
	}
	// No dedicated group configured or it does not exist: use any Selector
	// group that contains the leaf, preferring one already selecting it.
	var fallbackName, fallbackTgt, fallbackPrev string
	for name, mp := range parsed {
		if mp.Type != "Selector" || len(mp.All) == 0 {
			continue
		}
		tgt, hit := matchIn(name, mp)
		if !hit {
			continue
		}
		if mp.Now == tgt {
			return resolvedLeaf, tgt, mp.Now, name
		}
		if fallbackName == "" {
			fallbackName, fallbackTgt, fallbackPrev = name, tgt, mp.Now
		}
	}
	if fallbackName != "" {
		return resolvedLeaf, fallbackTgt, fallbackPrev, fallbackName
	}
	return resolvedLeaf, "", "", speedGroup
}

func (h streamsRoutes) measureProxyLatency(ctx context.Context, resolvedLeaf string) (int, bool) {
	var samples []int
	for range 2 {
		if ctx.Err() != nil {
			return 0, true
		}
		if d := h.a.measureMihomoNodeDelay(ctx, resolvedLeaf); d > 0 {
			samples = append(samples, d)
		}
	}
	if len(samples) == 0 {
		return 0, false
	}
	sum := 0
	for _, d := range samples {
		sum += d
	}
	return sum / len(samples), false
}

func (h streamsRoutes) switchSpeedtestGroup(speedGroup, speedTarget, prevSel string) (func(), bool) {
	ob := opsBridge(h)
	pl, _ := json.Marshal(map[string]string{"name": speedTarget})
	r2, err := ob.mihomoReq(http.MethodPut, "/proxies/"+url.PathEscape(speedGroup), bytes.NewReader(pl))
	if err != nil {
		return nil, false
	}
	_ = r2.Body.Close()
	if r2.StatusCode >= 400 {
		return nil, false
	}
	restore := func() {
		restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		checkResp, err := ob.mihomoReqCtx(restoreCtx, http.MethodGet, "/proxies/"+url.PathEscape(speedGroup), nil)
		if err != nil {
			log.Printf("streams: restore %s check failed: %v", speedGroup, err)
			return
		}
		var cur struct {
			Now string `json:"now"`
		}
		_ = json.NewDecoder(checkResp.Body).Decode(&cur)
		_ = checkResp.Body.Close()
		if cur.Now == speedTarget && prevSel != "" && prevSel != speedTarget {
			rpl, _ := json.Marshal(map[string]string{"name": prevSel})
			if r3, err := ob.mihomoReqCtx(restoreCtx, http.MethodPut, "/proxies/"+url.PathEscape(speedGroup), bytes.NewReader(rpl)); err != nil {
				log.Printf("streams: restore %s failed: %v", speedGroup, err)
			} else {
				_ = r3.Body.Close()
			}
		}
	}
	return restore, true
}

func (h streamsRoutes) saveProxySpeedHistory(target, resolvedLeaf string, streams, latencyMs int, downRes proxyDownResult, upRes proxyUpResult) bool {
	if !downRes.ThroughputOK {
		return false
	}
	label := target
	if resolvedLeaf != "" && resolvedLeaf != target {
		label = fmt.Sprintf("%s → %s", target, resolvedLeaf)
	}
	var upPtr *float64
	if upRes.UpOK {
		u := upRes.UpMbps
		upPtr = &u
	}
	srcTag := "cloudflare-proxy"
	if downRes.UsedSource != "" {
		srcTag = downRes.UsedSource + "-proxy"
	}
	_, herr := h.a.appendSpeedHistory(SpeedHistoryItem{
		Type:        "proxy",
		DownMbps:    downRes.DownMbps,
		UpMbps:      upPtr,
		LatencyMs:   float64(latencyMs),
		JitterMs:    0,
		Target:      label,
		Device:      fmt.Sprintf("%s (%dT)", h.a.siteConfig().GatewayDeviceLabel(), streams),
		Source:      srcTag,
		DownBytes:   downRes.TotalBytes,
		UpBytes:     upRes.TotalBytes,
		DownSamples: downRes.Samples,
		UpSamples:   upRes.Samples,
	})
	return herr == nil
}
