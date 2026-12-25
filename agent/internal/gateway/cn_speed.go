package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"homelab-agent/internal/model"
	"homelab-agent/internal/sysx"
)

// Domestic (mainland) speed nodes. speedtest.net no longer lists mainland
// servers, and university LibreSpeed backends reject off-campus clients
// (USTC test.ustc.edu.cn returns "not ustc", NJU sits behind Anubis), so
// these are the public carrier nodes published by speedtest.cn, speaking
// the Ookla HTTP protocol: GET /hello, GET /download?size=N, POST /upload.
// Reachability is probed live; unreachable nodes are dropped from the list.
type cnNode struct {
	ID      string
	City    string
	Sponsor string
	Base    string
}

var cnNodes = []cnNode{
	// Anhui Mobile (nearest to Suzhou, Anhui): no public Suzhou Mobile
	// node exists in speedtest.cn/Ookla listings; these Anhui Mobile
	// hosts are probe-gated like the rest and appear only when reachable.
	{"cn:ah-mobile1", "淮南", "安徽移动 · 测速网", "http://speedtest1.ah.chinamobile.com:8080"},
	{"cn:ah-mobile2", "安徽", "安徽移动 · 测速网", "http://speedtest2.ah.chinamobile.com:8080"},
	{"cn:sz-telecom", "苏州", "江苏电信 · 测速网", "http://4gsuzhou1.speedtest.jsinfo.net:8080"},
	{"cn:nj-mobile", "南京", "江苏移动 · 测速网", "https://speedtest.jsqiuying.com:8080"},
	{"cn:nj-telecom", "南京", "江苏电信 · 测速网", "http://5gnanjing.speedtest.jsinfo.net:8080"},
	{"cn:sh-telecom", "上海", "上海电信 · 测速网", "http://speedtest1.online.sh.cn:8080"},
	{"cn:sh-unicom", "上海", "上海联通 · 测速网", "http://5g.shunicomtest.com:8080"},
	{"cn:hz-mobile", "杭州", "浙江移动 · 测速网", "http://speedtest.139play.com:8080"},
	{"cn:hz-telecom", "杭州", "浙江电信 · 测速网", "http://cesu-hz.zjtelecom.com.cn:8080"},
	{"cn:bj-unicom", "北京", "北京联通 · 测速网", "http://beijing.unicomtest.com:8080"},
}

func cnNodeByID(id string) (cnNode, bool) {
	for _, n := range cnNodes {
		if n.ID == id {
			return n, true
		}
	}
	return cnNode{}, false
}

func cnHTTPClient(meter *TrafficMeter) *http.Client {
	tr := &http.Transport{
		DialContext:         meter.wrap(realDNSDialContext((&net.Dialer{Timeout: 5 * time.Second}).DialContext)),
		MaxIdleConnsPerHost: 16,
		DisableCompression:  true,
	}
	return &http.Client{Transport: tr}
}

func cnPing(ctx context.Context, client *http.Client, base string) (time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/hello", nil)
	if err != nil {
		return 0, err
	}
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(string(body), "hello") {
		return 0, errors.New("unexpected hello response")
	}
	return time.Since(start), nil
}

