package main

import (
	"encoding/json"
	"homelab-agent/internal/httpx"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Speed tests saturate the WAN link they measure. When the console is
// opened remotely (e.g. over Tailscale), the SSE stream carrying live
// samples shares that saturated link and can be dropped mid-test even
// though the router-side test is healthy. The test therefore runs as a
// detached job: losing the SSE connection neither cancels it nor loses
// the result. The job state below lets the frontend poll for the outcome
// after a disconnect, and the finished state is persisted so a failure
// still leaves a record instead of vanishing.

type speedJobState struct {
	Running      bool    `json:"running"`
	Kind         string  `json:"kind,omitempty"` // "wan" | "proxy"
	StartedAtMs  int64   `json:"startedAtMs,omitempty"`
	FinishedAtMs int64   `json:"finishedAtMs,omitempty"`
	Error        string  `json:"error,omitempty"`
	DownMbps     float64 `json:"downMbps,omitempty"`
	UpMbps       float64 `json:"upMbps,omitempty"`
	LatencyMs    float64 `json:"latencyMs,omitempty"`
	JitterMs     float64 `json:"jitterMs,omitempty"`
	Target       string  `json:"target,omitempty"`
}

var speedJob = struct {
	mu    sync.Mutex
	state speedJobState
}{}

func speedJobFilePath(dataDir string) string {
	return filepath.Join(dataDir, "speed-job.json")
}

func (a *Agent) speedJobStart(kind string) {
	speedJob.mu.Lock()
	speedJob.state = speedJobState{Running: true, Kind: kind, StartedAtMs: time.Now().UnixMilli()}
	speedJob.mu.Unlock()
}

func (a *Agent) speedJobFinish(kind, errMsg string, down, up, latency, jitter float64, target string) {
	speedJob.mu.Lock()
	started := speedJob.state.StartedAtMs
	if speedJob.state.Kind != kind {
		started = 0
	}
	speedJob.state = speedJobState{
		Running: false, Kind: kind, StartedAtMs: started,
		FinishedAtMs: time.Now().UnixMilli(), Error: errMsg,
		DownMbps: down, UpMbps: up, LatencyMs: latency, JitterMs: jitter, Target: target,
	}
	state := speedJob.state
	speedJob.mu.Unlock()
	if a.life.cfg.DataDir == "" {
		return
	}
	b, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return
	}
	if err := atomicWriteFile(speedJobFilePath(a.life.cfg.DataDir), b, 0o644); err != nil {
		log.Printf("speed-job: persist failed: %v", err)
	}
}

func (a *Agent) speedJobSnapshot() speedJobState {
	speedJob.mu.Lock()
	state := speedJob.state
	speedJob.mu.Unlock()
	if state.Kind != "" || a.life.cfg.DataDir == "" {
		return state
	}
	// After an agent restart the in-memory state is empty; fall back to
	// the persisted record of the last finished job.
	b, err := os.ReadFile(speedJobFilePath(a.life.cfg.DataDir))
	if err != nil {
		return state
	}
	var saved speedJobState
	if json.Unmarshal(b, &saved) == nil {
		saved.Running = false
		return saved
	}
	return state
}

func (h streamsRoutes) handleSpeedtestStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, httpx.CodeMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Cache-Control", "no-store, no-transform")
	writeJSON(w, h.a.speedJobSnapshot())
}
