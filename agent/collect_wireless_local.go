package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"homelab-agent/internal/sysx"
)

// Local WiFi radios on the gateway itself (e.g. NanoPi R5C MT7921), read via
// ubus iwinfo. The Xiaomi AP path only covers an external AP over SSH, so a
// gateway with its own radio showed no WiFi hardware at all.

type iwinfoDevices struct {
	Devices []string `json:"devices"`
}

type iwinfoInfo struct {
	Phy        string `json:"phy"`
	SSID       string `json:"ssid"`
	Mode       string `json:"mode"`
	Channel    int    `json:"channel"`
	Frequency  int    `json:"frequency"`
	TxPower    int    `json:"txpower"`
	Noise      int    `json:"noise"`
	HtMode     string `json:"htmode"`
	HwMode     string `json:"hwmode"`
	Encryption struct {
		Enabled bool  `json:"enabled"`
		WPA     []int `json:"wpa"`
	} `json:"encryption"`
	Hardware struct {
		ID   []int  `json:"id"`
		Name string `json:"name"`
	} `json:"hardware"`
}

type iwinfoAssoc struct {
	Results []json.RawMessage `json:"results"`
}

var localRadioRateState = struct {
	sync.Mutex
	prev map[string]struct {
		rx, tx uint64
		at     time.Time
	}
}{prev: map[string]struct {
	rx, tx uint64
	at     time.Time
}{}}

func ubusIwinfo(ctx context.Context, method, device string, out any) bool {
	args := []string{"call", "iwinfo", method}
	if device != "" {
		args = append(args, fmt.Sprintf(`{"device":%q}`, device))
	}
	raw, err := sysx.Command(ctx, "ubus", args...).Output()
	if err != nil || len(raw) == 0 {
		return false
	}
	return json.Unmarshal(raw, out) == nil
}

func localRadioChipDriver(iface string, info iwinfoInfo) (chip, driver string) {
	if link, err := os.Readlink(filepath.Join("/sys/class/net", iface, "device", "driver")); err == nil {
		driver = filepath.Base(link)
	}
	// Known PCI IDs; unknown hardware keeps the iwinfo name, never a guess.
	if len(info.Hardware.ID) >= 2 {
		key := fmt.Sprintf("%04X:%04X", info.Hardware.ID[0], info.Hardware.ID[1])
		switch key {
		case "14C3:7961":
			chip = "MediaTek MT7921"
		case "14C3:0616":
			chip = "MediaTek MT7615"
		case "14C3:7915":
			chip = "MediaTek MT7915"
		case "14C3:7922":
			chip = "MediaTek MT7922"
		case "8086:2723":
			chip = "Intel AX200"
		case "8086:2725":
			chip = "Intel AX210"
		default:
			chip = info.Hardware.Name
		}
	}
	return chip, driver
}

func localRadioRates(iface string) (rxMbps, txMbps float64) {
	read := func(name string) uint64 {
		raw, err := os.ReadFile(filepath.Join("/sys/class/net", iface, "statistics", name))
		if err != nil {
			return 0
		}
		v, _ := strconv.ParseUint(strings.TrimSpace(string(raw)), 10, 64)
		return v
	}
	rx, tx := read("rx_bytes"), read("tx_bytes")
	now := time.Now()
	localRadioRateState.Lock()
	defer localRadioRateState.Unlock()
	if prev, ok := localRadioRateState.prev[iface]; ok {
		if dt := now.Sub(prev.at).Seconds(); dt > 0 && rx >= prev.rx && tx >= prev.tx {
			rxMbps = round4(float64(rx-prev.rx) * 8 / dt / 1e6)
			txMbps = round4(float64(tx-prev.tx) * 8 / dt / 1e6)
		}
	}
	localRadioRateState.prev[iface] = struct {
		rx, tx uint64
		at     time.Time
	}{rx, tx, now}
	return rxMbps, txMbps
}

func widthFromHtMode(htmode string) int {
	for _, w := range []int{160, 80, 40, 20} {
		if strings.HasSuffix(htmode, strconv.Itoa(w)) {
			return w
		}
	}
	return 0
}

func fetchLocalRadios(parent context.Context) []RadioTelemetry {
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	var devs iwinfoDevices
	if !ubusIwinfo(ctx, "devices", "", &devs) {
		return nil
	}
	var radios []RadioTelemetry
	for _, iface := range devs.Devices {
		var info iwinfoInfo
		if !ubusIwinfo(ctx, "info", iface, &info) {
			continue
		}
		var assoc iwinfoAssoc
		clients := 0
		if ubusIwinfo(ctx, "assoclist", iface, &assoc) {
			clients = len(assoc.Results)
		}
		band := "2.4 GHz"
		if info.Frequency >= 4900 || info.Channel > 14 {
			band = "5 GHz"
		}
		enc := "开放"
		if info.Encryption.Enabled && len(info.Encryption.WPA) > 0 {
			enc = fmt.Sprintf("WPA%d", info.Encryption.WPA[0])
		}
		chip, driver := localRadioChipDriver(iface, info)
		rx, tx := localRadioRates(iface)
		noise := 0
		if info.Noise < 0 {
			noise = info.Noise
		}
		radios = append(radios, RadioTelemetry{
			Iface:         iface,
			SSID:          info.SSID,
			Band:          band,
			Channel:       info.Channel,
			FreqGHz:       fmt.Sprintf("%.3f GHz", float64(info.Frequency)/1000),
			WidthMHz:      widthFromHtMode(info.HtMode),
			TxPowerDbm:    info.TxPower,
			NoiseFloorDbm: noise,
			ClientsCount:  clients,
			Chip:          chip,
			Driver:        driver,
			Mode:          info.Mode,
			Encryption:    enc,
			Source:        "local",
			RxMbps:        rx,
			TxMbps:        tx,
		})
	}
	return radios
}
