package main

// Non-Xiaomi IP camera live view: RTSP (TCP interleaved) -> fragmented MP4.
// Cameras probed 2026-12-26: JA_IPC/IPCamera serve H.264 at
// rtsp://<ip>/live/ch00_0 (main) and /live/ch00_1 (sub); some units require
// Digest auth (401) and are reported honestly instead of guessed credentials.
// GET /api/v1/camera/info?ip=192.168.110.x&quality=sub|main
// GET /api/v1/camera/stream?ip=192.168.110.x&quality=sub|main  (video/mp4 fMP4)

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type cameraInfo struct {
	IP      string
	Quality string
	Path    string
	Codec   string // avc1.xxxxxx
	Width   int
	Height  int
	SPS     []byte
	PPS     []byte
	Control string // track control URL suffix
}

func cameraTarget(r *http.Request) (string, string, string, error) {
	ip := r.URL.Query().Get("ip")
	quality := r.URL.Query().Get("quality")
	if quality != "main" {
		quality = "sub"
	}
	parsed := net.ParseIP(ip)
	if parsed == nil || parsed.To4() == nil {
		return "", "", "", fmt.Errorf("IP 无效")
	}
	// Only home LAN segments; never proxy arbitrary addresses.
	if !strings.HasPrefix(ip, "192.168.110.") && !strings.HasPrefix(ip, "192.168.6.") {
		return "", "", "", fmt.Errorf("仅支持家庭局域网摄像头")
	}
	path := "/live/ch00_1"
	if quality == "main" {
		path = "/live/ch00_0"
	}
	return ip, quality, path, nil
}

type rtspConn struct {
	conn    net.Conn
	br      *bufio.Reader
	cseq    int
	session string
	base    string
}

func (c *rtspConn) request(method, url string, headers map[string]string) (int, map[string]string, []byte, error) {
	c.cseq++
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s RTSP/1.0\r\nCSeq: %d\r\nUser-Agent: HomeLab\r\n", method, url, c.cseq)
	if c.session != "" {
		fmt.Fprintf(&b, "Session: %s\r\n", c.session)
	}
	for k, v := range headers {
		fmt.Fprintf(&b, "%s: %s\r\n", k, v)
	}
	b.WriteString("\r\n")
	if _, err := io.WriteString(c.conn, b.String()); err != nil {
		return 0, nil, nil, err
	}
	return c.readResponse()
}

func (c *rtspConn) readResponse() (int, map[string]string, []byte, error) {
	for {
		line, err := c.br.ReadString('\n')
		if err != nil {
			return 0, nil, nil, err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			continue
		}
		if line[0] == '$' {
			// Interleaved frame arriving while awaiting a response: skip it.
			hdr := make([]byte, 3)
			if _, err := io.ReadFull(c.br, hdr); err != nil {
				return 0, nil, nil, err
			}
			n := int(binary.BigEndian.Uint16(hdr[1:3]))
			if _, err := io.CopyN(io.Discard, c.br, int64(n)); err != nil {
				return 0, nil, nil, err
			}
			continue
		}
		parts := strings.SplitN(line, " ", 3)
		if len(parts) < 2 {
			return 0, nil, nil, fmt.Errorf("RTSP 响应无效: %s", line)
		}
		code, _ := strconv.Atoi(parts[1])
		headers := map[string]string{}
		for {
			h, err := c.br.ReadString('\n')
			if err != nil {
				return 0, nil, nil, err
			}
			h = strings.TrimRight(h, "\r\n")
			if h == "" {
				break
			}
			if i := strings.Index(h, ":"); i > 0 {
				headers[strings.ToLower(strings.TrimSpace(h[:i]))] = strings.TrimSpace(h[i+1:])
			}
		}
		var body []byte
		if n, _ := strconv.Atoi(headers["content-length"]); n > 0 {
			body = make([]byte, n)
			if _, err := io.ReadFull(c.br, body); err != nil {
				return 0, nil, nil, err
			}
		}
		if s := headers["session"]; s != "" {
			c.session = strings.Split(s, ";")[0]
		}
		return code, headers, body, nil
	}
}

