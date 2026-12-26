package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"testing"
	"time"
)

func TestCameraDepacketizeAndMux(t *testing.T) {
	var asm auAssembler
	// FU-A fragmented IDR (type 5)
	if _, _, _, done := asm.pushRTP([]byte{0x7c, 0x85, 1, 2, 3}, 9000, false); done {
		t.Fatal("unexpected done on FU start")
	}
	sample, key, ts, done := asm.pushRTP([]byte{0x7c, 0x45, 4, 5}, 9000, true)
	if !done || !key || ts != 9000 {
		t.Fatalf("done=%v key=%v ts=%d", done, key, ts)
	}
	want := []byte{0, 0, 0, 6, 0x65, 1, 2, 3, 4, 5}
	if !bytes.Equal(sample, want) {
		t.Fatalf("sample %v want %v", sample, want)
	}
	info := &cameraInfo{Width: 640, Height: 360, SPS: []byte{0x67, 0x64, 0x00, 0x33, 1}, PPS: []byte{0x68, 1}}
	init := fmp4Init(info)
	if !bytes.Contains(init, []byte("ftyp")) || !bytes.Contains(init, []byte("avc1")) || !bytes.Contains(init, []byte("mvex")) {
		t.Fatal("init segment missing boxes")
	}
	seg := fmp4Segment(1, 0, 6000, sample, true)
	if !bytes.Contains(seg, []byte("moof")) || !bytes.Contains(seg, []byte("mdat")) {
		t.Fatal("segment missing boxes")
	}
	// trun data-offset must point at sample inside mdat
	moofLen := int(binary.BigEndian.Uint32(seg))
	if string(seg[4:8]) != "moof" || moofLen+8 >= len(seg) {
		t.Fatalf("bad moof len %d total %d", moofLen, len(seg))
	}
	if !bytes.Equal(seg[moofLen+8:], sample) {
		t.Fatal("mdat payload mismatch")
	}
}

// Live capture, only when CAMERA_LIVE_IP is set (manual verification).
func TestCameraLiveCapture(t *testing.T) {
	ip := os.Getenv("CAMERA_LIVE_IP")
	if ip == "" {
		t.Skip("CAMERA_LIVE_IP not set")
	}
	c, info, code, err := dialCamera(ip, "sub", "/live/ch00_1")
	if err != nil {
		t.Fatalf("dial code=%d err=%v", code, err)
	}
	defer c.conn.Close()
	t.Logf("codec=%s %dx%d", info.Codec, info.Width, info.Height)
	code, hh, _, err := c.request("SETUP", c.base+"/"+info.Control, map[string]string{"Transport": "RTP/AVP/TCP;unicast;interleaved=0-1"})
	if err != nil || code != 200 {
		t.Fatalf("setup %d %v", code, err)
	}
	t.Logf("setup base=%s session=%s transport=%s", c.base, c.session, hh["transport"])
	code, hh, _, err = c.request("PLAY", c.base, map[string]string{"Range": "npt=0.000-"})
	if err != nil || code != 200 {
		t.Fatalf("play %d %v", code, err)
	}
	t.Logf("play headers=%v", hh)
	_ = c.conn.SetDeadline(time.Now().Add(6 * time.Second))
	out, _ := os.Create("/tmp/camera-live.mp4")
	defer out.Close()
	_, _ = out.Write(fmp4Init(info))
	var asm auAssembler
	var seq uint32
	var pending []byte
	var pendingKey bool
	var pendingTS, baseTS uint32
	var haveBase bool
	frames := 0
	packets := 0
	raw := 0
	var lastErr error
	hdr := make([]byte, 4)
	for frames < 45 {
		first, err := c.br.ReadByte()
		if err != nil {
			lastErr = err
			break
		}
		raw++
		if first != '$' {
			_ = c.br.UnreadByte()
			for {
				line, err := c.br.ReadString('\n')
				if err != nil || len(line) <= 2 {
					break
				}
			}
			continue
		}
		hdr[0] = first
		if _, err := io.ReadFull(c.br, hdr[1:]); err != nil {
			break
		}
		n := int(binary.BigEndian.Uint16(hdr[2:4]))
		payload := make([]byte, n)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			break
		}
		if hdr[1] != 0 || n < 12 {
			continue
		}
		packets++
		marker := payload[1]&0x80 != 0
		ts := binary.BigEndian.Uint32(payload[4:8])
		sample, key, auTS, done := asm.pushRTP(payload[12:], ts, marker)
		if !done {
			continue
		}
		if !haveBase {
			if !key {
				continue
			}
			baseTS, haveBase = auTS, true
		}
		if pending != nil {
			seq++
			_, _ = out.Write(fmp4Segment(seq, uint64(pendingTS-baseTS), auTS-pendingTS, pending, pendingKey))
			frames++
		}
		pending, pendingKey, pendingTS = sample, key, auTS
	}
	t.Logf("frames=%d packets=%d raw=%d base=%v err=%v", frames, packets, raw, haveBase, lastErr)
	if frames < 20 {
		t.Fatalf("too few frames %d", frames)
	}
}
