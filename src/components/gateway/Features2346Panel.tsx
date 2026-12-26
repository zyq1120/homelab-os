import React, { useCallback, useEffect, useRef, useState } from "react";
import { getJSON, postJSON } from "../tools/toolsApi";
import { requestToolsConfirm } from "../../lib/confirm";

interface HistDevice { mac: string; name: string; ip?: string; online: boolean; lastSeenMs: number; apLabel?: string; apHost?: string; band?: string; rssi?: string; roams: number }
interface HistEvent { atMs: number; kind: string; name: string; ip?: string; from?: string; to?: string; band?: string; rssi?: string }
interface HistoryView { devices: HistDevice[]; events: HistEvent[]; note: string }
interface LineSpeed { ok: boolean; downMbps?: number; upMbps?: number; latencyMs?: number; target?: string; error?: string }
interface DualLine { atMs: number; running: boolean; r5c?: LineSpeed; ruijie?: LineSpeed; note: string }

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
      <span className="u5-sec-title">{title}</span>
      {children}
    </section>
  );
}
const fmt = (ms: number) => new Date(ms).toLocaleString();
const kindText: Record<string, string> = { online: "上线", offline: "离线", roam: "漫游" };

export function Features2346Panel() {
  const [hist, setHist] = useState<HistoryView | null>(null);
  const [dual, setDual] = useState<DualLine | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setHist(await getJSON<HistoryView>("/api/v1/device-history")); } catch { /* keep */ }
    try { setDual(await getJSON<DualLine>("/api/v1/dual-line-speed")); } catch { /* keep */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const runDual = async () => {
    setBusy("dual");
    try { await postJSON("/api/v1/dual-line-speed/run", {}); } catch { /* reload shows */ }
    const t = setInterval(async () => {
      try {
        const d = await getJSON<DualLine>("/api/v1/dual-line-speed");
        setDual(d);
        if (!d.running && d.atMs > 0) { clearInterval(t); setBusy(""); }
      } catch { /* keep polling */ }
    }, 5000);
    setTimeout(() => { clearInterval(t); setBusy(""); void load(); }, 360000);
  };

  const restore = async (file: File) => {
    if (!window.confirm("恢复将覆盖 OpenWrt 配置与 HomeLab 数据（恢复前会自动快照当前状态）。确定继续？")) return;
    setBusy("restore"); setMsg("");
    try {
      const token = await requestToolsConfirm("backup-restore", "backup");
      const res = await fetch("/api/v1/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/gzip", "X-HL-Confirm": token },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
      setMsg(`恢复完成：HomeLab 文件 ${data.homelabFiles} 个，快照 ${data.preRestoreSnapshot || "无"}。${data.note || ""}`);
    } catch (e) {
      setMsg(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(""); }
  };

  const lineRow = (label: string, l?: LineSpeed) => (
    <div className="flex flex-col text-[length:var(--u5-fs-sm)]">
      <span><b>{label}</b>{l?.ok
        ? ` · ↓ ${l.downMbps?.toFixed(1)} Mbps · ↑ ${l.upMbps?.toFixed(1)} Mbps · 延迟 ${l.latencyMs?.toFixed(0)} ms`
        : l?.error ? ` · 失败：${l.error}` : " · 未测"}</span>
      {l?.target && <span className="text-[var(--u5-ink-3)]">{l.target}</span>}
    </div>
  );

  return (
    <>
      <Card title="双线测速对比">
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{dual?.note}</div>
        {dual?.atMs ? <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">上次 {fmt(dual.atMs)}{dual.running ? " · 测速中…" : ""}</div> : null}
        {lineRow("R5C 线", dual?.r5c)}
        {lineRow("锐捷线", dual?.ruijie)}
        <div>
          <button type="button" className="u5-btn u5-btn-primary" disabled={busy === "dual" || dual?.running} onClick={() => void runDual()}>
            {busy === "dual" || dual?.running ? "双线测速中…" : "开始双线对比测速"}
          </button>
        </div>
      </Card>

      <Card title="设备在线历史与 AP 漫游">
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{hist?.note} · 已记录 {hist?.devices.length ?? "—"} 台</div>
        {(hist?.devices ?? []).slice(0, 30).map((d) => (
          <div key={d.mac} className="flex flex-col text-[length:var(--u5-fs-sm)]">
            <span><b>{d.name || d.mac}</b> · {d.online ? "在线" : "离线"} · {d.ip || "—"}
              {d.apLabel || d.apHost ? ` · ${d.apLabel || d.apHost}` : ""}{d.band ? ` ${d.band}` : ""}{d.rssi ? ` ${d.rssi}dBm` : ""}
              {d.roams > 0 ? ` · 漫游 ${d.roams} 次` : ""}</span>
            <span className="text-[var(--u5-ink-3)]">最后出现 {fmt(d.lastSeenMs)}</span>
          </div>
        ))}
        <span className="u5-sec-title">最近事件（上线 / 离线 / 漫游）</span>
        {(hist?.events ?? []).slice(0, 30).map((e, i) => (
          <div key={`${e.atMs}-${i}`} className="text-[length:var(--u5-fs-sm)]">
            {fmt(e.atMs)} · <b>{kindText[e.kind] ?? e.kind}</b> · {e.name}
            {e.kind === "roam" ? ` · ${e.from || "—"} → ${e.to || "—"}` : e.to ? ` · ${e.to}` : e.from ? ` · ${e.from}` : ""}
            {e.rssi ? ` · ${e.rssi}dBm` : ""}
          </div>
        ))}
        {(hist?.events.length ?? 0) === 0 && (
          <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">暂无事件，采集每分钟记录一次</div>
        )}
      </Card>

      <Card title="备份与一键恢复">
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
          备份包含 OpenWrt 配置与 HomeLab 数据（含密码文件，请妥善保管）。恢复前自动快照当前状态到路由器数据目录。
        </div>
        <div className="flex gap-2">
          <a className="u5-btn u5-btn-primary" href="/api/v1/backup/bundle">下载备份包</a>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={busy === "restore"}
            onClick={() => fileRef.current?.click()}>
            {busy === "restore" ? "恢复中…" : "选择备份包恢复"}
          </button>
          <input ref={fileRef} type="file" accept=".gz,.tar.gz" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); e.target.value = ""; }} />
        </div>
        {msg && <div className="text-[length:var(--u5-fs-sm)]">{msg}</div>}
      </Card>
    </>
  );
}
