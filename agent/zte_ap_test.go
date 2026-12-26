package main

import (
	"bufio"
	"context"
	"net"
	"strings"
	"testing"
	"time"
)

const stainfoSample = `wlandiagcli show stainfo 0
        Mac                Rssi AssocRate LinkTime MCS Mode      BandWidth TXRate  RXRate  TxKbps  RxKbps
wlan0   c4:4f:33:8b:b1:de  -64  72000     2382423  0   11n       20MHz     72000   72000   0       0
wlan0   b4:60:ed:0d:7f:8f  -50  150000    3337828  0   11n       40MHz     150000  150000  0       1
wlan1: No sta  association!
8 stas hung under NIC 0
wlandiagcli show stainfo 1
wlan5g0 4c:c6:4c:ea:d4:f7  -38  433000    294151   0   11ac      80MHz     433000  433000  0       0
1 stas hung under NIC 1
`

func TestParseZteStainfo(t *testing.T) {
	st := parseZteStainfo(stainfoSample, "中兴 E2633 AP", "HUAWEI-04097H")
	if len(st) != 3 {
		t.Fatalf("want 3 stations, got %d", len(st))
	}
	a := st["C4:4F:33:8B:B1:DE"]
	if a.Band != "2.4g" || a.RSSI != -64 || a.LinkMbps != 72 {
		t.Fatalf("2.4g station wrong: %+v", a)
	}
	b := st["4C:C6:4C:EA:D4:F7"]
	if b.Band != "5g" || b.RSSI != -38 || b.LinkMbps != 433 || b.APLabel == "" {
		t.Fatalf("5g station wrong: %+v", b)
	}
}

const iwprivSample = `cat /proc/kmsg & sleep 1; iwpriv wlan0 show stainfo; sleep 1; kill $(pidof cat); echo stainfo-done
<4>sta_cnt=3
<4>c4:4f:33:8b:35:d3  8    1      0   1   1   3      -55/-39/-109/-109   HTMIX/OFDM  20M/20M  7/7           1/0    1/0       300    72/54     0         , 0, 0%
<4>44:29:1e:c6:57:3b  9    2      0   0   1   3      -82/-77/-109/-109   OFDM/HTMIX  20M/20M  0/1           0/0    0/0       299    6/13      0         , 0, 0%
<4>60:7e:a4:86:a3:49  10   3      0   0   1   3      -93/-83/-109/-109   HTMIX/CCK   40M/20M  0/2           0/0    1/0       298    13/5      0         , 0, 0%
stainfo-done
`

func TestParseZteIwprivStainfo(t *testing.T) {
	st := parseZteIwprivStainfo(iwprivSample, "中兴 Mesh 子 AP 192.168.110.4", "")
	if len(st) != 3 {
		t.Fatalf("want 3 stations, got %d", len(st))
	}
	a := st["C4:4F:33:8B:35:D3"]
	if a.Band != "2.4g" || a.RSSI != -39 || a.LinkMbps != 72 {
		t.Fatalf("station wrong: %+v", a)
	}
	if st["60:7E:A4:86:A3:49"].RSSI != -83 {
		t.Fatalf("weak station wrong: %+v", st["60:7E:A4:86:A3:49"])
	}
}

func TestApplyZteAttribution(t *testing.T) {
	st := &ruijieStatus{Terminals: []ruijieTerminal{
		{MAC: "c4:4f:33:8b:b1:de", IP: "192.168.110.2"},
		{MAC: "aa:bb:cc:dd:ee:ff", IP: "192.168.110.9"},
	}}
	n := applyZteAttribution(st, parseZteStainfo(stainfoSample, "中兴 E2633 AP", ""))
	if n != 1 || st.Terminals[0].APLabel == "" || st.Terminals[0].RSSI != "-64" {
		t.Fatalf("attribution wrong: n=%d %+v", n, st.Terminals[0])
	}
	if st.Terminals[1].APLabel != "" {
		t.Fatalf("unmatched terminal must stay unknown: %+v", st.Terminals[1])
	}
}

// Regression: the login banner contains the "/ #" prompt, and command
// output arrives after a delay. Searching the cumulative buffer made
// each command return instantly with no output (0 stations parsed).
func TestTelnetSessionWaitsForCommandOutput(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		r := bufio.NewReader(conn)
		conn.Write([]byte("E2603\r\n\rLogin: "))
		r.ReadString('\n')
		conn.Write([]byte("Password: "))
		r.ReadString('\n')
		conn.Write([]byte("\r\nBusyBox\r\n\r\n/ # "))
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			conn.Write([]byte(line))
			time.Sleep(300 * time.Millisecond)
			conn.Write([]byte("wlan0   c4:4f:33:8b:b1:de  -64  72000  100  0  11n  20MHz  72000  72000  0  0\r\n/ # "))
		}
	}()
	host, port, _ := net.SplitHostPort(ln.Addr().String())
	out, err := telnetSessionPort(context.Background(), host, port, "u", "p",
		[]string{"wlandiagcli show stainfo 0", "wlandiagcli show stainfo 1"})
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(out, "c4:4f:33:8b:b1:de"); n != 2 {
		t.Fatalf("want both stainfo outputs, got %d in %q", n, out)
	}
	if got := parseZteStainfo(out, "AP", ""); len(got) != 1 {
		t.Fatalf("want 1 station parsed, got %d", len(got))
	}
}

func TestParseZteMeshStations(t *testing.T) {
	out := "ubus call ahsapd.mesh getMeshTopology\n" +
		`{
 "ahsapd.mesh": {
  "meshTopology": [` +
		`{"meshRole":1,"ipAddress":"192.168.110.14","deviceMac":"CC29BD39CC81","staNumber":11},` +
		`{"meshRole":2,"ipAddress":"192.168.110.56","deviceMac":"08AA897C42A2","staNumber":2},` +
		`{"meshRole":2,"ipAddress":"192.168.110.4","deviceMac":"8CDC02EDE7AC","staNumber":1}]}}` + "\n" +
		"brctl showmacs br0\n" +
		"  2     08:aa:89:7c:42:a2         0     no                 1.24\n" +
		"  2     2c:dd:5f:19:f2:92         0     no                 0.04\n" +
		"  2     84:0d:8e:46:71:52         0     no               109.80\n" +
		"  1     8c:dc:02:ed:e7:ac         0     no                 0.93\n" +
		"  1     cc:29:bd:39:cc:81         0     no                 0.10\n" +
		"  1     60:7e:a4:86:a3:49         0     no                 1.74\n" +
		"  5     58:b6:23:93:14:01         0     no                 2.53\n"
	got := parseZteMeshStations(out, "HUAWEI-04097H")
	if len(got) != 3 {
		t.Fatalf("want 3 sub-AP stations, got %d: %v", len(got), got)
	}
	if got["2C:DD:5F:19:F2:92"].APHost != "192.168.110.56" {
		t.Errorf(".56 station misattributed: %+v", got["2C:DD:5F:19:F2:92"])
	}
	if got["60:7E:A4:86:A3:49"].APHost != "192.168.110.4" {
		t.Errorf(".4 station misattributed: %+v", got["60:7E:A4:86:A3:49"])
	}
	if _, ok := got["58:B6:23:93:14:01"]; ok {
		t.Error("local wlan station must not be claimed by a sub-AP")
	}
	if _, ok := got["CC:29:BD:39:CC:81"]; ok {
		t.Error("controller itself must not be claimed by a sub-AP")
	}
}
