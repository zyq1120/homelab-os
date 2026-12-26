import { tr } from "../../i18n/index.ts";
import React from "react";
import { IconChevronRight as ChevronRight, IconPencil as Pencil } from "../../components/v5/KubaiIcons";
import type { ApRadioNode, ClientDevice, NetworkSnapshot } from "../../types/network";
import type {
  LiveClientAuditDomain,
  LiveClientAuditEvent,
  LiveClientThroughputResponse,
} from "../../engine/liveAdapter";
import { classifyAppCategory } from "../../engine/appCategory";
import { ClientPathStrip } from "../../components/v5/ClientPathStrip";
import { ConnectionLogList } from "../../components/v5/ConnectionLogList";
import { ToggleSwitch } from "../../components/ui/Primitives";
import { DevicePauseControls } from "../../components/control/DevicePauseControls";
import { ConnectivityDiagnoser } from "../../components/control/ConnectivityDiagnoser";
import { ClientDetailLogsPanel, type ClientModalTab } from "../../components/v5/ClientDetailLogsPanel";
import { DualAreaChart, InsetKeyValueRow, fmtCompactRate, fmtGb } from "../../components/v5/UniFiPrimitives";
import { fmtBytes } from "../../lib/format";
import { wifiSignalColorVar, wifiSignalTextClass } from "../../lib/signalTone";
import { ClientDetailMobileShell } from "./ClientDetailMobileShell";
import { ClientDetailDesktopShell } from "./ClientDetailDesktopShell";
import { HostServicesCard } from "../../components/services/HostServicesCard";
import { formatBandLabel, formatPolicyLabel } from "./useClientsHistory";
import type { AuditWindow } from "./useClientLogs";
import { mergeRuijieClients, ruijieDualWanMetric, ruijieDualWanShortLabel, ruijieMllbLabel, useRuijieStatus, withZteApNode, type RuijieTerminal } from "./ruijie";
import { HardwareGlyph, clientGlyphKind } from "../../components/HardwareGlyph";
import { postJSON } from "../../components/tools/toolsApi";
import { CameraLiveSection, isRtspCamera } from "./CameraLiveSection";

// Router-class devices (Ruijie gateway, Mesh main/sub APs) carry far
// more measurable state than ordinary terminals: role, radios, station
// counts per band, signal quality, backhaul and downstream list. Show
// everything already collected; ordinary terminals keep the compact
// archive rows below. Missing measurements render as —, never invented.
function SignalBar({ rssi }: { rssi: number | null }) {
  const pct = rssi == null ? 0 : Math.max(4, Math.min(100, ((rssi + 95) / 55) * 100));
  return (
    <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--u5-subtle)]" aria-hidden>
      <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: wifiSignalColorVar(rssi) }} />
    </span>
  );
}


