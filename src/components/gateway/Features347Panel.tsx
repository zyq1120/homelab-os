import React, { useCallback, useEffect, useState } from "react";
import { getJSON, postJSON } from "../tools/toolsApi";

interface NodeExpiry {
  configured: boolean; label?: string; expiryDate?: string; daysLeft?: number;
  level: string; online?: boolean; latencyMs?: number; backup?: string; hasBackup: boolean;
}
interface DeviceAlert { id: string; atMs: number; kind: string; title: string; detail: string; device?: string }
interface AlertsView {
  alerts: DeviceAlert[]; knownDevices: number;
  thresholds: { uploadSurgeMbps: number; nightTotalMbps: number; cooldownMinutes: number };
  notifyNote: string;
}
interface ScheduleRun { atMs: number; ok: boolean; downMbps?: number; upMbps?: number; target?: string; error?: string }
interface ScheduleView { enabled: boolean; hour: number; minute: number; runs: ScheduleRun[]; note: string }

const levelText: Record<string, string> = {
  ok: "正常", notice90: "90 天内到期", warn30: "30 天内到期",
  critical7: "7 天内到期", expired: "已到期", unknown: "未配置到期日",
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
      <span className="u5-sec-title">{title}</span>
      {children}
    </section>
  );
}

export function Features347Panel() {
  const [node, setNode] = useState<NodeExpiry | null>(null);
  const [alerts, setAlerts] = useState<AlertsView | null>(null);
  const [sched, setSched] = useState<ScheduleView | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try { setNode(await getJSON<NodeExpiry>("/api/v1/node-expiry")); } catch { /* keep */ }
    try { setAlerts(await getJSON<AlertsView>("/api/v1/device-alerts")); } catch { /* keep */ }
    try { setSched(await getJSON<ScheduleView>("/api/v1/speed-schedule")); } catch { /* keep */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (key: string, path: string) => {
    setBusy(key);
    try { await postJSON(path, {}); } catch { /* surfaced by reload */ }
    setTimeout(() => { void load(); setBusy(""); }, key === "run" ? 3000 : 500);
  };

  const lastRuns = (sched?.runs ?? []).slice(-7).reverse();
  return (
    <>
      <Card title="代理节点到期">
        {node?.configured ? (
          <div className="flex flex-col gap-1 text-[length:var(--u5-fs-sm)]">
            <div>{node.label || "代理节点"} · 到期 {node.expiryDate} · 剩余 <b>{node.daysLeft}</b> 天（{levelText[node.level] ?? node.level}）</div>
            <div className="text-[var(--u5-ink-3)]">
              节点{node.online === undefined ? "健康未测" : node.online ? `在线，延迟 ${node.latencyMs?.toFixed(0)} ms` : "不通"}
              {" · "}{node.hasBackup ? `备用节点：${node.backup}` : "无备用节点，到期前需准备切换"}
            </div>
          </div>
        ) : <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">未配置到期日（site.json proxyNode）</div>}
      </Card>

      <Card title="设备异常告警">
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
          已知设备 {alerts?.knownDevices ?? "—"} 台 · 上传突增阈值 {alerts?.thresholds.uploadSurgeMbps ?? "—"} Mbps ·
          半夜总流量阈值 {alerts?.thresholds.nightTotalMbps ?? "—"} Mbps · 同类告警冷却 {alerts?.thresholds.cooldownMinutes ?? "—"} 分钟
        </div>
        {(alerts?.alerts ?? []).slice(0, 10).map((a) => (
          <div key={a.id} className="flex flex-col text-[length:var(--u5-fs-sm)]">
            <span><b>{a.title}</b> · {new Date(a.atMs).toLocaleString()}</span>
            <span className="text-[var(--u5-ink-3)]">{a.detail}</span>
          </div>
        ))}
        {(alerts?.alerts.length ?? 0) === 0 && (
          <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">暂无告警</div>
        )}
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{alerts?.notifyNote}</div>
        <div>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={busy === "test"}
            onClick={() => void act("test", "/api/v1/device-alerts/test")}>
            {busy === "test" ? "模拟中…" : "模拟触发告警"}
          </button>
        </div>
      </Card>

      <Card title="定时测速">
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
          {sched ? `${sched.enabled ? "已启用" : "已停用"} · 每天 ${String(sched.hour).padStart(2, "0")}:${String(sched.minute).padStart(2, "0")} 自动测 R5C 线，结果进测速历史` : "加载中"}
        </div>
        {lastRuns.map((r) => (
          <div key={r.atMs} className="text-[length:var(--u5-fs-sm)]">
            {new Date(r.atMs).toLocaleString()} · {r.ok
              ? `↓${r.downMbps?.toFixed(1)} ↑${r.upMbps?.toFixed(1)} Mbps${r.target ? ` · ${r.target}` : ""}`
              : `失败：${r.error || "未知原因"}`}
          </div>
        ))}
        <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{sched?.note}</div>
        <div>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={busy === "run"}
            onClick={() => void act("run", "/api/v1/speed-schedule/run")}>
            {busy === "run" ? "已启动…" : "立即测一次"}
          </button>
        </div>
      </Card>
    </>
  );
}
