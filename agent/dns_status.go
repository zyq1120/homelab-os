package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"homelab-agent/internal/model"
)

// Real DNS chain for the settings page: dnsmasq's upstream (UCI) and, when
// it forwards to the Mihomo core, the core config's nameserver/fallback
// lists. Nothing here is hard-coded copy; unreadable config yields nil so
// the console shows unknown instead of invented upstreams.

type mihomoDNS struct {
	enabled      bool
	listen       string
	enhancedMode string
	nameserver   []string
	fallback     []string
	defaultNS    []string
}

// parseMihomoDNS extracts the top-level dns: block from a Mihomo YAML
// config with a small indentation parser (no YAML dependency).
func parseMihomoDNS(raw string) mihomoDNS {
	var out mihomoDNS
	inDNS := false
	var list *[]string
	for _, line := range strings.Split(raw, "\n") {
		if strings.TrimSpace(line) == "" || strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		indent := len(line) - len(strings.TrimLeft(line, " "))
		trimmed := strings.TrimSpace(line)
		if indent == 0 {
			inDNS = trimmed == "dns:"
			list = nil
			continue
		}
		if !inDNS {
			continue
		}
		if strings.HasPrefix(trimmed, "- ") || trimmed == "-" {
			if list != nil {
				v := strings.Trim(strings.TrimSpace(strings.TrimPrefix(trimmed, "-")), `"'`)
				if v != "" {
					*list = append(*list, v)
				}
			}
			continue
		}
		key, val, ok := strings.Cut(trimmed, ":")
		if !ok {
			list = nil
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.Trim(strings.TrimSpace(val), `"'`)
		list = nil
		switch key {
		case "enable":
			out.enabled = val == "true"
		case "listen":
			out.listen = val
		case "enhanced-mode":
			out.enhancedMode = val
		case "nameserver":
			list = &out.nameserver
			if val != "" {
				out.nameserver = append(out.nameserver, val)
			}
		case "fallback":
			list = &out.fallback
			if val != "" {
				out.fallback = append(out.fallback, val)
			}
		case "default-nameserver":
			list = &out.defaultNS
			if val != "" {
				out.defaultNS = append(out.defaultNS, val)
			}
		}
	}
	return out
}

func mihomoConfigPaths() []string {
	var paths []string
	if p := uciValue("openclash.config.config_path"); p != "" {
		paths = append(paths, p)
	}
	paths = append(paths,
		"/etc/openclash/hk-rule.yaml",
		"/etc/nikki/run/config.yaml",
		"/etc/nikki/config.yaml",
	)
	if glob, err := filepath.Glob("/etc/openclash/*.yaml"); err == nil {
		paths = append(paths, glob...)
	}
	return paths
}

func readMihomoDNS() (mihomoDNS, string, bool) {
	seen := map[string]bool{}
	for _, p := range mihomoConfigPaths() {
		if seen[p] {
			continue
		}
		seen[p] = true
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		dns := parseMihomoDNS(string(raw))
		if dns.enabled || len(dns.nameserver) > 0 {
			return dns, p, true
		}
	}
	return mihomoDNS{}, "", false
}

// dnsmasqUpstreams reads dhcp.@dnsmasq[0].server (space-separated UCI list).
func dnsmasqUpstreams() []string {
	v := uciValue("dhcp.@dnsmasq[0].server")
	if v == "" {
		return nil
	}
	return strings.Fields(v)
}

var dnsCache struct {
	mu sync.Mutex
	at time.Time
	v  *model.DNSTelemetry
}

// readDNSTelemetry is cached for a minute; config files change rarely and
// telemetry publishes every 2s.
func readDNSTelemetry() *model.DNSTelemetry {
	dnsCache.mu.Lock()
	defer dnsCache.mu.Unlock()
	if time.Since(dnsCache.at) < time.Minute {
		return dnsCache.v
	}
	dnsCache.at = time.Now()
	dnsCache.v = collectDNSTelemetry()
	return dnsCache.v
}

func collectDNSTelemetry() *model.DNSTelemetry {
	upstreams := dnsmasqUpstreams()
	core, path, hasCore := readMihomoDNS()
	if len(upstreams) == 0 && !hasCore {
		return nil
	}
	out := &model.DNSTelemetry{Servers: upstreams}
	// dnsmasq forwarding to the core's DNS port means the core config is
	// the real upstream policy.
	forwardsToCore := false
	for _, u := range upstreams {
		if strings.HasPrefix(u, "127.0.0.1#") || strings.HasPrefix(u, "127.0.0.1:") {
			forwardsToCore = true
		}
	}
	switch {
	case hasCore && forwardsToCore:
		mode := core.enhancedMode
		if mode == "" {
			mode = "redir-host"
		}
		out.Mode = "dnsmasq → Mihomo " + mode
		if core.listen != "" {
			out.Mode += " (" + core.listen + ")"
		}
		out.UpstreamCn = strings.Join(core.nameserver, ", ")
		out.UpstreamGlobal = strings.Join(core.fallback, ", ")
		if out.UpstreamGlobal == "" {
			out.UpstreamGlobal = "—"
		}
		out.Source = path
	case len(upstreams) > 0:
		out.Mode = "dnsmasq 直接上游"
		out.UpstreamCn = strings.Join(upstreams, ", ")
		out.UpstreamGlobal = "—"
		out.Source = "uci dhcp.@dnsmasq[0].server"
	default:
		out.Mode = "Mihomo " + core.enhancedMode
		out.UpstreamCn = strings.Join(core.nameserver, ", ")
		out.UpstreamGlobal = strings.Join(core.fallback, ", ")
		out.Source = path
	}
	if out.UpstreamCn == "" {
		out.UpstreamCn = "—"
	}
	return out
}
