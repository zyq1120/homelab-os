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
