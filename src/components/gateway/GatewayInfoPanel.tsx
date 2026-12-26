import React, { useEffect, useState } from "react";
import type { NetworkSnapshot } from "../../types/network";
import { mergeRuijieClients, ruijieMllbLabel, useRuijieStatus } from "../../features/clients/ruijie";
import { getJSON } from "../tools/toolsApi";
import { PRODUCT } from "../../lib/version";
import { runDiag, subscribeDiag, type DiagState } from "../../lib/connectionDiag";

// Gateway information menu: one place summarising every real data source
// the agent already collects (system, dual WAN, Mesh APs, terminals,
// storage, temperatures, versions, collector state, node expiry, device
// alerts, scheduled speed test). Missing telemetry shows —, never zero.
interface NodeExpiry { configured: boolean; label?: string; expiryDate?: string; daysLeft?: number; online?: boolean; latencyMs?: number; hasBackup: boolean }
interface AlertsView { alerts: unknown[]; knownDevices: number }
interface ScheduleView { enabled: boolean; hour: number; minute: number; runs: Array<{ atMs: number; ok: boolean; downMbps?: number; upMbps?: number }> }

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="shrink-0 text-[var(--u5-ink-3)]">{k}</span>
      <span className="u5-mono min-w-0 text-right font-medium text-[var(--u5-ink)] [overflow-wrap:anywhere]">{v}</span>
    </div>
  );
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
      <span className="u5-sec-title">{title}</span>
      <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 text-[length:var(--u5-fs-sm)] sm:grid-cols-2">{children}</div>
    </section>
  );
}
const fmtUptime = (s?: number) => (!s ? "—" : `${Math.floor(s / 86400)} 天 ${Math.floor((s % 86400) / 3600)} 小时`);
const fmtRate = (bps?: number) => (bps === undefined ? "—" : `${(bps / 1e6).toFixed(2)} Mbps`);
const fmtTemp = (c?: number) => (c === undefined || c <= 0 ? "—" : `${c.toFixed(0)}°C`);


const DIAG_LABEL: Record<string,string> = { ok:"正常", checking:"检测中", fail:"失败", unknown:"未知" };
function ConnectionDiagCard() {
  const [diag, setDiag] = useState<DiagState | null>(null);
  useEffect(() => { const off = subscribeDiag(setDiag); void runDiag();
    try { if (sessionStorage.getItem("hl-diag-focus")) { sessionStorage.removeItem("hl-diag-focus"); setTimeout(()=>document.getElementById("connection-diagnosis")?.scrollIntoView({behavior:"smooth"}),300); } } catch {}
    return off; }, []);
  return (
    <section id="connection-diagnosis" className="u5-m-card flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="u5-sec-title">连接诊断</span>
        <button type="button" className="u5-btn u5-btn-secondary" disabled={diag?.checking} onClick={() => void runDiag()}>{diag?.checking ? "检测中…" : "重新检测"}</button>
      </div>
      {(diag?.segments ?? []).map(seg => (
        <div key={seg.id} className="flex flex-wrap items-baseline justify-between gap-2 text-[length:var(--u5-fs-sm)]">
          <span className="font-medium">{seg.label}</span>
          <span>{DIAG_LABEL[seg.status]}{seg.lastSuccessAt ? ` · 上次成功 ${new Date(seg.lastSuccessAt).toLocaleTimeString()}` : ""}</span>
          <span className="w-full text-[var(--u5-ink-3)]">{seg.reason}</span>
        </div>
      ))}
    </section>
  );
}