func dialCamera(ip, quality, path string) (*rtspConn, *cameraInfo, int, error) {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(ip, "554"), 4*time.Second)
	if err != nil {
		return nil, nil, 0, err
	}
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	c := &rtspConn{conn: conn, br: bufio.NewReaderSize(conn, 64*1024), base: "rtsp://" + ip + path}
	code, respHeaders, body, err := c.request("DESCRIBE", c.base, map[string]string{"Accept": "application/sdp"})
	if err != nil {
		conn.Close()
		return nil, nil, 0, err
	}
	if code != 200 {
		conn.Close()
		return nil, nil, code, fmt.Errorf("摄像头 RTSP 返回 %d", code)
	}
	if cb := respHeaders["content-base"]; cb != "" {
		c.base = strings.TrimSuffix(cb, "/")
	}
	info := &cameraInfo{IP: ip, Quality: quality, Path: path, Control: "trackID=1", Width: 640, Height: 360}
	if quality == "main" {
		info.Width, info.Height = 1920, 1080
	}
	for _, line := range strings.Split(string(body), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "a=framesize:") {
			if f := strings.Fields(line); len(f) == 2 {
				if wh := strings.Split(f[1], "-"); len(wh) == 2 {
					info.Width, _ = strconv.Atoi(wh[0])
					info.Height, _ = strconv.Atoi(wh[1])
				}
			}
		}
		if strings.HasPrefix(line, "a=fmtp:") && strings.Contains(line, "sprop-parameter-sets=") {
			sprop := strings.SplitN(line, "sprop-parameter-sets=", 2)[1]
			sprop = strings.Split(sprop, ";")[0]
			sets := strings.Split(sprop, ",")
			if len(sets) >= 2 {
				info.SPS, _ = base64.StdEncoding.DecodeString(strings.TrimSpace(sets[0]))
				info.PPS, _ = base64.StdEncoding.DecodeString(strings.TrimSpace(sets[1]))
			}
		}
		if strings.HasPrefix(line, "a=control:") && strings.Contains(line, "track") && info.SPS != nil {
			// first video track control after fmtp; keep first seen with SPS known
		}
	}
	if len(info.SPS) >= 4 {
		info.Codec = fmt.Sprintf("avc1.%02x%02x%02x", info.SPS[1], info.SPS[2], info.SPS[3])
	} else {
		conn.Close()
		return nil, nil, 0, fmt.Errorf("摄像头 SDP 无 H.264 参数集")
	}
	return c, info, 200, nil
}

// --- fragmented MP4 muxer (H.264 only) ---

func mp4Box(typ string, payload []byte) []byte {
	out := make([]byte, 8+len(payload))
	binary.BigEndian.PutUint32(out, uint32(len(out)))
	copy(out[4:8], typ)
	copy(out[8:], payload)
	return out
}
func mp4FullBox(typ string, version byte, flags uint32, payload []byte) []byte {
	p := make([]byte, 4+len(payload))
	p[0] = version
	p[1], p[2], p[3] = byte(flags>>16), byte(flags>>8), byte(flags)
	copy(p[4:], payload)
	return mp4Box(typ, p)
}
func u32(v uint32) []byte        { b := make([]byte, 4); binary.BigEndian.PutUint32(b, v); return b }
func u16(v uint16) []byte        { b := make([]byte, 2); binary.BigEndian.PutUint16(b, v); return b }
func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

