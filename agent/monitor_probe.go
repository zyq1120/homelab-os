package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// R5C second measurement point: MT7921 monitor-mode listening.
// POST /api/v1/wifi/monitor-probe {"seconds":36}
// Temporarily downs the local AP (0 clients expected), hops the Mesh
// channels capturing radiotap RSSI per transmitter MAC, restores Wi-Fi.

type monObs struct {
	MAC     string `json:"mac"`
	RSSI    int    `json:"rssi"`
	Channel int    `json:"channel"`
	Frames  int    `json:"frames"`
}

var (
	monSARe     = regexp.MustCompile(`SA:([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})`)
	monSignalRe = regexp.MustCompile(`signal (-?\d+)dBm`)
)

func parseMonitorCapture(out string, channel int, into map[string]*monObs) {
	for _, line := range strings.Split(out, "\n") {
		sa := monSARe.FindStringSubmatch(line)
		sig := monSignalRe.FindStringSubmatch(line)
		if sa == nil || sig == nil {
			continue
		}
		v, err := strconv.Atoi(sig[1])
		if err != nil || v >= 0 {
			continue
		}
		mac := strings.ToLower(sa[1])
		o := into[mac]
		if o == nil {
			o = &monObs{MAC: mac, RSSI: v, Channel: channel}
			into[mac] = o
		}
		o.Frames++
		if v > o.RSSI {
			o.RSSI = v
			o.Channel = channel
		}
	}
}

var monProbeMu sync.Mutex

func (a *Agent) registerMonitorProbe(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/wifi/monitor-probe", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Seconds int `json:"seconds"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
		seconds := body.Seconds
		if seconds <= 0 {
			seconds = 36
		}
		if seconds > 90 {
			seconds = 90
		}
		if !monProbeMu.TryLock() {
			writeAPIError(w, http.StatusConflict, "conflict", "探测正在进行")
			return
		}
		defer monProbeMu.Unlock()
		channels := []int{6, 2, 8, 48, 40, 161}
		per := seconds / len(channels)
		if per < 2 {
			per = 2
		}
		ctx, cancel := context.WithTimeout(r.Context(), time.Duration(seconds+60)*time.Second)
		defer cancel()
		run := func(args ...string) (string, error) {
			out, err := exec.CommandContext(ctx, args[0], args[1:]...).CombinedOutput()
			return string(out), err
		}
		// Restore local Wi-Fi no matter what.
		defer func() {
			_, _ = exec.Command("iw", "dev", "mon0", "del").CombinedOutput()
			_, _ = exec.Command("wifi", "up").CombinedOutput()
		}()
		if _, err := run("wifi", "down"); err != nil {
			writeAPIError(w, http.StatusServiceUnavailable, "unavailable", "无法暂停本地 Wi-Fi")
			return
		}
		time.Sleep(2 * time.Second)
		if out, err := run("iw", "phy", "phy0", "interface", "add", "mon0", "type", "monitor", "flags", "control", "otherbss", "fcsfail"); err != nil {
			writeAPIError(w, http.StatusServiceUnavailable, "unavailable", "monitor 接口创建失败："+strings.TrimSpace(out))
			return
		}
		_, _ = run("ip", "link", "set", "mon0", "up")
		obs := map[string]*monObs{}
		totalFrames := 0
		for _, ch := range channels {
			if _, err := run("iw", "dev", "mon0", "set", "channel", strconv.Itoa(ch)); err != nil {
				continue
			}
			cctx, ccancel := context.WithTimeout(ctx, time.Duration(per)*time.Second)
			out, _ := exec.CommandContext(cctx, "tcpdump", "-i", "mon0", "-e", "-n", "-v").CombinedOutput()
			ccancel()
			before := 0
			for _, o := range obs {
				before += o.Frames
			}
			parseMonitorCapture(string(out), ch, obs)
			after := 0
			for _, o := range obs {
				after += o.Frames
			}
			totalFrames += after - before
		}
		list := make([]monObs, 0, len(obs))
		for _, o := range obs {
			list = append(list, *o)
		}
		sort.Slice(list, func(i, j int) bool { return list[i].RSSI > list[j].RSSI })
		writeJSON(w, map[string]any{
			"ok": true, "observations": list, "frames": totalFrames,
			"channels": channels, "seconds": seconds, "probedAt": time.Now().Format(time.RFC3339),
		})
	})
}
