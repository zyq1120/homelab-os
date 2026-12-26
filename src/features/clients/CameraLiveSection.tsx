import React from "react";
import { tr } from "../../i18n/index.ts";
import type { ClientDevice } from "../../types/network";
import { clientGlyphKind } from "../../components/HardwareGlyph";

// Non-Xiaomi IP cameras (JA_IPC / IPCamera) expose RTSP H.264 at
// /live/ch00_0|1; the agent remuxes to fragmented MP4 and this section
// plays it via MSE. Xiaomi/chuangmi cameras have no open RTSP and are
// excluded. Units answering 401 need their own password (reported, not
// guessed).
export function isRtspCamera(client: ClientDevice): boolean {
  const text = `${client.name || ""} ${client.hostname || ""} ${client.model || ""}`.toLowerCase();
  if (/chuangmi|创米|小米|xiaomi/.test(text)) return false;
  if (/ja_ipc|ipcamera/.test(text)) return true;
  return clientGlyphKind(client) === "camera" && client.ip.startsWith("192.168.110.");
}

export function CameraLiveSection({ client }: { client: ClientDevice }) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const stopRef = React.useRef<(() => void) | null>(null);
  const [state, setState] = React.useState<"idle" | "loading" | "playing" | "error">("idle");
  const [msg, setMsg] = React.useState("");
  const [quality, setQuality] = React.useState<"sub" | "main">("sub");

  const stop = React.useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    setState("idle");
  }, []);

  React.useEffect(() => () => stopRef.current?.(), [client.ip]);

  const start = async (q: "sub" | "main") => {
    stopRef.current?.();
    setQuality(q);
    setState("loading");
    setMsg("");
    const ac = new AbortController();
    let objectUrl = "";
    stopRef.current = () => {
      ac.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const v = videoRef.current;
      if (v) { v.pause(); v.removeAttribute("src"); v.load(); }
    };
    try {
      const infoRes = await fetch(`/api/v1/camera/info?ip=${encodeURIComponent(client.ip)}&quality=${q}`, { signal: ac.signal });
      const info = await infoRes.json().catch(() => null);
      if (!infoRes.ok || !info?.ok) {
        throw new Error(info?.message || info?.error || tr("摄像头连接失败"));
      }
      const mime = `video/mp4; codecs="${info.codec}"`;
      const video = videoRef.current;
      if (!video) return;
      if (!("MediaSource" in window) || !MediaSource.isTypeSupported(mime)) {
        // Progressive fMP4 fallback (Safari).
        video.src = `/api/v1/camera/stream?ip=${encodeURIComponent(client.ip)}&quality=${q}`;
        await video.play();
        setState("playing");
        return;
      }
      const ms = new MediaSource();
      objectUrl = URL.createObjectURL(ms);
      video.src = objectUrl;
      await new Promise<void>((resolve, reject) => {
        ms.addEventListener("sourceopen", () => resolve(), { once: true });
        ac.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      const sb = ms.addSourceBuffer(mime);
      sb.mode = "sequence";
      const queue: Uint8Array[] = [];
      let appending = false;
      const pump = () => {
        if (appending || queue.length === 0 || sb.updating) return;
        appending = true;
        try { sb.appendBuffer(queue.shift() as BufferSource); } catch { appending = false; }
      };
      sb.addEventListener("updateend", () => {
        appending = false;
        // Keep the live edge: drop buffered history beyond 30s.
        try {
          if (video.buffered.length && video.currentTime - video.buffered.start(0) > 30) {
            sb.remove(video.buffered.start(0), video.currentTime - 10);
            return;
          }
        } catch { /* ignore */ }
        pump();
      });
      const res = await fetch(`/api/v1/camera/stream?ip=${encodeURIComponent(client.ip)}&quality=${q}`, { signal: ac.signal });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || body?.error || tr("摄像头连接失败"));
      }
      setState("playing");
      void video.play().catch(() => undefined);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) { queue.push(value); pump(); }
        if (video.buffered.length && video.currentTime < video.buffered.end(video.buffered.length - 1) - 3) {
          video.currentTime = video.buffered.end(video.buffered.length - 1) - 0.5;
        }
      }
      if (!ac.signal.aborted) {
        setState("error");
        setMsg(tr("画面已断开"));
      }
    } catch (e) {
      if (ac.signal.aborted) return;
      setState("error");
      setMsg(e instanceof Error ? e.message : tr("摄像头连接失败"));
    }
  };

  return (
    <section className="u5-m-card p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("实时画面")}</span>
        <div className="flex items-center gap-2">
          {state === "playing" || state === "loading" ? (
            <>
              <button type="button" className="u5-btn u5-btn-secondary" onClick={() => void start(quality === "sub" ? "main" : "sub")}>
                {quality === "sub" ? tr("高清") : tr("流畅")}
              </button>
              <button type="button" className="u5-btn u5-btn-secondary" onClick={stop}>{tr("停止")}</button>
            </>
          ) : (
            <button type="button" className="u5-btn u5-btn-primary" onClick={() => void start("sub")}>{tr("打开画面")}</button>
          )}
        </div>
      </div>
      <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
        <video ref={videoRef} className="h-full w-full object-contain" autoPlay muted playsInline controls={state === "playing"} />
        {state !== "playing" && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-[length:var(--u5-fs-base)] text-white/80">
            {state === "loading" ? tr("正在连接摄像头…") : state === "error" ? msg : tr("点「打开画面」查看实时画面")}
          </div>
        )}
      </div>
    </section>
  );
}
