package main

import "testing"

func TestParseMonitorCapture(t *testing.T) {
	obs := map[string]*monObs{}
	parseMonitorCapture("17:00:00.1 2437 MHz 11g -70dBm signal -72dBm noise SA:aa:bb:cc:dd:ee:ff DA:11:22:33:44:55:66\n17:00:01.1 signal -65dBm SA:aa:bb:cc:dd:ee:ff\nnoise line", 6, obs)
	o := obs["aa:bb:cc:dd:ee:ff"]
	if o == nil || o.RSSI != -65 || o.Frames != 2 {
		t.Fatalf("bad obs %+v", o)
	}
}