// Ruijie EG105G-V2 gateway detail: large front-panel model with all five
// physical ports annotated from measured data. WAN/WAN1 rates come from
// eWeb flow interface_info; LAN1/LAN2 peers and aggregate rates come from
// the eWeb terminal list port field (LAN1 = R5C collection NIC, LAN2 =
// ZTE Mesh main AP with every downstream terminal behind it). Dialed WAN
// address and per-port link state/speed come from eWeb devSta port_status
// (panel: LAN0/LAN1/LAN2/LAN3-WAN1/WAN).
function RuijieGatewaySection({ client, snap }: { client: ClientDevice; snap: NetworkSnapshot }) {
  const { terminals, meshAps, wans, ports: panelPorts, dualWan } = useRuijieStatus();
  const wan = wans.find((w) => w.id === "wan");
  const wan1 = wans.find((w) => w.id === "wan1");
  const byPort = (port: string) => terminals.filter((t) => (t.port || "").toUpperCase() === port);
  const lan1 = byPort("LAN1");
  const lan2 = byPort("LAN2");
  const lan0 = panelPorts.find((pt) => pt.panelName === "LAN0");
  const panelSpeed = (panel: string) => { const pt = panelPorts.find((x) => x.panelName === panel); return pt?.speedMbps ? `${pt.speedMbps >= 1000 ? `${pt.speedMbps / 1000}G` : `${pt.speedMbps}M`} ${tr("协商")}` : ""; };
  const agg = (list: RuijieTerminal[]) => ({
    up: list.reduce((a, t) => a + t.upBps, 0) / 1e6,
    down: list.reduce((a, t) => a + t.downBps, 0) / 1e6,
  });
  const mainApHost = meshAps[0]?.parentHost || terminals.find((t) => t.apHost)?.apHost || "";
  const subAps = meshAps.length;
  const downstream = terminals.filter((t) => !t.name.toLowerCase().includes("istoreos")).length;
  // Negotiated speed measured on the R5C side of the cable.
  const r5cSpeedFor = (peerIp: string) => {
    const subnet = peerIp.split(".").slice(0, 3).join(".");
    const port = snap.ports.find((pt) => (pt.ipv4 ?? []).some((ip) => ip === peerIp || ip.startsWith(subnet + ".")));
    return port && port.speedMbps > 0 ? `${port.speedMbps >= 1000 ? `${port.speedMbps / 1000}G` : `${port.speedMbps}M`} ${tr("协商")}` : "";
  };
  const ports: Array<{
    id: string; role: string; tone: string; peer: string; detail: string;
    up?: number; down?: number; negotiated?: string; active: boolean;
  }> = [
    {
      id: "WAN", role: tr("移动 WAN"), tone: "var(--u5-blue)",
      peer: tr("移动宽带 PPPoE"), detail: wan?.ip ? `${wan.ip} · ${ruijieDualWanShortLabel(dualWan)}` : `${ruijieDualWanShortLabel(dualWan)} · IP ${tr("未采集")}`,
      up: wan ? wan.upBps / 1e6 : undefined, down: wan ? wan.downBps / 1e6 : undefined,
      negotiated: panelSpeed("WAN"), active: wan?.status ? wan.status === "on" : Boolean(wan),
    },
    {
      id: "WAN1", role: tr("经 R5C 线路"), tone: "var(--u5-blue)",
      peer: tr("R5C 主路由 LAN"), detail: wan1?.ip || client.ip || "—",
      up: wan1 ? wan1.upBps / 1e6 : undefined, down: wan1 ? wan1.downBps / 1e6 : undefined,
      negotiated: panelSpeed("LAN3/WAN1") || r5cSpeedFor(client.ip), active: wan1?.status ? wan1.status === "on" : Boolean(wan1),
    },
    {
      id: "LAN1", role: tr("采集口"), tone: "var(--u5-ok)",
      peer: lan1.length ? tr("R5C USB 网卡 eth2") : tr("无终端"),
      detail: lan1.map((t) => t.ip).join(" / ") || "—",
      ...agg(lan1), negotiated: panelSpeed("LAN1") || (lan1[0] ? r5cSpeedFor(lan1[0].ip) : ""), active: lan1.length > 0,
    },
    {
      id: "LAN2", role: tr("下级网络"), tone: "var(--u5-ok)",
      peer: mainApHost ? `${tr("中兴 Mesh 主 AP")} ${mainApHost}` : tr("下级终端"),
      detail: `${lan2.length} ${tr("台终端")}${subAps ? ` · ${tr("子 AP")} ${subAps} ${tr("台")}` : ""}`,
      ...agg(lan2), negotiated: panelSpeed("LAN2"), active: lan2.length > 0,
    },
    {
      id: "LAN0", role: tr("空闲口"), tone: "var(--u5-ink-3)",
      peer: lan0?.status === "on" ? tr("链路已连接") : tr("无终端"),
      detail: lan0 ? (lan0.status === "on" ? tr("eWeb 端口状态 on") : tr("eWeb 端口状态 off，未接线")) : tr("端口状态未采集"),
      negotiated: panelSpeed("LAN0"), active: lan0?.status === "on",
    },
  ];
  const metrics = [
    { label: tr("下挂终端"), value: downstream ? `${downstream} ${tr("台")}` : "—" },
    { label: tr("移动 WAN"), value: wan ? `↓ ${fmtCompactRate(wan.downBps / 1e6)}` : "—", sub: wan ? `↑ ${fmtCompactRate(wan.upBps / 1e6)}` : undefined },
    { label: "WAN1", value: wan1 ? `↓ ${fmtCompactRate(wan1.downBps / 1e6)}` : "—", sub: wan1 ? `↑ ${fmtCompactRate(wan1.upBps / 1e6)}` : undefined },
    ruijieDualWanMetric(dualWan),
  ];
  const groups: Array<{ title: string; rows: Array<[string, string]> }> = [
    { title: tr("身份"), rows: [
      [tr("型号"), "EG105G-V2"],
      ["LAN " + tr("网关"), "192.168.110.1"],
      [tr("移动 WAN IP"), wan?.ip || "—"],
      ["WAN1 IP", wan1?.ip || client.ip || "—"],
      ["MAC " + tr("地址"), client.mac || "—"],
      [tr("在线状态"), client.online ? tr("在线") : tr("离线")],
    ]},
    { title: tr("链路"), rows: [
      [tr("双 WAN") + " IPv4", ruijieMllbLabel(dualWan?.ipv4)],
      [tr("双 WAN") + " IPv6", ruijieMllbLabel(dualWan?.ipv6)],
      [tr("下级网段"), "192.168.110.0/24"],
      [tr("Mesh AP"), mainApHost ? `${tr("主 AP")} ${mainApHost}${subAps ? ` + ${tr("子 AP")} ${subAps}` : ""}` : "—"],
      [tr("数据来源"), tr("本地 eWeb 自动登录采集（非 SSH）")],
    ]},
  ];
  return (
    <section className="u5-m-card flex flex-col gap-4 p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none">
      <div className="flex items-center justify-between text-[length:var(--u5-fs-md)]">
        <span className="font-semibold text-[var(--u5-ink)]">{tr("路由器详情")}</span>
        <span className="u5-badge bg-[var(--u5-blue-soft)] text-[var(--u5-blue)]">{tr("双 WAN 网关")}</span>
      </div>

      {/* EG105G-V2 front panel: five gigabit ports, LED lit when measured active */}
      <div className="flex flex-col items-center gap-3 rounded-[12px] bg-[var(--u5-subtle)] px-4 py-5">
        <HardwareGlyph kind="ruijie-eg105g" size="lg" />
        <div className="grid w-full max-w-[720px] grid-cols-5 gap-2">
          {ports.map((pt) => (
            <div key={pt.id} className="flex flex-col items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pt.active ? "var(--u5-ok)" : "var(--u5-offline)" }} />
              <span className="u5-mono text-[length:var(--u5-fs-sm)] font-semibold" style={{ color: pt.tone }}>{pt.id}</span>
              <span className="text-center text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{pt.role}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] bg-[var(--u5-hairline)] md:grid-cols-4">
        {metrics.map((m) => (
          <div key={m.label} className="flex flex-col items-center gap-1 bg-[var(--u5-subtle)] px-3 py-3 text-center">
            <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{m.label}</span>
            <span className="u5-mono text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{m.value}</span>
            {m.sub && <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{m.sub}</span>}
          </div>
        ))}
      </div>

      <div className="divide-y divide-[var(--u5-hairline)]">
        {ports.map((pt) => (
          <div key={pt.id} className="flex min-h-[52px] flex-wrap items-center gap-x-4 gap-y-1 py-2">
            <span className="flex w-[76px] shrink-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: pt.active ? "var(--u5-ok)" : "var(--u5-offline)" }} />
              <span className="u5-mono font-semibold" style={{ color: pt.tone }}>{pt.id}</span>
            </span>
            <span className="flex min-w-[180px] flex-1 flex-col">
              <span className="text-[length:var(--u5-fs-base)] text-[var(--u5-ink)]">{pt.peer}</span>
              <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{pt.detail}{pt.negotiated ? ` · ${pt.negotiated}` : ""}</span>
            </span>
            <span className="u5-mono shrink-0 text-right text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
              {pt.up != null && pt.down != null ? <>↑ {fmtCompactRate(pt.up)}<br />↓ {fmtCompactRate(pt.down)}</> : "—"}
            </span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2">
        {groups.map((g) => (
          <div key={g.title} className="min-w-0">
            <div className="mb-1 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">{g.title}</div>
            <div className="divide-y divide-[var(--u5-hairline)]">
              {g.rows.map(([k, v]) => (
                <div key={k} className="flex min-h-[32px] items-center justify-between gap-3 text-[length:var(--u5-fs-base)]">
                  <span className="shrink-0 text-[var(--u5-ink-3)]">{k}</span>
                  <span className="u5-mono min-w-0 truncate text-right text-[var(--u5-ink)]" title={v}>{v}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function RouterInfoSection({ client, snap }: { client: ClientDevice; snap: NetworkSnapshot }) {
  if (clientGlyphKind(client) === "ruijie-eg105g") return <RuijieGatewaySection client={client} snap={snap} />;
  const { terminals, meshAps, wans, dualWan } = useRuijieStatus();
  if (client.kind !== "router-ap" && client.kind !== "mesh-ap") return null;
  const meshSelf = meshAps.find(
    (m) => m.host === client.ip || (m.mac && client.mac && m.mac.toLowerCase() === client.mac.toLowerCase()),
  );
  const stations = terminals
    .filter((t) => t.apHost === client.ip)
    .slice()
    .sort((a, b) => (Number(b.rssi) || -999) - (Number(a.rssi) || -999));
  const isMainAp = !meshSelf && stations.length > 0;
  const role = meshSelf ? "Mesh 子 AP" : isMainAp ? "Mesh 主 AP" : "路由器 / AP";
  const band24 = stations.filter((t) => t.band === "2.4g");
  const band5 = stations.filter((t) => t.band === "5g");
  const bandUnknown = stations.length - band24.length - band5.length;
  const rssis = stations.map((t) => Number(t.rssi)).filter((v) => v < 0);
  const avgRssi = rssis.length ? Math.round(rssis.reduce((a, b) => a + b, 0) / rssis.length) : null;
  const weakCount = rssis.filter((v) => v < -65).length;
  const ssids = [...new Set(stations.map((t) => t.ssid).filter(Boolean))];
  const groups: Array<{ title: string; rows: Array<[string, string]> }> = [
    {
      title: tr("身份"),
      rows: [
        [tr("型号"), meshSelf?.model || client.model || client.name || "—"],
        [tr("IP 地址"), client.ip || "—"],
        [tr("MAC 地址"), client.mac || meshSelf?.mac || "—"],
        [tr("在线状态"), client.online ? tr("在线") : tr("离线")],
      ],
    },
    {
      title: tr("链路"),
      rows: [
        [tr("上联"), meshSelf ? `${tr("主 AP")} ${meshSelf.parentHost}` : client.uplinkLabel || "—"],
        [tr("回程"), meshSelf ? "Mesh（有线千兆）" : isMainAp ? tr("有线接锐捷 LAN") : "—"],
        [tr("发射 SSID"), ssids.join(" / ") || client.ssid || "—"],
        [tr("数据来源"), meshSelf?.source || "Mesh 拓扑 / Telnet 采集"],
      ],
    },
    ...(wans.length
      ? [{
          title: tr("锐捷双 WAN"),
          rows: [
            [tr("双 WAN 模式"), ruijieMllbLabel(dualWan?.ipv4)] as [string, string],
            ...wans.map((w): [string, string] => [
              w.label,
              `↑ ${fmtCompactRate(w.upBps / 1e6)}  ↓ ${fmtCompactRate(w.downBps / 1e6)}`,
            ]),
          ],
        }]
      : []),
  ];
  const metrics: Array<{ label: string; value: string; sub?: React.ReactNode }> = [
    { label: tr("下挂终端"), value: stations.length ? `${stations.length} ${tr("台")}` : "—" },
    {
      label: tr("平均信号"),
      value: avgRssi != null ? `${avgRssi} dBm` : "—",
      sub: avgRssi != null ? <SignalBar rssi={avgRssi} /> : undefined,
    },
    {
      label: tr("弱信号"),
      value: rssis.length ? `${weakCount} ${tr("台")}` : "—",
      sub: rssis.length ? <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">&lt; -65 dBm</span> : undefined,
    },
    {
      label: tr("实时速率"),
      value: `↑ ${fmtCompactRate(client.txMbps)}`,
      sub: <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">↓ {fmtCompactRate(client.rxMbps)}</span>,
    },
  ];
  return (
    <section className="u5-m-card flex flex-col gap-4 p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none">
      <div className="flex items-center justify-between text-[length:var(--u5-fs-md)]">
        <span className="font-semibold text-[var(--u5-ink)]">{tr("路由器详情")}</span>
        <span className="u5-badge bg-[var(--u5-blue-soft)] text-[var(--u5-blue)]">{role}</span>
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] bg-[var(--u5-hairline)] md:grid-cols-4">
        {metrics.map((m) => (
          <div key={m.label} className="flex flex-col items-center gap-1 bg-[var(--u5-subtle)] px-3 py-3 text-center">
            <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{m.label}</span>
            <span className="u5-mono text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{m.value}</span>
            {m.sub}
          </div>
        ))}
      </div>

      {stations.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]" aria-hidden>
            <span style={{ width: `${(band24.length / stations.length) * 100}%`, backgroundColor: "var(--u5-blue)" }} />
            <span style={{ width: `${(band5.length / stations.length) * 100}%`, backgroundColor: "var(--u5-ok)" }} />
            <span style={{ width: `${(bandUnknown / stations.length) * 100}%`, backgroundColor: "var(--u5-ink-3)" }} />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ backgroundColor: "var(--u5-blue)" }} />2.4G {band24.length} {tr("台")}</span>
            <span><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ backgroundColor: "var(--u5-ok)" }} />5G {band5.length} {tr("台")}</span>
            {bandUnknown > 0 && <span>{tr("频段未知")} {bandUnknown} {tr("台")}</span>}
          </div>
        </div>
      )}

      <div className={`grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2 ${groups.length > 2 ? "lg:grid-cols-3" : ""}`}>
        {groups.map((g) => (
          <div key={g.title} className="min-w-0">
            <div className="mb-1 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">{g.title}</div>
            <div className="divide-y divide-[var(--u5-hairline)]">
              {g.rows.map(([k, v]) => (
                <div key={k} className="flex min-h-[32px] items-center justify-between gap-3 text-[length:var(--u5-fs-base)]">
                  <span className="shrink-0 text-[var(--u5-ink-3)]">{k}</span>
                  <span className="u5-mono min-w-0 truncate text-right text-[var(--u5-ink)]" title={v}>{v}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {stations.length > 0 && (
        <div className="border-t border-[var(--u5-hairline)] pt-3">
          <div className="mb-1 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">
            {tr("下挂终端")}（{stations.length}）
          </div>
          <div className="divide-y divide-[var(--u5-hairline)]">
            {stations.map((t) => {
              const rssi = Number(t.rssi) < 0 ? Number(t.rssi) : null;
              return (
                <div key={t.mac || t.ip} className="flex min-h-[40px] items-center justify-between gap-3 text-[length:var(--u5-fs-base)]">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[var(--u5-ink)]">{t.label || t.name}</span>
                    <span className="u5-mono truncate text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                      {t.ip}{t.band ? ` · ${t.band.toUpperCase()}` : ""}{t.linkMbps ? ` · ${t.linkMbps}M` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <SignalBar rssi={rssi} />
                    <span className={`u5-mono w-[64px] text-right text-[length:var(--u5-fs-sm)] ${wifiSignalTextClass(rssi)}`}>
                      {rssi != null ? `${rssi} dBm` : "—"}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

interface ClientDetailViewProps {
  client: ClientDevice;
  snap: NetworkSnapshot;
  compact: boolean;
  editingAlias: boolean;
  aliasFormSlot: React.ReactNode;
  detailPolicySlot: React.ReactNode;
  modalTab: ClientModalTab;
  tpWindow: AuditWindow;
  seriesWindow?: AuditWindow;
  auditWindow?: AuditWindow;
  activeSeries: LiveClientThroughputResponse | null;
  winDownGb?: number;
  winUpGb?: number;
  recentLogs: LiveClientAuditEvent[];
  recentDomains: LiveClientAuditDomain[];
  onStartEditAlias: () => void;
  onCloseClient: () => void;
  onToggleFixedIp: (id: string) => void;
  onOpenPolicy?: (mac: string) => void;
  onOpenFlows?: (query?: string) => void;
  onOpenTimeline?: () => void;
  onModalTabChange: (tab: ClientModalTab) => void;
  onWindowChange: (win: AuditWindow) => void;
}

function ClientAppsAndLogsSection({
  tpWindow,
  refreshing,
  recentDomains,
  recentLogs,
  apNodes,
  onModalTabChange,
}: {
  tpWindow: AuditWindow;
  refreshing: boolean;
  recentDomains: LiveClientAuditDomain[];
  recentLogs: LiveClientAuditEvent[];
  apNodes?: ApRadioNode[];
  onModalTabChange: (tab: ClientModalTab) => void;
}) {
  const appMap = new Map<string, { id: string; label: string; bytes: number }>();
  let totalAppBytes = 0;
  for (const d of recentDomains) {
    const bytes = (d.d || 0) + (d.u || 0);
    if (bytes <= 0) continue;
    const cat = classifyAppCategory(d.h);
    const cur = appMap.get(cat.id);
    if (cur) cur.bytes += bytes;
    else appMap.set(cat.id, { id: cat.id, label: cat.label, bytes });
    totalAppBytes += bytes;
  }
  const topApps = Array.from(appMap.values())
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);
  const visibleLogs = recentLogs.slice(0, 6);
  if (topApps.length === 0 && visibleLogs.length === 0) return null;

  const appsFullWidth = visibleLogs.length === 0;
  const appBarColors = [
    "var(--u5-blue)",
    "color-mix(in srgb, var(--u5-blue) 62%, var(--u5-ok))",
    "var(--u5-ok)",
    "var(--u5-warn)",
    "var(--u5-ink-3)",
  ];

  return (
    <div aria-busy={refreshing} className="u5-swap grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-4">
      {topApps.length > 0 && (
        <section
          className={`u5-m-card flex flex-col p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none ${
            appsFullWidth ? "lg:col-span-12" : "lg:col-span-5"
          }`}
        >
          <div className="mb-3 flex items-center justify-between text-[length:var(--u5-fs-md)]">
            <span className="font-semibold text-[var(--u5-ink)]">{tr("近 {0} 应用流量", tpWindow)}</span>
            <button
              type="button"
              onClick={() => onModalTabChange("timeline")}
              className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-blue)] hover:underline"
            >
              {tr("查看全部 →")}
            </button>
          </div>
          {appsFullWidth ? (
            topApps.length === 1 ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                <div className="flex items-center justify-between gap-3 text-[length:var(--u5-fs-base)] sm:shrink-0">
                  <span className="flex items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: appBarColors[0] }} />
                    <span className="font-medium text-[var(--u5-ink)]">{topApps[0].label}</span>
                  </span>
                  <span className="u5-mono shrink-0 whitespace-nowrap text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)] sm:hidden">
                    {fmtBytes(topApps[0].bytes)} <span className="text-[var(--u5-ink-3)]">(100.0%)</span>
                  </span>
                </div>
                <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-full bg-[var(--u5-subtle)] sm:w-auto sm:min-w-0 sm:flex-1">
                  <div
                    className="h-full rounded-full"
                    style={{ width: "100%", backgroundColor: appBarColors[0], opacity: 0.72 }}
                  />
                </div>
                <span className="u5-mono hidden shrink-0 whitespace-nowrap text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)] sm:inline">
                  {fmtBytes(topApps[0].bytes)} <span className="text-[var(--u5-ink-3)]">(100.0%)</span>
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
                  {topApps.map((app, idx) => {
                    const share = totalAppBytes > 0 ? (app.bytes / totalAppBytes) * 100 : 0;
                    return (
                      <div
                        key={app.id}
                        style={{
                          width: `${Math.max(share, 1.5)}%`,
                          backgroundColor: appBarColors[idx % appBarColors.length],
                        }}
                      />
                    );
                  })}
                </div>
                <div
                  className={`grid grid-cols-1 gap-x-8 gap-y-2.5 ${
                    topApps.length >= 3 ? "md:grid-cols-2 lg:grid-cols-3" : "md:grid-cols-2"
                  }`}
                >
                  {topApps.map((app, idx) => {
                    const share = totalAppBytes > 0 ? (app.bytes / totalAppBytes) * 100 : 0;
                    return (
                      <div key={app.id} className="flex items-center justify-between gap-3 text-[length:var(--u5-fs-base)]">
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: appBarColors[idx % appBarColors.length] }}
                          />
                          <span className="truncate font-medium text-[var(--u5-ink)]">{app.label}</span>
                        </span>
                        <span className="u5-mono shrink-0 whitespace-nowrap text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
                          {fmtBytes(app.bytes)}{" "}
                          <span className="text-[var(--u5-ink-3)]">({share.toFixed(1)}%)</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          ) : (
            <div className="flex flex-col divide-y divide-[var(--u5-hairline)]">
              {topApps.map((app) => {
                const share = totalAppBytes > 0 ? (app.bytes / totalAppBytes) * 100 : 0;
                return (
                  <div
                    key={app.id}
                    className="flex items-center justify-between gap-3 py-3 text-[length:var(--u5-fs-base)] first:pt-0 last:pb-0"
                  >
                    <span className="truncate font-medium text-[var(--u5-ink)]">{app.label}</span>
                    <span className="u5-mono shrink-0 whitespace-nowrap text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
                      {fmtBytes(app.bytes)}{" "}
                      <span className="text-[var(--u5-ink-3)]">({share.toFixed(1)}%)</span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {visibleLogs.length > 0 && (
        <section
          className={`u5-m-card flex flex-col p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none ${
            topApps.length > 0 ? "lg:col-span-7" : "lg:col-span-12"
          }`}
        >
          <div className="mb-3 flex items-center justify-between text-[length:var(--u5-fs-md)]">
            <span className="font-semibold text-[var(--u5-ink)]">{tr("连接日志")}</span>
            <button
              type="button"
              onClick={() => onModalTabChange("events")}
              className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-blue)] hover:underline"
            >
              {tr("查看全部 →")}
            </button>
          </div>
          <ConnectionLogList items={visibleLogs.map((event) => ({ event }))} apNodes={apNodes} />
        </section>
      )}
    </div>
  );
}

// Ruijie downstream terminals can be pinned to WAN1 (the R5C line) by
// a policy route on the Ruijie; the agent adds/deletes the HL_R5C_*
// rule and verifies by read-back.
function RouteViaR5cRow({ client }: { client: ClientDevice }) {
  const [on, setOn] = React.useState(Boolean(client.routeViaR5c));
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  React.useEffect(() => { setOn(Boolean(client.routeViaR5c)); }, [client.routeViaR5c, client.mac]);
  const toggle = async () => {
    const next = !on;
    setBusy(true); setMsg("");
    try {
      await postJSON("/api/v1/ruijie/route-r5c", { mac: client.mac, ip: client.ip, enable: next });
      setOn(next);
      setMsg(next ? tr("已走 R5C 网络") : tr("已恢复锐捷默认出口"));
    } catch {
      setMsg(tr("设置失败，锐捷未确认"));
    } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-[44px] items-center justify-between gap-3 border-t border-[var(--u5-hairline)] text-[length:var(--u5-fs-base)]">
      <span className="text-[var(--u5-ink)]">{tr("走 R5C 网络")}</span>
      <div className="flex items-center gap-3">
        {msg && <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{msg}</span>}
        <ToggleSwitch checked={on} ariaLabel={tr("走 R5C 网络")} onChange={() => { if (!busy) void toggle(); }} />
      </div>
    </div>
  );
}

function ClientGovernanceSection({
  client,
  bandLabel,
  policyLabel,
  compact,
  detailPolicySlot,
  onToggleFixedIp,
  onOpenTimeline,
}: {
  client: ClientDevice;
  bandLabel: string;
  policyLabel: string;
  compact: boolean;
  detailPolicySlot: React.ReactNode;
  onToggleFixedIp: (id: string) => void;
  onOpenTimeline: () => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-4">
      <section className="u5-m-card u5-detail-card flex flex-col p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none lg:col-span-7">
        <div className="mb-2 flex h-6 items-center justify-between text-[length:var(--u5-fs-md)]">
          <span className="font-semibold text-[var(--u5-ink)]">{tr("设备管控")}</span>
        </div>

        <div className="flex min-h-[44px] items-center justify-between gap-3 text-[length:var(--u5-fs-base)]">
          <span className="text-[var(--u5-ink)]">{tr("静态 IP 绑定")}</span>
          <div className="flex items-center gap-3">
            {client.ip && <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{client.ip}</span>}
            <ToggleSwitch
              checked={client.fixedIp}
              ariaLabel={tr("静态 IP 绑定")}
              onChange={() => onToggleFixedIp(client.id)}
            />
          </div>
        </div>

        {(client.uplinkLabel || "").includes("锐捷") && client.ip.startsWith("192.168.110.") && (
          <RouteViaR5cRow client={client} />
        )}

        <div className="flex min-h-[44px] items-center justify-between gap-3 border-t border-[var(--u5-hairline)] text-[length:var(--u5-fs-base)]">
          <span className="text-[var(--u5-ink)]">{tr("代理分流策略")}</span>
          <span
            className={`text-[length:var(--u5-fs-sm)] font-medium ${
              client.policy === "rule"
                ? "text-[var(--u5-ink-2)]"
                : client.policy === "direct"
                  ? "text-[var(--u5-ok)]"
                  : "text-[var(--u5-blue)]"
            }`}
          >
            {policyLabel}
          </span>
        </div>

        <div className="border-t border-[var(--u5-hairline)]">
          <DevicePauseControls
            key={client.mac}
            mac={client.mac}
            name={client.alias || client.name}
            wired={client.band === "wired"}
          />
        </div>
        <div className="flex flex-1 flex-col">{detailPolicySlot}</div>
      </section>

      {compact ? (
        <section className="u5-m-card divide-y divide-[var(--u5-hairline)]">
          <InsetKeyValueRow label={tr("IP 地址")} value={client.ip || "—"} copyValue={client.ip || undefined} />
          <InsetKeyValueRow label={tr("MAC 地址")} value={client.mac || "—"} copyValue={client.mac || undefined} />
          <InsetKeyValueRow label={tr("主机名")} value={client.localDns || client.hostname || "—"} />
          <InsetKeyValueRow label={tr("接入节点")} value={client.uplinkLabel || tr("主路由")} />
          <InsetKeyValueRow label={tr("设备型号")} value={client.model || client.hostname || "—"} />
          {client.classification && client.classification !== client.model && (
            <InsetKeyValueRow label={client.confidence === "推测" ? tr("推测分类") : tr("识别分类")} value={client.classification} />
          )}
          <button
            type="button"
            onClick={onOpenTimeline}
            className="flex min-h-[48px] w-full items-center justify-between px-4 py-2.5 text-[length:var(--u5-fs-md)] font-medium text-[var(--u5-blue)] active:bg-[var(--u5-hover)]"
          >
            <span>{tr("查看 90 天日志")}</span>
            <ChevronRight size={15} />
          </button>
        </section>
      ) : (
        <section className="u5-m-card flex flex-col gap-3 p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none lg:col-span-5">
          <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 text-[length:var(--u5-fs-md)]">
            <span className="font-semibold text-[var(--u5-ink)]">{tr("诊断与终端档案")}</span>
          </div>

          <ConnectivityDiagnoser key={client.mac || client.id} mac={client.mac} embedded />

          <div className="flex flex-1 flex-col border-t border-[var(--u5-hairline)] pt-1 text-[length:var(--u5-fs-base)] lg:text-[length:var(--u5-fs-sm)]">
            <div className="divide-y divide-[var(--u5-hairline)]">
              {[
                [tr("IP 地址"), client.ip || "-"],
                [tr("MAC 地址"), client.mac || "-"],
                [tr("主机名"), client.localDns || client.hostname || "-"],
                [tr("接入节点"), client.uplinkLabel || tr("主路由")],
                [
                  tr("频段 / 信号"),
                  client.band === "wired"
                    ? bandLabel
                    : `${client.ssid || bandLabel}${
                        typeof client.signalDbm === "number" && client.signalDbm < 0 ? ` (${client.signalDbm} dBm)` : ""
                      }`,
                ],
                ...(client.experiencePct != null ? [[tr("接入质量"), `${client.experiencePct}%`]] : []),
                [tr("设备型号"), client.model || client.hostname || "-"],
                ...(client.classification && client.classification !== client.model
                  ? [[client.confidence === "推测" ? tr("推测分类") : tr("识别分类"), client.classification]]
                  : []),
              ].map(([k, v]) => (
                <div key={k} className="flex min-h-[40px] items-center justify-between gap-3 lg:min-h-[36px]">
                  <span className="shrink-0 text-[var(--u5-ink-2)]">{k}</span>
                  <span
                    className={`u5-mono truncate text-right ${
                      k === tr("接入质量")
                        ? "font-medium text-[var(--u5-ok)]"
                        : k === tr("频段 / 信号") && client.band !== "wired" && typeof client.signalDbm === "number" && client.signalDbm < 0
                          ? `font-medium ${wifiSignalTextClass(client.signalDbm)}`
                          : "text-[var(--u5-ink)]"
                    }`}
                    title={v}
                  >
                    {v}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-auto flex items-center border-t border-[var(--u5-hairline)] pt-2">
              <button
                type="button"
                onClick={onOpenTimeline}
                className="min-h-9 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-blue)] hover:underline"
              >
                {tr("查看 90 天日志 →")}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

export function ClientDetailView({
  client: rawClient,
  snap: rawSnap,
  compact,
  editingAlias,
  aliasFormSlot,
  detailPolicySlot,
  modalTab,
  tpWindow,
  seriesWindow = tpWindow,
  auditWindow = tpWindow,
  activeSeries,
  winDownGb,
  winUpGb,
  recentLogs,
  recentDomains,
  onStartEditAlias,
  onCloseClient,
  onToggleFixedIp,
  onOpenPolicy,
  onOpenFlows,
  onOpenTimeline,
  onModalTabChange,
  onWindowChange,
}: ClientDetailViewProps) {
  // Telemetry rows for Ruijie-downstream devices only know the Ruijie
  // aggregate uplink; the measured Mesh attribution (which AP serves
  // this station, apHost .14/.4/.56) lives in the Ruijie endpoint.
  // Overlay it here so the header and path strip show the real chain
  // station → serving AP → main AP → Ruijie → dual WAN, and synthesize
  // the ZTE AP nodes the snapshot lacks.
  const ruijie = useRuijieStatus();
  const client = mergeRuijieClients([rawClient], ruijie.clients)[0] ?? rawClient;
  const snap: NetworkSnapshot = {
    ...rawSnap,
    apNodes: withZteApNode(rawSnap.apNodes ?? [], ruijie.terminals, ruijie.meshAps),
  };
  const bandLabel = formatBandLabel(client);
  const policyLabel = formatPolicyLabel(client.policy);

  const nameButton = (
    <button
      type="button"
      onClick={onStartEditAlias}
      className="group inline-flex max-w-full min-w-0 items-center gap-1.5 text-left text-[length:var(--u5-fs-lg)] font-semibold tracking-[-0.015em] text-[var(--u5-ink)] hover:text-[var(--u5-blue)]"
      title={tr("点击修改设备备注名")}
    >
      <span className="truncate">{client.alias || client.name}</span>
      <Pencil size={13} className="shrink-0 text-[var(--u5-ink-3)] opacity-60 group-hover:opacity-100" />
    </button>
  );

  const pts = activeSeries?.points ?? [];
  const hasPersisted = pts.length > 0;
  const downSeries = hasPersisted ? pts.map((p) => p.downMbps) : client.historyRx;
  const upSeries = hasPersisted ? pts.map((p) => p.upMbps) : (client.historyTx ?? []);
  const xLabels: [string, string, string] =
    pts.length >= 3
      ? [pts[0].label, pts[Math.floor(pts.length / 2)].label, pts[pts.length - 1].label]
      : [tr("早期"), tr("近期"), tr("现在")];

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 pt-2 pb-6 lg:gap-6 lg:px-8 lg:py-6">
      <div className="flex flex-col gap-3">
        {compact ? (
          <ClientDetailMobileShell
            client={client}
            snap={snap}
            bandLabel={bandLabel}
            editingAlias={editingAlias}
            aliasFormSlot={aliasFormSlot}
            nameButton={nameButton}
            modalTab={modalTab}
            tpWindow={tpWindow}
            onStartEditAlias={onStartEditAlias}
            onCloseClient={onCloseClient}
            onToggleFixedIp={onToggleFixedIp}
            onOpenPolicy={onOpenPolicy}
            onOpenFlows={onOpenFlows}
            onOpenTimeline={onOpenTimeline}
            onModalTabChange={onModalTabChange}
            onWindowChange={onWindowChange}
          />
        ) : (
          <ClientDetailDesktopShell
            client={client}
            snap={snap}
            bandLabel={bandLabel}
            editingAlias={editingAlias}
            aliasFormSlot={aliasFormSlot}
            nameButton={nameButton}
            modalTab={modalTab}
            tpWindow={tpWindow}
            onCloseClient={onCloseClient}
            onOpenFlows={onOpenFlows}
            onOpenTimeline={onOpenTimeline}
            onModalTabChange={onModalTabChange}
            onWindowChange={onWindowChange}
          />
        )}
      </div>

      {modalTab !== "overview" ? (
        <div className="flex flex-col gap-3">
          {snap.flowsFreshness === "stale" && (
            <div className="flex items-center gap-2">
              <span className="u5-badge bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]">
                {tr("连接流快照已过期")}
              </span>
            </div>
          )}
          <ClientDetailLogsPanel
            client={client}
            apNodes={snap.apNodes}
            tab={modalTab}
            flows={snap.flows}
            windowKey={tpWindow}
            onWindowChange={onWindowChange}
            onOpenFlows={onOpenFlows}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3 lg:gap-4">
            <ClientPathStrip client={client} snap={snap} compact={compact} ruijieDualWanLabel={ruijieDualWanShortLabel(ruijie.dualWan)} />

            <RouterInfoSection client={client} snap={snap} />

            <section
              aria-busy={seriesWindow !== tpWindow}
              className="u5-swap u5-m-card p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none"
            >
              <div className="mb-3 flex flex-col gap-2 text-[length:var(--u5-fs-base)] md:flex-row md:flex-wrap md:items-center md:justify-between">
                <span className="shrink-0 whitespace-nowrap text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">
                  {tr("实时与近期吞吐")}
                </span>
                <span className="u5-mono grid grid-cols-2 gap-2 text-[length:var(--u5-fs-sm)] md:flex md:items-center md:gap-4">
                  <span className="whitespace-nowrap text-[var(--rate-up)]">
                    {tr("上行 {0} ({1})", fmtGb(winUpGb), fmtCompactRate(client.txMbps))}
                  </span>
                  <span className="whitespace-nowrap text-right text-[var(--rate-down)] md:text-left">
                    {tr("下行 {0} ({1})", fmtGb(winDownGb), fmtCompactRate(client.rxMbps))}
                  </span>
                </span>
              </div>
              <DualAreaChart
                downSeries={downSeries}
                upSeries={upSeries}
                xLabels={xLabels}
                height={compact ? 124 : 156}
                stretch={hasPersisted}
                timeLabels={pts.map((p) => p.label)}
              />
            </section>

            <ClientAppsAndLogsSection
              tpWindow={auditWindow}
              refreshing={auditWindow !== tpWindow}
              recentDomains={recentDomains}
              recentLogs={recentLogs}
              apNodes={snap.apNodes}
              onModalTabChange={onModalTabChange}
            />
          </div>

          {isRtspCamera(client) && <CameraLiveSection client={client} />}

          <ClientGovernanceSection
            client={client}
            bandLabel={bandLabel}
            policyLabel={policyLabel}
            compact={compact}
            detailPolicySlot={detailPolicySlot}
            onToggleFixedIp={onToggleFixedIp}
            onOpenTimeline={() => onModalTabChange("timeline")}
          />

          {client.mac && (
            <HostServicesCard
              hostKind="device"
              mac={client.mac}
              defaultIp={client.ip}
              compact={compact}
            />
          )}
        </div>
      )}
    </div>
  );
}