func fmp4Init(info *cameraInfo) []byte {
	ftyp := mp4Box("ftyp", cat([]byte("isom"), u32(0x200), []byte("isomiso6avc1mp41")))
	mvhd := mp4FullBox("mvhd", 0, 0, cat(u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), u16(0),
		u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000),
		u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), u32(2)))
	tkhd := mp4FullBox("tkhd", 0, 3, cat(u32(0), u32(0), u32(1), u32(0), u32(0), u32(0), u32(0),
		u16(0), u16(0), u16(0), u16(0),
		u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000),
		u32(uint32(info.Width)<<16), u32(uint32(info.Height)<<16)))
	mdhd := mp4FullBox("mdhd", 0, 0, cat(u32(0), u32(0), u32(90000), u32(0), u16(0x55c4), u16(0)))
	hdlr := mp4FullBox("hdlr", 0, 0, cat(u32(0), []byte("vide"), u32(0), u32(0), u32(0), []byte("VideoHandler\x00")))
	vmhd := mp4FullBox("vmhd", 0, 1, cat(u16(0), u16(0), u16(0), u16(0)))
	dref := mp4FullBox("dref", 0, 0, cat(u32(1), mp4FullBox("url ", 0, 1, nil)))
	dinf := mp4Box("dinf", dref)
	avcC := mp4Box("avcC", cat([]byte{1, info.SPS[1], info.SPS[2], info.SPS[3], 0xff, 0xe1},
		u16(uint16(len(info.SPS))), info.SPS, []byte{1}, u16(uint16(len(info.PPS))), info.PPS))
	avc1 := mp4Box("avc1", cat(make([]byte, 6), u16(1), make([]byte, 16),
		u16(uint16(info.Width)), u16(uint16(info.Height)), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
		make([]byte, 32), u16(0x0018), u16(0xffff), avcC))
	stsd := mp4FullBox("stsd", 0, 0, cat(u32(1), avc1))
	stbl := mp4Box("stbl", cat(stsd,
		mp4FullBox("stts", 0, 0, u32(0)),
		mp4FullBox("stsc", 0, 0, u32(0)),
		mp4FullBox("stsz", 0, 0, cat(u32(0), u32(0))),
		mp4FullBox("stco", 0, 0, u32(0))))
	minf := mp4Box("minf", cat(vmhd, dinf, stbl))
	mdia := mp4Box("mdia", cat(mdhd, hdlr, minf))
	trak := mp4Box("trak", cat(tkhd, mdia))
	mehd := mp4FullBox("mehd", 0, 0, u32(0))
	trex := mp4FullBox("trex", 0, 0, cat(u32(1), u32(1), u32(0), u32(0), u32(0)))
	mvex := mp4Box("mvex", cat(mehd, trex))
	moov := mp4Box("moov", cat(mvhd, trak, mvex))
	return cat(ftyp, moov)
}

func fmp4Segment(seq uint32, decodeTime uint64, duration uint32, sample []byte, keyframe bool) []byte {
	mfhd := mp4FullBox("mfhd", 0, 0, u32(seq))
	tfhd := mp4FullBox("tfhd", 0, 0x020000, u32(1)) // default-base-is-moof
	tfdt := mp4FullBox("tfdt", 1, 0, func() []byte { b := make([]byte, 8); binary.BigEndian.PutUint64(b, decodeTime); return b }())
	flags := uint32(0x00010000) // non-sync, depends_on=1
	if keyframe {
		flags = 0x02000000
	}
	// trun: data-offset + sample-duration + sample-size + sample-flags
	trunPayload := func(dataOffset uint32) []byte {
		return mp4FullBox("trun", 0, 0x000701, cat(u32(1), u32(dataOffset), u32(duration), u32(uint32(len(sample))), u32(flags)))
	}
	// moof size is fixed given sample-independent fields; compute offset = moof + 8 (mdat header)
	moofLen := len(mp4Box("moof", cat(mfhd, mp4Box("traf", cat(tfhd, tfdt, trunPayload(0))))))
	trun := trunPayload(uint32(moofLen + 8))
	moof := mp4Box("moof", cat(mfhd, mp4Box("traf", cat(tfhd, tfdt, trun))))
	mdat := mp4Box("mdat", sample)
	return cat(moof, mdat)
}

// --- RTP H.264 depacketizer ---

