package main

import "testing"

func TestClassifyDevice(t *testing.T) {
	cases := []struct{ name, mac string; up, down int64; kind, conf string }{
		{"chuangmi.camera.038a02", "94:f8:27:00:00:01", 0, 0, "camera", "确定"},
		{"cuco-plug-01", "", 0, 0, "smart-plug", "确定"},
		{"tuya-smart-01", "", 0, 0, "iot", "确定"},
		{"sonoff-basic", "", 0, 0, "smart-plug", "确定"},
		{"192.168.110.9", "dc:4f:22:00:00:01", 1000, 1000, "iot", "推测"},
		{"192.168.110.99", "00:11:22:33:44:55", 200000, 10000, "camera", "推测"},
		{"192.168.110.98", "00:11:22:33:44:56", 500, 500, "iot", "推测"},
		{"", "8c:dc:02:00:00:01", 0, 0, "router-ap", "确定"},
	}
	for _, c := range cases {
		got := classifyDevice(c.name, c.mac, c.up, c.down)
		if got.Kind != c.kind || got.Confidence != c.conf {
			t.Errorf("%s: got %s/%s want %s/%s (%s)", c.name, got.Kind, got.Confidence, c.kind, c.conf, got.Label)
		}
		if got.Evidence == "" {
			t.Errorf("%s: empty evidence", c.name)
		}
	}
}
