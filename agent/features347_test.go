package main

import (
	"testing"
	"time"
)

func TestExpiryLevels(t *testing.T) {
	cases := map[int]string{-1: "expired", 0: "critical7", 7: "critical7", 8: "warn30",
		30: "warn30", 31: "notice90", 90: "notice90", 91: "ok", 200: "ok"}
	for d, want := range cases {
		if got := expiryLevel(d); got != want {
			t.Fatalf("days %d: got %s want %s", d, got, want)
		}
	}
}

func TestDeviceAlertsSimulated(t *testing.T) {
	a := &Agent{}
	a.life.cfg.DataDir = t.TempDir()
	day := time.Date(2026, 1, 1, 12, 0, 0, 0, time.Local)
	base := &ruijieStatus{OK: true, Terminals: []ruijieTerminal{
		{Name: "cam1", Label: "摄像头", Kind: "camera", IP: "192.168.110.3", MAC: "aa:bb:cc:00:00:01", UpBps: 100_000}}}
	if n := a.checkDeviceAlerts(base, day); n != 0 {
		t.Fatalf("baseline fired %d, want 0", n)
	}
	surge := &ruijieStatus{OK: true,
		Terminals: []ruijieTerminal{
			{Name: "cam1", Label: "摄像头", Kind: "camera", IP: "192.168.110.3", MAC: "aa:bb:cc:00:00:01", UpBps: 20_000_000},
			{Name: "new1", Label: "未知设备", Kind: "unknown", IP: "192.168.110.99", MAC: "aa:bb:cc:00:00:02"}},
		WANs: []ruijieWAN{{ID: "w", UpBps: 60_000_000, DownBps: 60_000_000}}}
	night := time.Date(2026, 1, 1, 3, 0, 0, 0, time.Local)
	if n := a.checkDeviceAlerts(surge, night); n != 3 {
		t.Fatalf("fired %d, want 3 (surge+new+night)", n)
	}
	if n := a.checkDeviceAlerts(surge, night); n != 0 {
		t.Fatalf("cooldown refired %d, want 0", n)
	}
	st := a.loadAlertState()
	if len(st.Alerts) != 3 {
		t.Fatalf("alerts %d want 3", len(st.Alerts))
	}
}