type auAssembler struct {
	ts    uint32
	nals  [][]byte
	fu    []byte
	hasTS bool
	key   bool
}

func (a *auAssembler) pushRTP(payload []byte, ts uint32, marker bool) (sample []byte, key bool, auTS uint32, done bool) {
	if len(payload) == 0 {
		return nil, false, 0, false
	}
	if a.hasTS && ts != a.ts && len(a.nals) > 0 {
		sample, key, auTS, done = a.flush()
		a.ts, a.hasTS = ts, true
		a.add(payload)
		return sample, key, auTS, done
	}
	a.ts, a.hasTS = ts, true
	a.add(payload)
	if marker && len(a.nals) > 0 {
		sample, key, auTS, done = a.flush()
		return sample, key, auTS, done
	}
	return nil, false, 0, false
}

func (a *auAssembler) add(p []byte) {
	nalType := p[0] & 0x1f
	switch {
	case nalType >= 1 && nalType <= 23:
		a.appendNAL(p)
	case nalType == 24: // STAP-A
		rest := p[1:]
		for len(rest) >= 2 {
			n := int(binary.BigEndian.Uint16(rest))
			rest = rest[2:]
			if n > len(rest) {
				break
			}
			a.appendNAL(rest[:n])
			rest = rest[n:]
		}
	case nalType == 28: // FU-A
		if len(p) < 2 {
			return
		}
		start, end := p[1]&0x80 != 0, p[1]&0x40 != 0
		if start {
			a.fu = []byte{(p[0] & 0xe0) | (p[1] & 0x1f)}
		}
		if a.fu != nil {
			a.fu = append(a.fu, p[2:]...)
		}
		if end && a.fu != nil {
			a.appendNAL(a.fu)
			a.fu = nil
		}
	}
}

func (a *auAssembler) appendNAL(nal []byte) {
	if len(nal) == 0 {
		return
	}
	t := nal[0] & 0x1f
	if t == 9 || t == 6 { // AUD / SEI: drop
		return
	}
	if t == 5 {
		a.key = true
	}
	cp := make([]byte, len(nal))
	copy(cp, nal)
	a.nals = append(a.nals, cp)
}

func (a *auAssembler) flush() ([]byte, bool, uint32, bool) {
	var buf bytes.Buffer
	for _, nal := range a.nals {
		_ = binary.Write(&buf, binary.BigEndian, uint32(len(nal)))
		buf.Write(nal)
	}
	key, ts := a.key, a.ts
	a.nals, a.key = nil, false
	return buf.Bytes(), key, ts, true
}

