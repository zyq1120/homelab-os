package gateway

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/showwin/speedtest-go/speedtest"
	"homelab-agent/internal/sysx"
)

// WANServerOption is one selectable speedtest.net server for the WAN test.
type WANServerOption struct {
	ID         string  `json:"id"`
	City       string  `json:"city"`
	Sponsor    string  `json:"sponsor"`
	Country    string  `json:"country"`
	LatencyMs  float64 `json:"latencyMs"`
	DistanceKm float64 `json:"distanceKm"`
}

// Cities offered first: mainland metros plus Hong Kong / Taiwan.
var wanServerCities = []string{
	"suzhou", "shanghai", "nanjing", "hangzhou", "wuxi", "ningbo",
	"beijing", "tianjin", "guangzhou", "shenzhen", "chengdu", "wuhan",
	"xi'an", "xian", "chongqing", "qingdao", "dalian", "xiamen",
	"hong kong", "taipei", "taoyuan", "kaohsiung", "macau", "macao",
}

// ListWANServers fetches the public server list, keeps reachable servers in
// preferred cities (plus any mainland/HK/TW server), probes latency, and
// returns them fastest-first. Unreachable servers are dropped.
func ListWANServers(ctx context.Context) ([]WANServerOption, error) {
	// Probe domestic nodes concurrently from the start, detached from the
	// request context: fetching + probing speedtest.net servers can take
	// longer than the frontend timeout, and a cancelled request must not
	// kill the domestic probe and cache a list without them.
	cnCh := make(chan []WANServerOption, 1)
	go func() {
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
		defer cancel()
		cnCh <- ListCNWANServers(cctx)
	}()
	// The default list is geo-located by egress IP (often Taiwan for this
	// line), so also search preferred cities explicitly and merge.
	keywords := []string{"", "Shanghai", "Suzhou", "Nanjing", "Hangzhou", "Beijing", "Guangzhou", "Shenzhen", "Hong Kong", "Taipei"}
	type fetched struct {
		servers speedtest.Servers
		err     error
	}
	fetchCh := make(chan fetched, len(keywords))
	for _, kw := range keywords {
		go func(kw string) {
			client := NewWANClient(0, &TrafficMeter{}, kw)
			fetchCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()
			servers, err := client.FetchServerListContext(fetchCtx)
			fetchCh <- fetched{servers, err}
		}(kw)
	}
	var servers speedtest.Servers
	var firstErr error
	for range keywords {
		f := <-fetchCh
		if f.err != nil && firstErr == nil {
			firstErr = f.err
		}
		servers = append(servers, f.servers...)
	}
	if len(servers) == 0 {
		if cn := <-cnCh; len(cn) > 0 {
			return cn, nil
		}
		return nil, firstErr
	}
	seen := map[string]bool{}
	var candidates []*speedtest.Server
	for _, s := range servers {
		if s == nil || s.ID == "" || isCampusSpeedServer(s) {
			continue
		}
		city := strings.ToLower(s.Name)
		country := strings.ToLower(s.Country)
		preferred := false
		for _, c := range wanServerCities {
			if strings.Contains(city, c) {
				preferred = true
				break
			}
		}
		if !preferred && country != "china" && country != "hong kong" && country != "taiwan" {
			continue
		}
		key := s.ID + "|" + strings.ToLower(s.Name+"|"+s.Sponsor)
		if seen[key] {
			continue
		}
		seen[key] = true
		candidates = append(candidates, s)
	}
	// Probe the nearest candidates only; probing hundreds would take minutes.
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].Distance < candidates[j].Distance })
	if len(candidates) > 48 {
		candidates = candidates[:48]
	}
	type probed struct {
		opt WANServerOption
		ok  bool
	}
	results := make([]probed, len(candidates))
	sem := make(chan struct{}, 12)
	var wg sync.WaitGroup
	for i, s := range candidates {
		wg.Add(1)
		go func(i int, s *speedtest.Server) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			pctx, pcancel := context.WithTimeout(ctx, 6*time.Second)
			defer pcancel()
			if err := s.PingTestContext(pctx, nil); err != nil || s.Latency <= 0 {
				return
			}
			results[i] = probed{ok: true, opt: WANServerOption{
				ID:         s.ID,
				City:       strings.TrimSpace(s.Name),
				Sponsor:    strings.TrimSpace(s.Sponsor),
				Country:    strings.TrimSpace(s.Country),
				LatencyMs:  sysx.Round1(float64(s.Latency) / 1e6),
				DistanceKm: sysx.Round1(s.Distance),
			}}
		}(i, s)
	}
	wg.Wait()
	var out []WANServerOption
	for _, r := range results {
		if r.ok {
			out = append(out, r.opt)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LatencyMs < out[j].LatencyMs })
	if len(out) > 24 {
		out = out[:24]
	}
	// Domestic carrier nodes first: they measure the mainland line directly.
	cn := <-cnCh
	return append(cn, out...), nil
}