export function GatewayInfoPanel({ snap }: { snap: NetworkSnapshot }) {
  const ruijie = useRuijieStatus();
  const [node, setNode] = useState<NodeExpiry | null>(null);
  const [alerts, setAlerts] = useState<AlertsView | null>(null);
  const [sched, setSched] = useState<ScheduleView | null>(null);
  useEffect(() => {
    let alive = true;
    getJSON<NodeExpiry>("/api/v1/node-expiry").then((d) => alive && setNode(d)).catch(() => {});
    getJSON<AlertsView>("/api/v1/device-alerts").then((d) => alive && setAlerts(d)).catch(() => {});
    getJSON<ScheduleView>("/api/v1/speed-schedule").then((d) => alive && setSched(d)).catch(() => {});
    return () => { alive = false; };
  }, []);

  const r = snap.router;
  const terminals = ruijie.terminals;
  const attributed = terminals.filter((t) => t.apLabel);
  const byHost = (h: string) => attributed.filter((t) => t.apHost === h).length;
  const mainHost = ruijie.meshAps[0]?.parentHost ?? attributed.find((t) => t.apHost)?.apHost ?? "";
  const kinds = terminals.reduce<Record<string, number>>((m, t) => ((m[t.kind] = (m[t.kind] ?? 0) + 1), m), {});
  const lastRun = sched?.runs?.[sched.runs.length - 1];

  return (
    <div className="flex w-full max-w-[960px] flex-col gap-4 lg:gap-6">
      <ConnectionDiagCard />
      <Section title="系统">
        <Row k="设备" v={r.model || "—"} />
        <Row k="CPU" v={r.cpuModel || "—"} />
        <Row k="系统版本" v={r.osVersion || "—"} />
        <Row k="内核" v={r.kernelVersion || "—"} />
        <Row k="控制台" v={PRODUCT} />
        <Row k="运行时间" v={fmtUptime(r.uptimeSec)} />
        <Row k="CPU 负载" v={r.cpuLoadPct !== undefined ? `${r.cpuLoadPct.toFixed(0)}%` : "—"} />
        <Row k="内存" v={r.memTotalGb ? `${(r.memUsedGb ?? 0).toFixed(1)} / ${r.memTotalGb.toFixed(1)} GB` : "—"} />
        <Row k="连接跟踪" v={r.conntrackCount ?? "—"} />
        <Row k="网关地址" v={r.gatewayIp || "—"} />
      </Section>

      <Section title="温度">
        <Row k="CPU" v={fmtTemp(r.tempC)} />
        <Row k="GPU" v={fmtTemp(r.gpuTempC)} />
        <Row k="网卡" v={fmtTemp(r.nicTempC)} />
        <Row k="WiFi" v={fmtTemp(r.wifiTempC)} />
      </Section>

      <Section title="网络与双 WAN">
        <Row k="R5C 线路" v={`${r.ispDisplay || r.ispName || "—"} ${r.wanState === "dialed" ? "已拨号" : r.wanState ?? ""}`} />
        <Row k="WAN IPv4" v={r.wanIp || "—"} />
        <Row k="IPv6 前缀" v={r.wanAddress?.ipv6Prefix || "—"} />
        <Row k="签约带宽" v={r.contractDownMbps ? `↓${Math.round(r.contractDownMbps)} / ↑${Math.round(r.contractUpMbps ?? 0)} Mbps` : "未知"} />
        {ruijie.wans.map((w) => (
          <Row key={w.id} k={`锐捷 ${w.label}`} v={`${w.ip ? `${w.ip} · ` : ""}↓${fmtRate(w.downBps)} ↑${fmtRate(w.upBps)}`} />
        ))}
        <Row k="锐捷双 WAN IPv4" v={ruijieMllbLabel(ruijie.dualWan?.ipv4)} />
        <Row k="锐捷双 WAN IPv6" v={ruijieMllbLabel(ruijie.dualWan?.ipv6)} />
        <Row k="代理模式" v={snap.mihomo.online ? `${snap.mihomo.mode} · ${snap.mihomo.version}` : "离线"} />
        <Row k="代理连接" v={snap.mihomo.activeConnections ?? "—"} />
        <Row k="Tailscale" v={snap.tailscale.online ? `在线 ${snap.tailscale.version}` : "离线"} />
        <Row k="DNS 模式" v={snap.dns.mode || "—"} />
      </Section>

      <Section title="Mesh AP">
        <Row k="主 AP" v={mainHost ? `中兴 E2633 ${mainHost} · ${byHost(mainHost)} 台终端` : "未采集"} />
        {ruijie.meshAps.map((m) => (
          <Row key={m.id} k={`子 AP ${m.model ?? ""}`} v={`${m.host} · ${byHost(m.host)} 台终端${m.online ? "" : " · 无响应"}`} />
        ))}
        <Row k="归属已采集" v={`${attributed.length} / ${terminals.length} 台`} />
      </Section>

      <Section title="终端统计">
        <Row k="锐捷下级终端" v={`${terminals.length} 台`} />
        <Row k="设备总数（去重）" v={`${mergeRuijieClients(snap.clients, ruijie.clients).length} 台`} />
        {Object.entries(kinds).map(([k, n]) => (
          <Row key={k} k={k} v={`${n} 台`} />
        ))}
        <Row k="已知设备基线" v={alerts ? `${alerts.knownDevices} 台` : "—"} />
        <Row k="异常告警" v={alerts ? `${alerts.alerts.length} 条` : "—"} />
      </Section>

      <Section title="存储">
        {snap.storage.length === 0 && <Row k="存储" v="未采集" />}
        {snap.storage.map((d) => (
          <Row key={d.id} k={`${d.name} ${d.interface}`} v={`${d.usedGb.toFixed(1)} / ${d.totalGb.toFixed(1)} GB · ${d.mountPoint}`} />
        ))}
        <Row k="历史库" v={`${snap.historyDb.sizeMb.toFixed(1)} MB · 保留 ${snap.historyDb.retentionDays} 天`} />
      </Section>

      <Section title="采集与运维">
        <Row k="锐捷采集" v={terminals.length > 0 ? "本地 eWeb 自动重登录" : "未采集"} />
        <Row k="Mesh 采集" v={attributed.length > 0 ? "主 AP Telnet / ubus 拓扑" : "未采集"} />
        <Row k="代理节点到期" v={node?.configured ? `${node.expiryDate} · 剩余 ${node.daysLeft} 天${node.hasBackup ? "" : " · 无备用"}` : "未配置"} />
        <Row k="节点健康" v={node?.online === undefined ? "未测" : node.online ? `在线 ${node.latencyMs?.toFixed(0)} ms` : "不通"} />
        <Row k="定时测速" v={sched?.enabled ? `每日 ${String(sched.hour).padStart(2, "0")}:${String(sched.minute).padStart(2, "0")}` : "未开启"} />
        <Row k="上次定时测速" v={lastRun ? (lastRun.ok ? `↓${lastRun.downMbps?.toFixed(0)} / ↑${lastRun.upMbps?.toFixed(0)} Mbps` : "失败") : "无记录"} />
        <Row k="广告拦截今日" v={`${snap.adBlock.blockedToday} 次`} />
        <Row k="容器" v={`${snap.docker.length} 个`} />
      </Section>
    </div>
  );
}
