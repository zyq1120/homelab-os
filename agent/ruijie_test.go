package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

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
		{"192.168.110.24", "b8:50:d8:00:00:01", "小米智能设备 · 小米", "iot"},
		{"iStoreOSp", "c8:4d:44:00:00:01", "主路由 R5C（eth2 上联）", "router-ap"},
	}
	for _, c := range cases {
		cls := classifyDevice(c.name, c.mac, 0, 0)
		label, kind := cls.Label, cls.Kind
		if label != c.label || kind != c.kind {
			t.Errorf("%s: got %q/%q want %q/%q", c.name, label, kind, c.label, c.kind)
		}
	}
}

// eWeb reports flow rates already in bits/sec; the agent must pass them
// through unscaled (a former *8 inflated every terminal and WAN rate).
func TestRuijieRatesPassThroughBps(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[` +
			`{"list":[{"mac":"02:00:00:00:01:01","userIp":"198.51.100.19","name":"MiAiSoundbox-LX06","flowUp":"6830","flowDown":"42613","connectType":"wire"}]},` +
			`{"data":{"wan":{"up":"4677","down":"3066"},"wan1":{"up":"2216","down":"1509"}}},` +
			`{"count":"5","List":[{"name":"WAN","panel_name":"WAN","ipaddr":"100.73.1.2","status":"on","speed":"1000","duplex":"full"},` +
			`{"name":"WAN1","panel_name":"LAN3/WAN1","ipaddr":"192.0.2.150","status":"on","speed":"1000","duplex":"full"},` +
			`{"name":"LAN","panel_name":"LAN0","ipaddr":"192.0.2.1","status":"off","speed":"0","duplex":"NULL"}]},` +
			`{"list":[]},` +
			`{"enable":"1","policy":"sip","backup_discon":"0","mode":"master","intf":"wan","master_list":[{"ifname":"wan","m":"1","w":"1"},{"ifname":"wan1","m":"0","w":"1"}]},` +
			`{"enable":"1","policy":"sdip","mode":"master","master_list":[{"ifname":"wan","m":"1","w":"1"},{"ifname":"wan1","m":"0","w":"1"}]}]}`))
	}))
	defer srv.Close()
	c := &ruijieClient{base: srv.URL, sid: "test", http: srv.Client()}
	st, err := c.fetchLocked(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Terminals) != 1 || st.Terminals[0].UpBps != 6830 || st.Terminals[0].DownBps != 42613 {
		t.Fatalf("terminal rates scaled: %+v", st.Terminals)
	}
	if len(st.WANs) != 2 || st.WANs[0].UpBps != 4677 || st.WANs[0].DownBps != 3066 ||
		st.WANs[1].UpBps != 2216 || st.WANs[1].DownBps != 1509 {
		t.Fatalf("wan rates scaled: %+v", st.WANs)
	}
	// Dialed PPPoE address and link state come from port_status.
	if st.WANs[0].IP != "100.73.1.2" || st.WANs[0].Status != "on" || st.WANs[0].SpeedMbps != 1000 ||
		st.WANs[1].IP != "192.0.2.150" || len(st.Ports) != 3 || st.Ports[2].Status != "off" {
		t.Fatalf("port_status not merged: wans=%+v ports=%+v", st.WANs, st.Ports)
	}
	// Dual-WAN mode is measured from devSta mllb/mllb6, never assumed:
	// master/backup with wan primary and currently carrying traffic.
	if st.DualWAN == nil || st.DualWAN.IPv4 == nil || st.DualWAN.IPv6 == nil ||
		st.DualWAN.IPv4.Mode != "master" || !st.DualWAN.IPv4.Enable ||
		st.DualWAN.IPv4.ActiveIntf != "wan" || st.DualWAN.IPv4.Policy != "sip" ||
		len(st.DualWAN.IPv4.Interfaces) != 2 ||
		!st.DualWAN.IPv4.Interfaces[0].Master || st.DualWAN.IPv4.Interfaces[1].Master ||
		st.DualWAN.IPv6.Mode != "master" {
		t.Fatalf("dualWan not measured: %+v", st.DualWAN)
	}
	weight := parseRuijieMllb([]byte(`{"enable":"1","mode":"weight","policy":"sip","master_list":[{"ifname":"wan","m":"0","w":"2"},{"ifname":"wan1","m":"0","w":"1"}]}`))
	if weight == nil || weight.Mode != "weight" || weight.Interfaces[0].Weight != 2 || weight.Interfaces[1].Weight != 1 {
		t.Fatalf("weight mode parse: %+v", weight)
	}
	if parseRuijieMllb([]byte(`{}`)) != nil {
		t.Fatal("empty mllb must stay unknown, not a guessed mode")
	}
}

func TestRouteViaR5C(t *testing.T) {
	if got := routeViaR5CName("92:73:97:a9:59:f3"); got != "HL_R5C_A959F3" {
		t.Fatalf("name = %s", got)
	}
	st := &ruijieStatus{Terminals: []ruijieTerminal{{IP: "192.0.2.5"}, {IP: "192.0.2.6"}}}
	applyRouteViaR5C(st, []ruijiePolicy{
		{Name: "HL_R5C_A959F3", Enable: "on", SIPRange: "192.0.2.5", Intf: "wan1"},
		{Name: "MACC_RM_3", Enable: "off", SIPRange: "192.0.2.6", Intf: "wan1"},
	})
	if !st.Terminals[0].RouteViaR5C || st.Terminals[1].RouteViaR5C {
		t.Fatalf("terminals = %+v", st.Terminals)
	}
}

func TestPlanRouteGroup(t *testing.T) {
	devices := []routeGroupDevice{
		{MAC: "aa:bb:cc:00:00:01", IP: "192.0.2.1"},
		{MAC: "aa:bb:cc:00:00:02", IP: "192.0.2.2"},
		{MAC: "aa:bb:cc:00:00:03", IP: "192.0.2.3"},
	}
	enabled := map[string]bool{routeViaR5CName(devices[0].MAC): true}
	todo, skipped := planRouteGroup(devices, enabled, true)
	if len(todo) != 2 || len(skipped) != 1 || skipped[0].MAC != devices[0].MAC {
		t.Fatalf("enable plan todo=%v skipped=%v", todo, skipped)
	}
	todo, skipped = planRouteGroup(devices, enabled, false)
	if len(todo) != 1 || len(skipped) != 2 || todo[0].MAC != devices[0].MAC {
		t.Fatalf("disable plan todo=%v skipped=%v", todo, skipped)
	}
}
