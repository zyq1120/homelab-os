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

// Local Bluetooth scan via BlueZ bluetoothctl (R5C MT7921 hci0).
// POST /api/v1/bluetooth/scan {"seconds":10} -> {ok, controller, devices:[{mac,name,rssi,paired,connected}], scannedAt, seconds}

type btScanDevice struct {
	MAC       string `json:"mac"`
	Name      string `json:"name,omitempty"`
	RSSI      *int   `json:"rssi,omitempty"`
	Paired    bool   `json:"paired,omitempty"`
	Connected bool   `json:"connected,omitempty"`
}

var (
	btAnsiRe   = regexp.MustCompile("\x1b\\[[0-9;]*m")
	btDeviceRe = regexp.MustCompile(`Device ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})(?:\s+(.*))?$`)
	btRSSIRe   = regexp.MustCompile(`Device ([0-9A-Fa-f:]{17}) RSSI: (-?\d+)`)
	btCtrlRe   = regexp.MustCompile(`Controller ([0-9A-Fa-f:]{17})`)
)

func parseBluetoothScan(out string) (string, []btScanDevice) {
	devices := map[string]*btScanDevice{}
	controller := ""
	get := func(mac string) *btScanDevice {
		mac = strings.ToUpper(mac)
		d := devices[mac]
		if d == nil {
			d = &btScanDevice{MAC: mac}
			devices[mac] = d
		}
		return d
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(btAnsiRe.ReplaceAllString(line, ""))
		if m := btCtrlRe.FindStringSubmatch(line); m != nil && controller == "" {
			controller = strings.ToUpper(m[1])
		}
		if m := btRSSIRe.FindStringSubmatch(line); m != nil {
			if v, err := strconv.Atoi(m[2]); err == nil {
				get(m[1]).RSSI = &v
			}
			continue
		}
		if m := btDeviceRe.FindStringSubmatch(line); m != nil {
			d := get(m[1])
			name := strings.TrimSpace(m[2])
			// Skip property lines like "Device MAC Paired: yes" handled below;
			// plain name lines come from scan NEW/CHG and `devices` list.
			switch {
			case strings.HasPrefix(name, "Paired:"):
				d.Paired = strings.Contains(name, "yes")
			case strings.HasPrefix(name, "Connected:"):
				d.Connected = strings.Contains(name, "yes")
			case strings.Contains(name, ":") && !strings.Contains(name, " "):
				// other property, ignore
			case name != "" && name != d.MAC:
				d.Name = name
			}
		}
	}
	list := make([]btScanDevice, 0, len(devices))
	for _, d := range devices {
		list = append(list, *d)
	}
	sort.Slice(list, func(i, j int) bool {
		ri, rj := -999, -999
		if list[i].RSSI != nil {
			ri = *list[i].RSSI
		}
		if list[j].RSSI != nil {
			rj = *list[j].RSSI
		}
		if ri != rj {
			return ri > rj
		}
		return list[i].MAC < list[j].MAC
	})
	return controller, list
}

var btScanMu sync.Mutex

func (a *Agent) registerBluetoothScan(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/bluetooth/scan", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Seconds int `json:"seconds"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body)
		seconds := body.Seconds
		if seconds <= 0 {
			seconds = 10
		}
		if seconds > 30 {
			seconds = 30
		}
		if !btScanMu.TryLock() {
			writeAPIError(w, http.StatusConflict, "conflict", "蓝牙扫描正在进行")
			return
		}
		defer btScanMu.Unlock()
		ctx, cancel := context.WithTimeout(r.Context(), time.Duration(seconds+15)*time.Second)
		defer cancel()
		scanOut, err := exec.CommandContext(ctx, "bluetoothctl", "--timeout", strconv.Itoa(seconds), "scan", "on").CombinedOutput()
		if err != nil && len(scanOut) == 0 {
			writeAPIError(w, http.StatusServiceUnavailable, "unavailable", "蓝牙扫描不可用："+err.Error())
			return
		}
		devOut, _ := exec.CommandContext(ctx, "bluetoothctl", "devices").CombinedOutput()
		showOut, _ := exec.CommandContext(ctx, "bluetoothctl", "show").CombinedOutput()
		controller, devices := parseBluetoothScan(string(scanOut) + "\n" + string(devOut) + "\n" + string(showOut))
		if devices == nil {
			devices = []btScanDevice{}
		}
		writeJSON(w, map[string]any{
			"ok": true, "controller": controller, "devices": devices,
			"seconds": seconds, "scannedAt": time.Now().Format(time.RFC3339),
		})
	})
}
