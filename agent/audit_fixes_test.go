package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseMihomoDNSRealConfig(t *testing.T) {
	raw := `
mode: rule
dns:
  enable: true
  listen: 0.0.0.0:7874
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  default-nameserver:
    - 114.114.114.114
    - 119.29.29.29
  nameserver:
    - 114.114.114.114
    - 119.29.29.29
  fallback:
    - https://dns.google/dns-query
    - https://cloudflare-dns.com/dns-query
proxies:
  - name: x
`
	dns := parseMihomoDNS(raw)
	if !dns.enabled || dns.enhancedMode != "fake-ip" || dns.listen != "0.0.0.0:7874" {
		t.Fatalf("dns block misparsed: %+v", dns)
	}
	if len(dns.nameserver) != 2 || dns.nameserver[0] != "114.114.114.114" {
		t.Fatalf("nameserver wrong: %v", dns.nameserver)
	}
	if len(dns.fallback) != 2 || dns.fallback[1] != "https://cloudflare-dns.com/dns-query" {
		t.Fatalf("fallback wrong: %v", dns.fallback)
	}
}

func TestReadSensorsRK3568Layout(t *testing.T) {
	root := t.TempDir()
	devices := map[string]string{
		"hwmon0": "cpu_thermal", "hwmon1": "gpu_thermal",
		"hwmon2": "r8169_1_1100:00", "hwmon3": "r8169_2_2100:00",
		"hwmon4": "mt7921_phy0",
	}
	temps := map[string]string{
		"hwmon0": "26666", "hwmon1": "25555", "hwmon2": "38000",
		"hwmon3": "39000", "hwmon4": "34000",
	}
	for dir, name := range devices {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, dir, "name"), []byte(name+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, dir, "temp1_input"), []byte(temps[dir]+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	sensors := readSensors(root, nil)
	byID := map[string]SensorTelemetry{}
	for _, s := range sensors {
		byID[s.ID] = s
	}
	for id, want := range map[string]float64{"cpu": 26.7, "gpu": 25.6, "nic0": 38, "nic1": 39, "wifi": 34} {
		s, ok := byID[id]
		if !ok || !s.Available || s.TempC == nil || *s.TempC != want {
			t.Fatalf("sensor %s wrong: %+v", id, s)
		}
	}
	if sd, ok := byID["sd"]; !ok || sd.Available || sd.TempC != nil {
		t.Fatalf("SD must be honestly unavailable: %+v", sd)
	}
}
