package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Read-only DDNS (ddns-go) status. Credentials are never returned, only
// whether they are configured.
type ddnsStatus struct {
	Running       bool     `json:"running"`
	ConfigExists  bool     `json:"configExists"`
	Port          string   `json:"port,omitempty"`
	Provider      string   `json:"provider,omitempty"`
	IPv4Enabled   bool     `json:"ipv4Enabled"`
	IPv6Enabled   bool     `json:"ipv6Enabled"`
	Domains       []string `json:"domains"`
	CredentialsOK bool     `json:"credentialsConfigured"`
	NotAllowWAN   bool     `json:"notAllowWanAccess"`
	Configured    bool     `json:"configured"`
}

func parseDdnsGoConfig(text string) ddnsStatus {
	st := ddnsStatus{Domains: []string{}}
	section := ""
	inDomains := false
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := len(line) - len(strings.TrimLeft(line, " "))
		if indent == 0 && strings.HasSuffix(trimmed, ":") {
			section = strings.TrimSuffix(trimmed, ":")
			inDomains = false
			continue
		}
		if strings.HasPrefix(trimmed, "- ") {
			if inDomains {
				d := strings.Trim(strings.TrimSpace(strings.TrimPrefix(trimmed, "- ")), `"'`)
				if d != "" {
					st.Domains = append(st.Domains, d)
				}
			}
			continue
		}
		key, val, ok := strings.Cut(trimmed, ":")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.Trim(strings.TrimSpace(val), `"'`)
		inDomains = key == "domains"
		switch {
		case section == "ipv4" && key == "enable":
			st.IPv4Enabled = val == "true"
		case section == "ipv6" && key == "enable":
			st.IPv6Enabled = val == "true"
		case section == "dns" && key == "name":
			st.Provider = val
		case section == "dns" && (key == "id" || key == "secret"):
			if val != "" {
				st.CredentialsOK = true
			}
		case key == "notallowwanaccess":
			st.NotAllowWAN = val == "true"
		}
	}
	st.Configured = len(st.Domains) > 0 && st.CredentialsOK && (st.IPv4Enabled || st.IPv6Enabled)
	return st
}

func ddnsGoRunning() (bool, string) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return false, ""
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		b, err := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline"))
		if err != nil {
			continue
		}
		args := strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
		if len(args) == 0 || filepath.Base(args[0]) != "ddns-go" {
			continue
		}
		port := ""
		for i, a := range args {
			if a == "-l" && i+1 < len(args) {
				port = strings.TrimPrefix(args[i+1], ":")
			}
		}
		return true, port
	}
	return false, ""
}

func (h *observeHandler) handleDdnsStatus(w http.ResponseWriter, r *http.Request) {
	running, port := ddnsGoRunning()
	st := ddnsStatus{Running: running, Port: port, Domains: []string{}}
	if b, err := os.ReadFile("/etc/ddns-go/ddnsgo-config.yaml"); err == nil {
		st = parseDdnsGoConfig(string(b))
		st.Running, st.Port, st.ConfigExists = running, port, true
	}
	writeJSON(w, st)
}