func (a *Agent) registerCameraStream(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/camera/info", func(w http.ResponseWriter, r *http.Request) {
		ip, quality, path, err := cameraTarget(r)
		if err != nil {
			writeAPIError(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		c, info, code, err := dialCamera(ip, quality, path)
		if err != nil {
			status := http.StatusBadGateway
			msg := "摄像头连接失败：" + err.Error()
			if code == 401 {
				status = http.StatusUnauthorized
				msg = "摄像头需要用户名密码"
			}
			writeAPIError(w, status, "camera_unavailable", msg)
			return
		}
		defer c.conn.Close()
		writeJSON(w, map[string]any{
			"ok": true, "ip": ip, "quality": quality, "codec": info.Codec,
			"width": info.Width, "height": info.Height,
		})
	})

	mux.HandleFunc("GET /api/v1/camera/stream", func(w http.ResponseWriter, r *http.Request) {
		ip, quality, path, err := cameraTarget(r)
		if err != nil {
			writeAPIError(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		c, info, code, err := dialCamera(ip, quality, path)
		if err != nil {
			status := http.StatusBadGateway
			msg := "摄像头连接失败：" + err.Error()
			if code == 401 {
				status = http.StatusUnauthorized
				msg = "摄像头需要用户名密码"
			}
			writeAPIError(w, status, "camera_unavailable", msg)
			return
		}
		defer func() {
			_ = c.conn.SetDeadline(time.Now().Add(2 * time.Second))
			c.cseq++
			fmt.Fprintf(c.conn, "TEARDOWN %s RTSP/1.0\r\nCSeq: %d\r\nSession: %s\r\n\r\n", c.base, c.cseq, c.session)
			c.conn.Close()
		}()
		setupURL := c.base + "/" + info.Control
		code, _, _, err = c.request("SETUP", setupURL, map[string]string{
			"Transport": "RTP/AVP/TCP;unicast;interleaved=0-1",
		})
		if err != nil || code != 200 {
			writeAPIError(w, http.StatusBadGateway, "camera_unavailable", fmt.Sprintf("摄像头 SETUP 失败 %d", code))
			return
		}
		code, _, _, err = c.request("PLAY", c.base, map[string]string{"Range": "npt=0.000-"})
		if err != nil || code != 200 {
			writeAPIError(w, http.StatusBadGateway, "camera_unavailable", fmt.Sprintf("摄像头 PLAY 失败 %d", code))
			return
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeAPIError(w, http.StatusInternalServerError, "unavailable", "不支持流式响应")
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusOK)
		if _, err := w.Write(fmp4Init(info)); err != nil {
			return
		}
		flusher.Flush()

		ctx := r.Context()
		go func() {
			<-ctx.Done()
			c.conn.Close()
		}()
		_ = c.conn.SetDeadline(time.Time{})

		var asm auAssembler
		var seq uint32
		var pending []byte
		var pendingKey bool
		var pendingTS uint32
		var baseTS uint32
		var haveBase bool
		lastKeepalive := time.Now()
		hdr := make([]byte, 4)
		for {
			first, err := c.br.ReadByte()
			if err != nil {
				return
			}
			if first != '$' {
				// RTSP response (keepalive): consume until blank line.
				_ = c.br.UnreadByte()
				for {
					line, err := c.br.ReadString('\n')
					if err != nil {
						return
					}
					if strings.TrimRight(line, "\r\n") == "" {
						break
					}
				}
				continue
			}
			hdr[0] = first
			if _, err := io.ReadFull(c.br, hdr[1:]); err != nil {
				return
			}
			channel := hdr[1]
			n := int(binary.BigEndian.Uint16(hdr[2:4]))
			if n > 1<<20 {
				return
			}
			payload := make([]byte, n)
			if _, err := io.ReadFull(c.br, payload); err != nil {
				return
			}
			if channel != 0 || n < 12 {
				continue
			}
			marker := payload[1]&0x80 != 0
			ts := binary.BigEndian.Uint32(payload[4:8])
			cc := int(payload[0] & 0x0f)
			off := 12 + cc*4
			if payload[0]&0x10 != 0 && n >= off+4 { // extension
				extLen := int(binary.BigEndian.Uint16(payload[off+2:off+4])) * 4
				off += 4 + extLen
			}
			if off >= n {
				continue
			}
			sample, key, auTS, done := asm.pushRTP(payload[off:], ts, marker)
			if !done {
				continue
			}
			if !haveBase {
				if !key {
					continue // start at first keyframe
				}
				baseTS, haveBase = auTS, true
			}
			if pending != nil {
				dur := auTS - pendingTS
				if dur == 0 || dur > 90000 {
					dur = 6000
				}
				seq++
				decode := uint64(pendingTS - baseTS)
				if _, err := w.Write(fmp4Segment(seq, decode, dur, pending, pendingKey)); err != nil {
					return
				}
				flusher.Flush()
			}
			pending, pendingKey, pendingTS = sample, key, auTS
			if time.Since(lastKeepalive) > 25*time.Second {
				lastKeepalive = time.Now()
				c.cseq++
				fmt.Fprintf(c.conn, "OPTIONS %s RTSP/1.0\r\nCSeq: %d\r\nSession: %s\r\n\r\n", c.base, c.cseq, c.session)
			}
		}
	})
}