// ListCNWANServers probes the curated domestic nodes and returns the
// reachable ones fastest-first. One successful hello out of several tries
// is enough: a single dropped probe must not hide a working node.
func ListCNWANServers(ctx context.Context) []WANServerOption {
	client := cnHTTPClient(&TrafficMeter{})
	results := make([]*WANServerOption, len(cnNodes))
	var wg sync.WaitGroup
	for i, node := range cnNodes {
		wg.Add(1)
		go func(i int, node cnNode) {
			defer wg.Done()
			pctx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()
			// First hello pays DNS+TCP setup; report the warm minimum.
			var lat time.Duration
			for try := 0; try < 4; try++ {
				l, err := cnPing(pctx, client, node.Base)
				if err != nil {
					if pctx.Err() != nil {
						break
					}
					continue
				}
				if lat == 0 || l < lat {
					lat = l
				}
				if try >= 1 {
					break // two samples are plenty for a picker label
				}
			}
			if lat == 0 {
				return
			}
			results[i] = &WANServerOption{
				ID: node.ID, City: node.City, Sponsor: node.Sponsor,
				Country: "China", LatencyMs: sysx.Round1(float64(lat) / 1e6),
			}
		}(i, node)
	}
	wg.Wait()
	var out []WANServerOption
	for _, r := range results {
		if r != nil {
			out = append(out, *r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LatencyMs < out[j].LatencyMs })
	return out
}

// TestCNWANServer measures download/upload against one domestic node with
// parallel HTTP streams, emitting the same events as the speedtest.net path.
func TestCNWANServer(output *json.Encoder, node cnNode, meter *TrafficMeter) error {
	client := cnHTTPClient(meter)
	ctx, cancel := context.WithTimeout(context.Background(), 55*time.Second)
	defer cancel()
	var latencies []float64
	for i := 0; i < 4; i++ {
		lat, err := cnPing(ctx, client, node.Base)
		if err != nil {
			return err
		}
		if i > 0 { // discard connection setup
			latencies = append(latencies, float64(lat)/1e6)
		}
	}
	sort.Float64s(latencies)
	latency := latencies[0]
	jitter := 0.0
	for i := 1; i < len(latencies); i++ {
		jitter += math.Abs(latencies[i] - latencies[i-1])
	}
	if len(latencies) > 1 {
		jitter /= float64(len(latencies) - 1)
	}
	label := node.City + " / " + node.Sponsor
	_ = output.Encode(WANEvent{
		Phase:       "ping",
		Message:     "已连接 " + label + "，准备开始下载测速...",
		SpeedSample: model.SpeedSample{Ms: int64(latency)},
	})

	down, err := cnTransfer(ctx, client, output, "down", 8*time.Second, 6, func(ctx context.Context, counter *atomic.Int64) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, node.Base+"/download?size=100000000", nil)
		if err != nil {
			return err
		}
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return errors.New("download rejected")
		}
		buf := make([]byte, 64*1024)
		for {
			n, rerr := resp.Body.Read(buf)
			if n > 0 {
				counter.Add(int64(n))
			}
			if rerr != nil {
				if ctx.Err() != nil {
					return nil
				}
				return rerr
			}
		}
	})
	if err != nil || down <= 0 {
		return errors.New("download test failed")
	}
	up, err := cnTransfer(ctx, client, output, "up", 6*time.Second, 4, func(ctx context.Context, counter *atomic.Int64) error {
		body := &cnUploadBody{ctx: ctx, counter: counter, chunk: make([]byte, 64*1024)}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, node.Base+"/upload", body)
		if err != nil {
			return err
		}
		req.ContentLength = -1
		resp, err := client.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		if resp.StatusCode != http.StatusOK {
			return errors.New("upload rejected")
		}
		return nil
	})
	if err != nil || up <= 0 {
		return errors.New("upload test failed")
	}
	return output.Encode(WANEvent{Phase: "done", Result: &model.SpeedTestResult{
		HasResult: true, Server: label, ISP: "",
		DownMbps: sysx.Round1(down), UpMbps: sysx.Round1(up),
		LatencyMs: sysx.Round1(latency), JitterMs: sysx.Round1(jitter),
		DownBytes: meter.Received(), UpBytes: meter.Sent(),
		Timestamp: time.Now().In(cstZone).Format("15:04:05"),
	}})
}

type cnUploadBody struct {
	ctx     context.Context
	counter *atomic.Int64
	chunk   []byte
}

func (b *cnUploadBody) Read(p []byte) (int, error) {
	if b.ctx.Err() != nil {
		return 0, io.EOF
	}
	n := copy(p, b.chunk)
	b.counter.Add(int64(n))
	return n, nil
}

// cnTransfer runs parallel streams for a fixed duration and returns the
// sustained Mbps, discarding the first second of ramp-up.
func cnTransfer(ctx context.Context, client *http.Client, output *json.Encoder, phase string, duration time.Duration, streams int, run func(context.Context, *atomic.Int64) error) (float64, error) {
	var counter atomic.Int64
	tctx, cancel := context.WithTimeout(ctx, duration)
	defer cancel()
	start := time.Now()
	record := WANSpeedSampler(start, 400*time.Millisecond, 0, func(point model.SpeedSample) {
		_ = output.Encode(WANEvent{Phase: phase, SpeedSample: point})
	})
	var wg sync.WaitGroup
	errs := make(chan error, streams)
	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- run(tctx, &counter)
		}()
	}
	ticker := time.NewTicker(180 * time.Millisecond)
	var warmBytes int64
	var warmAt time.Time
loop:
	for {
		select {
		case <-tctx.Done():
			break loop
		case now := <-ticker.C:
			record(now, counter.Load(), false)
			if warmAt.IsZero() && now.Sub(start) >= time.Second {
				warmAt = now
				warmBytes = counter.Load()
			}
		}
	}
	ticker.Stop()
	wg.Wait()
	close(errs)
	record(time.Now(), counter.Load(), true)
	total := counter.Load()
	if total <= 0 {
		for err := range errs {
			if err != nil {
				return 0, err
			}
		}
		return 0, errors.New("no bytes transferred")
	}
	elapsed := time.Since(start).Seconds()
	bytes := total
	if !warmAt.IsZero() && total > warmBytes {
		elapsed = time.Since(warmAt).Seconds()
		bytes = total - warmBytes
	}
	if elapsed <= 0 {
		return 0, errors.New("transfer too short")
	}
	return float64(bytes) * 8 / 1e6 / elapsed, nil
}
