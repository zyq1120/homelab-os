package main

import "testing"

func TestClassifyRuijieTerminal(t *testing.T) {
	cases := []struct{ name, mac, label, kind string }{
		{"chuangmi.camera.038a02", "60:7e:a4:00:00:01", "摄像头 · chuangmi.camera.038a02", "camera"},
		{"JA_IPC", "44:29:1e:00:00:01", "摄像头 · JA_IPC", "camera"},
		{"ESP_8BB1DE", "c4:4f:33:00:00:01", "ESP 智能设备 · ESP_8BB1DE", "iot"},
		{"MiAiSoundbox-LX06", "4c:c6:4c:00:00:01", "小米小爱音箱 · MiAiSoundbox-LX06", "speaker"},
		{"cuco-plug-cp2_miap1401", "58:b6:23:00:00:01", "小米智能插座 · cuco-plug-cp2_miap1401", "smart-plug"},
		{"mibx2-washer-v2_mibt7F8F", "b4:60:ed:00:00:01", "米家洗衣机 · mibx2-washer-v2_mibt7F8F", "washer"},
		{"realme-GT-Neo5", "a6:27:bd:00:00:01", "realme 手机 · realme-GT-Neo5", "phone"},
		{"*", "8c:dc:02:00:00:01", "中兴路由器 AP · 发射 WiFi", "router-ap"},
		{"192.168.110.14", "cc:29:bd:00:00:01", "中兴路由器 AP · 发射 WiFi", "router-ap"},
		{"192.168.110.24", "b8:50:d8:00:00:01", "未知设备（小米）", "iot"},
		{"iStoreOSp", "c8:4d:44:00:00:01", "主路由 R5C（eth2 上联）", "router-ap"},
	}
	for _, c := range cases {
		label, kind, _ := classifyRuijieTerminal(c.name, c.mac)
		if label != c.label || kind != c.kind {
			t.Errorf("%s: got %q/%q want %q/%q", c.name, label, kind, c.label, c.kind)
		}
	}
}
