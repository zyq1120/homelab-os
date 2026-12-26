package main

import "testing"

func TestValidRuijieTerminal(t *testing.T) {
	cases := []struct {
		mac, ip string
		ok      bool
	}{
		{"94:f8:27:3d:f0:60", "192.168.110.3", true},
		{"00:00:00:00:00:00", "100.254.179.193", false}, // phantom CGNAT record
		{"00:00:00:00:00:00", "192.168.110.9", false},
		{"94:f8:27:3d:f0:60", "100.254.179.193", false},
		{"94:f8:27:3d:f0:60", "172.30.220.5", false}, // not RFC1918 172.16/12? 172.30 is private actually
		{"invalid", "192.168.110.3", false},
		{"94:f8:27:3d:f0:60", "", false},
		{"01:00:5e:00:00:01", "192.168.110.3", false}, // multicast
	}
	for _, c := range cases {
		want := c.ok
		if c.ip == "172.30.220.5" {
			want = true // 172.16.0.0/12 covers 172.30
		}
		if got := validRuijieTerminal(c.mac, c.ip); got != want {
			t.Errorf("validRuijieTerminal(%q,%q)=%v want %v", c.mac, c.ip, got, want)
		}
	}
}

func TestAutoIoTVerdict(t *testing.T) {
	cases := []struct {
		term ruijieTerminal
		want int
	}{
		{ruijieTerminal{Kind: "camera", Confidence: "确定"}, 1},
		{ruijieTerminal{Kind: "iot", Confidence: "确定"}, 1}, // ESP hostname
		{ruijieTerminal{Kind: "iot", Confidence: "推测", Vendor: "乐鑫 Espressif"}, 1},
		{ruijieTerminal{Kind: "iot", Confidence: "推测", Vendor: "小米"}, 0}, // weak: could be phone
		{ruijieTerminal{Kind: "iot", Confidence: "推测"}, 0},               // unknown fallthrough
		{ruijieTerminal{Kind: "camera", Confidence: "推测"}, 0},            // traffic shape only
		{ruijieTerminal{Kind: "phone", Confidence: "推测"}, -1},
		{ruijieTerminal{Kind: "router-ap", Confidence: "确定"}, -1},
		{ruijieTerminal{Kind: "washer", Confidence: "确定"}, 1},
	}
	for _, c := range cases {
		if got := autoIoTVerdict(c.term); got != c.want {
			t.Errorf("autoIoTVerdict(%+v)=%d want %d", c.term, got, c.want)
		}
	}
}

func TestHistoryPurgesPhantom(t *testing.T) {
	st := &deviceHistoryState{Devices: map[string]*deviceHistoryEntry{
		"00:00:00:00:00:00": {MAC: "00:00:00:00:00:00", IP: "100.254.179.193", Online: true},
	}, Events: []deviceHistoryEvent{
		{Kind: "online", MAC: "00:00:00:00:00:00", IP: "100.254.179.193"},
	}}
	applyHistorySnapshot(st, []ruijieTerminal{
		{Name: "ESP_1", Label: "ESP", MAC: "c4:4f:33:00:00:01", IP: "192.168.110.9"},
		{Name: "ghost", MAC: "00:00:00:00:00:00", IP: "100.254.179.193"},
	}, 1000)
	if len(st.Devices) != 1 || len(st.Events) != 1 {
		t.Fatalf("phantom not purged: devices=%v events=%v", st.Devices, st.Events)
	}
}
