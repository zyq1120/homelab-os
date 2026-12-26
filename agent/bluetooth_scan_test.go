package main

import "testing"

func TestParseBluetoothScan(t *testing.T) {
	out := "Discovery started\n[NEW] Device AA:BB:CC:DD:EE:01 Mi Band\n[CHG] Device AA:BB:CC:DD:EE:01 RSSI: -62\n[NEW] Device AA:BB:CC:DD:EE:02\n[CHG] Device AA:BB:CC:DD:EE:02 RSSI: -80\nDevice AA:BB:CC:DD:EE:01 Mi Band\nController 2C:3B:70:6C:43:86 (public)\n"
	ctrl, devs := parseBluetoothScan(out)
	if ctrl != "2C:3B:70:6C:43:86" || len(devs) != 2 {
		t.Fatalf("ctrl=%s devs=%+v", ctrl, devs)
	}
	if devs[0].Name != "Mi Band" || devs[0].RSSI == nil || *devs[0].RSSI != -62 {
		t.Fatalf("first=%+v", devs[0])
	}
}
