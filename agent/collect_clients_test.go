package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLeaselessClientsStayWhileAssociated(t *testing.T) {
	installTestSite(t)
	const (
		quiet, gone, wired, moved, renewed = "02:00:00:00:00:71", "02:00:00:00:00:72", "02:00:00:00:00:73", "02:00:00:00:00:74", "02:00:00:00:00:75"
	)
	neigh := "192.0.2.71 lladdr " + quiet + " STALE\n" +
		"192.0.2.72 lladdr " + gone + " STALE\n" +
		"192.0.2.73 lladdr " + wired + " STALE\n" +
		"192.0.2.74 lladdr " + moved + " STALE\n" +
		"192.0.2.75 lladdr " + moved + " REACHABLE\n" +
		"192.0.2.76 lladdr " + renewed + " STALE\n" +
		"192.0.2.77 lladdr " + renewed + " STALE\n"
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "ip"), []byte("#!/bin/sh\ncat <<'EOF'\n"+neigh+"EOF\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	aps := map[string]apClientInfo{
		quiet:   {Online: true, UplinkNode: "ap-main"},
		gone:    {Online: false, UplinkNode: "ap-main"},
		moved:   {Online: true, UplinkNode: "ap-main"},
		renewed: {Online: true, UplinkNode: "ap-main"},
	}
	byMAC := map[string]*ClientTelemetry{}
	mergeIPv4Neighbors(byMAC, nil, aps, map[string]int{"192.0.2.72": 1, "192.0.2.73": 2, "192.0.2.76": 1, "192.0.2.77": 30}, activeSite())
	if c := byMAC[quiet]; c == nil || !c.Online {
		t.Errorf("a quiet device still on Wi-Fi dropped out: %+v", c)
	}
	if c := byMAC[gone]; c != nil {
		t.Errorf("a device that left Wi-Fi is listed: %+v", c)
	}
	if c := byMAC[wired]; c == nil || c.Conns != 2 {
		t.Errorf("a wired device with connections dropped out: %+v", c)
	}
	if c := byMAC[renewed]; c == nil || c.IP != "192.0.2.77" {
		t.Errorf("the address in use must win over leftovers: %+v", c)
	}
	if c := byMAC[moved]; c == nil || c.IP != "192.0.2.75" {
		t.Errorf("the reachable address must win over the old one: %+v", c)
	}
}

func TestApplyRuijieTerminalsCountsDownstreamDevices(t *testing.T) {
	byMAC := map[string]*ClientTelemetry{
		"02:00:00:00:06:01": {MAC: "02:00:00:00:06:01", IP: "192.0.2.150", Hostname: "锐捷下级路由", Online: true},
	}
	st := &ruijieStatus{OK: true, Terminals: []ruijieTerminal{
		{Name: "iStoreOSp", Label: "主路由 R5C（eth2 上联）", MAC: "02:00:00:00:06:02", IP: "198.51.100.192"},
		{Name: "chuangmi.camera.038a02", Label: "摄像头 · chuangmi.camera.038a02", Kind: "camera", MAC: "02:00:00:00:06:03", IP: "198.51.100.8", UpBps: 1732, DownBps: 460},
		{Name: "*", Label: "中兴路由器 AP · 发射 WiFi", Kind: "router-ap", MAC: "02:00:00:00:06:04", IP: "198.51.100.4"},
		{Name: "dup", Label: "dup", MAC: "02:00:00:00:06:01", IP: "198.51.100.1"},
	}}
	applyRuijieTerminals(byMAC, st, "ruijie", 1_700_000_000)
	if len(byMAC) != 3 {
		t.Fatalf("expected ruijie + 2 downstream (self/dup skipped), got %d: %v", len(byMAC), byMAC)
	}
	cam := byMAC["02:00:00:00:06:03"]
	if cam == nil || !cam.Online || cam.UplinkNode != "ruijie" || cam.SSID != "锐捷下级网络" {
		t.Fatalf("camera merged wrong: %+v", cam)
	}
	if cam.RxMbps != 0.0005 || cam.TxMbps != 0.0017 {
		t.Fatalf("camera rates wrong (bps->Mbps): rx=%v tx=%v", cam.RxMbps, cam.TxMbps)
	}
}
