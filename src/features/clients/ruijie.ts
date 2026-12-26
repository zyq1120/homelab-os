import { tr } from "../../i18n/index.ts";
import { useEffect, useState } from "react";
import type { ApRadioNode, ClientDevice, DeviceKind } from "../../types/network";
import { httpGet } from "../../lib/http";
import { friendlyDeviceName, splitDeviceLabel } from "../../lib/deviceName";
import { isIoTDevice } from "../../lib/iotDevice";

export interface RuijieTerminal {
  name: string;
  label: string;
  kind: string;
  vendor?: string;
  confidence?: string;
  evidence?: string;
  ip: string;
  mac: string;
  connectType: string;
  port?: string;
  ssid?: string;
  rssi?: string;
  apLabel?: string;
  apHost?: string;
  band?: string;
  linkMbps?: number;
  upBps: number;
  downBps: number;
  routeViaR5c?: boolean;
}
export interface RuijieMllbInterface { id: string; master: boolean; weight: number }
export interface RuijieMllb {
  mode: string;
  enable: boolean;
  policy?: string;
  activeIntf?: string;
  interfaces: RuijieMllbInterface[];
}
export interface RuijieDualWan { ipv4?: RuijieMllb; ipv6?: RuijieMllb }
export interface RuijieStatus {
  ok: boolean;
  configured: boolean;
  error?: string;
  terminals: RuijieTerminal[];
  wans: RuijieWAN[];
  ports?: RuijiePort[];
  meshAps?: MeshAP[];
  dualWan?: RuijieDualWan;
}

export interface MeshAP {
  id: string;
  host: string;
  mac?: string;
  label: string;
  model?: string;
  parentHost: string;
  note?: string;
  source: string;
  online: boolean;
}

// Downstream Ruijie terminals, collected by the agent from the gateway's
// local eWeb API. They merge into the ordinary device list / topology as
// regular terminals whose uplink is the Ruijie node; no special panel.
export interface RuijieWAN { id: string; label: string; ip?: string; status?: string; speedMbps?: number; duplex?: string; upBps: number; downBps: number }
export interface RuijiePort { name: string; panelName: string; ip?: string; status: string; speedMbps?: number; duplex?: string }
export interface RuijieState { clients: ClientDevice[]; wans: RuijieWAN[]; terminals: RuijieTerminal[]; meshAps: MeshAP[]; ports: RuijiePort[]; dualWan: RuijieDualWan | null }
const RUIJIE_EMPTY: RuijieState = { clients: [], wans: [], terminals: [], meshAps: [], ports: [], dualWan: null };
// Shared singleton poller: many panels mount this hook at once; per-instance
// 1s polling stacked 6+ pending /ruijie/status requests and starved chunk
// loads on module switches. One in-flight request, timeout + backoff,
// last good state kept on failure.
let ruijieState: RuijieState = RUIJIE_EMPTY;
const ruijieListeners = new Set<(s: RuijieState) => void>();
let ruijieTimer: ReturnType<typeof setTimeout> | null = null;
let ruijieInFlight = false;
let ruijieFailures = 0;
function ruijiePoll() {
  if (ruijieInFlight || ruijieListeners.size === 0) return;
  ruijieInFlight = true;
  httpGet<RuijieStatus>("/api/v1/ruijie/status", { timeoutMs: 4000 })
    .then((d) => {
      ruijieFailures = 0;
      if (d.ok) {
        ruijieState = { clients: ruijieToClients(d.terminals, d.meshAps ?? []), wans: d.wans ?? [], terminals: d.terminals, meshAps: d.meshAps ?? [], ports: d.ports ?? [], dualWan: d.dualWan ?? null };
        ruijieListeners.forEach((fn) => fn(ruijieState));
      }
    })
    .catch(() => { ruijieFailures = Math.min(ruijieFailures + 1, 4); })
    .finally(() => {
      ruijieInFlight = false;
      if (ruijieListeners.size > 0) {
        ruijieTimer = setTimeout(ruijiePoll, ruijieFailures ? 1000 * 2 ** ruijieFailures : 1000);
      }
    });
}
export function useRuijieStatus(): RuijieState {
  const [state, setState] = useState<RuijieState>(ruijieState);
  useEffect(() => {
    ruijieListeners.add(setState);
    if (!ruijieInFlight && !ruijieTimer) ruijiePoll();
    else if (ruijieState !== RUIJIE_EMPTY) setState(ruijieState);
    return () => {
      ruijieListeners.delete(setState);
      if (ruijieListeners.size === 0 && ruijieTimer) { clearTimeout(ruijieTimer); ruijieTimer = null; }
    };
  }, []);
  return state;
}
export function useRuijieClients(): ClientDevice[] {
  return useRuijieStatus().clients;
}

// Dual-WAN labels derive only from the measured eWeb mllb/mllb6 state
// the agent collects (mode master = primary/backup, weight = load
// balance). Missing measurement reads as uncollected, never a guessed
// mode — the gateway was switched from 1:1 balance to primary/backup
// while the UI still claimed balance, which is why this is dynamic.
const ruijieIntfLabel = (id: string) => (id === "wan" ? tr("移动 WAN") : id === "wan1" ? "WAN1" : id);
const ruijieWeights = (m: RuijieMllb) =>
  ["wan", "wan1"].map((id) => m.interfaces.find((i) => i.id === id)?.weight ?? "—").join(":");

export function ruijieMllbLabel(m?: RuijieMllb | null): string {
  if (!m?.mode) return tr("模式未采集");
  if (m.mode === "master") {
    const main = m.interfaces.find((i) => i.master);
    const backup = m.interfaces.find((i) => !i.master);
    const base = main && backup
      ? tr("主备（{0} 主 · {1} 备）", ruijieIntfLabel(main.id), ruijieIntfLabel(backup.id))
      : tr("主备");
    return m.activeIntf ? `${base} · ${tr("当前出口 {0}", ruijieIntfLabel(m.activeIntf))}` : base;
  }
  if (m.mode === "weight") return tr("负载均衡 {0}", ruijieWeights(m));
  return m.mode;
}

export function ruijieDualWanShortLabel(dualWan?: RuijieDualWan | null): string {
  const m = dualWan?.ipv4;
  if (!m?.mode) return tr("双 WAN 模式未采集");
  if (m.mode === "master") return tr("双 WAN 主备");
  if (m.mode === "weight") return tr("双 WAN 负载均衡 {0}", ruijieWeights(m));
  return `${tr("双 WAN")} ${m.mode}`;
}

export function ruijieDualWanMetric(dualWan?: RuijieDualWan | null): { label: string; value: string; sub?: string } {
  const m = dualWan?.ipv4;
  if (!m?.mode) return { label: tr("双 WAN 模式"), value: "—", sub: tr("未采集") };
  if (m.mode === "master") {
    const main = m.interfaces.find((i) => i.master);
    const backup = m.interfaces.find((i) => !i.master);
    return {
      label: tr("双 WAN 模式"),
      value: tr("主备"),
      sub: main && backup ? `${ruijieIntfLabel(main.id)} ${tr("主")} · ${ruijieIntfLabel(backup.id)} ${tr("备")}` : undefined,
    };
  }
  if (m.mode === "weight") {
    return {
      label: tr("负载均衡"),
      value: ruijieWeights(m).replace(":", " : "),
      sub: m.policy === "sip" ? tr("源 IP 分流") : m.policy === "sdip" ? tr("源/目的 IP 分流") : m.policy,
    };
  }
  return { label: tr("双 WAN 模式"), value: m.mode };
}

export function ruijieToClients(terminals: RuijieTerminal[], meshAps: MeshAP[] = []): ClientDevice[] {
  const apHosts = new Set(terminals.filter((t) => t.apHost).map((t) => t.apHost));
  // Operator-confirmed Mesh sub-APs, matched by MAC first (IPs drift).
  const meshChildOf = (t: RuijieTerminal) =>
    meshAps.find((m) => (m.mac && t.mac && m.mac.toLowerCase() === t.mac.toLowerCase()) || m.host === t.ip);
  return terminals
    // The R5C itself appears as a Ruijie LAN terminal (eth2); it is the
    // parent gateway, not a downstream device. Downstream router APs
    // (kind router-ap) stay in the list.
    .filter((t) => !t.name.toLowerCase().includes("istoreos"))
    .map((t) => {
      const meshChild = meshChildOf(t);
      return {
      id: `ruijie-${t.mac || t.ip}`,
      name: friendlyDeviceName(t.label || t.name) || t.name,
      hostname: splitDeviceLabel(t.label || "").raw || t.name,
      model: meshChild?.model || (t.kind === "router-ap" && apHosts.has(t.ip) ? "ZXHN E2633" : ""),
      classification: t.label || t.vendor || undefined,
      confidence: t.confidence,
      evidence: t.evidence,
      mac: t.mac,
      ip: t.ip,
      fixedIp: false,
      routeViaR5c: Boolean(t.routeViaR5c),
      localDns: "",
      zone: (isIoTDevice({ kind: (t.kind || "iot") as DeviceKind, band: "wired" }) ? "iot" : "internal") as "iot" | "internal",
      band: (t.apLabel && (t.band === "2.4g" || t.band === "5g") ? t.band : "wired") as "wired" | "2.4g" | "5g",
      ssid: t.ssid || undefined,
      signalDbm: t.rssi && Number(t.rssi) < 0 ? Number(t.rssi) : undefined,
      linkSpeedMbps: t.linkMbps && t.linkMbps > 0 ? t.linkMbps : undefined,
      kind: (t.kind || "iot") as DeviceKind,
      connection: (t.apLabel ? (t.band === "5g" ? "wifi-7" : "wifi-6") : "wired-1g") as "wired-1g" | "wifi-6" | "wifi-7",
      uplinkLabel: meshChild
        ? `锐捷下级 · Mesh 子 AP（经主 AP ${meshChild.parentHost}）· 发射 WiFi`
        : t.kind === "router-ap"
          ? apHosts.has(t.ip)
            ? "锐捷下级 · Mesh 主 AP · 发射 WiFi"
            : "锐捷下级 · 中兴 AP · 发射 WiFi（终端归属未采集）"
          : t.apLabel
            ? `锐捷下级 · 经${t.apLabel}${t.band === "5g" ? " 5G" : t.band === "2.4g" ? " 2.4G" : ""}${t.rssi ? ` ${t.rssi} dBm` : ""}`
            : "锐捷下级 · 经中兴 AP WiFi（归属未知）",
      // Stations attributed to a sub-AP (apHost = sub-AP IP) hang under
      // that sub-AP node, not the main AP node.
      uplinkNodeId: meshChild
        ? `${meshChild.id}-self`
        : t.apLabel
          ? (meshAps.find((m) => m.host === t.apHost)?.id ?? ZTE_AP_NODE_ID)
          : t.kind === "router-ap" && apHosts.has(t.ip)
            ? `${ZTE_AP_NODE_ID}-self`
            : "ruijie",
      online: true,
      rxMbps: t.downBps / 1e6,
      txMbps: t.upBps / 1e6,
      historyRx: [],
      policy: "direct" as const,
      topApps: [],
      blockedAdsToday: 0,
      };
    });
}

// The agent already folds Ruijie terminals into telemetry clients
// (mergeRuijieTerminals server-side), so appending ruijieClients to
// snap.clients shows every downstream device twice. Merge by MAC instead:
// keep the server row (classification, history, totals) and overlay the
// Ruijie-side attribution the server row lacks (AP uplink node/label,
// measured band/RSSI/link). Ruijie-only rows are appended as-is.
export function mergeRuijieClients(base: ClientDevice[], ruijie: ClientDevice[]): ClientDevice[] {
  if (ruijie.length === 0) return base;
  const byMac = new Map<string, ClientDevice>();
  for (const c of ruijie) {
    const mac = (c.mac || "").trim().toUpperCase();
    if (mac) byMac.set(mac, c);
  }
  const seen = new Set<string>();
  const merged = base.map((c) => {
    const mac = (c.mac || "").trim().toUpperCase();
    const r = mac ? byMac.get(mac) : undefined;
    if (!r) return c;
    seen.add(mac);
    return {
      ...c,
      ip: r.ip || c.ip,
      band: r.band && r.band !== "wired" ? r.band : c.band,
      ssid: r.ssid ?? c.ssid,
      signalDbm: r.signalDbm ?? c.signalDbm,
      linkSpeedMbps: r.linkSpeedMbps ?? c.linkSpeedMbps,
      connection: r.uplinkNodeId && r.uplinkNodeId !== "ruijie" ? r.connection : c.connection,
      uplinkLabel: r.uplinkLabel ?? c.uplinkLabel,
      uplinkNodeId: r.uplinkNodeId ?? c.uplinkNodeId,
      online: c.online || r.online,
      routeViaR5c: r.routeViaR5c ?? c.routeViaR5c,
      rxMbps: r.rxMbps ?? c.rxMbps,
      txMbps: r.txMbps ?? c.txMbps,
    };
  });
  for (const r of ruijie) {
    const mac = (r.mac || "").trim().toUpperCase();
    if (!mac || !seen.has(mac)) merged.push(r);
  }
  return merged;
}

export const ZTE_AP_NODE_ID = "zte-e2633-ap";

// The attributed ZTE Mesh AP is a real topology level between the Ruijie
// gateway and its stations; synthesize its AP node from the attribution
// data so stations hang under it instead of directly under Ruijie.
export function withZteApNode(apNodes: ApRadioNode[], terminals: RuijieTerminal[], meshAps: MeshAP[] = []): ApRadioNode[] {
  const attributed = terminals.filter((t) => t.apLabel);
  if (attributed.length === 0) return apNodes;
  const existingMain = apNodes.find((a) => a.id === ZTE_AP_NODE_ID);
  // Main AP host: the sub-APs' parent, else an attributed host that is
  // not itself a sub-AP. attributed[0] may be a sub-AP station.
  const subHosts = new Set(meshAps.map((m) => m.host));
  const host =
    meshAps[0]?.parentHost ??
    attributed.find((t) => t.apHost && !subHosts.has(t.apHost))?.apHost ??
    "";
  const mainStations = attributed.filter((t) => t.apHost === host);
  const apSelf = terminals.find((t) => t.kind === "router-ap" && host && t.ip === host);
  const node: ApRadioNode = {
    id: ZTE_AP_NODE_ID,
    name: mainStations[0]?.apLabel ?? "中兴 E2633 AP",
    model: "ZTE Mesh",
    location: host,
    ip: host,
    mac: apSelf?.mac ?? "",
    backhaul: "mesh",
    channel5g: "",
    channel24g: "",
    clients5g: mainStations.filter((t) => t.band === "5g").length,
    clients24g: mainStations.filter((t) => t.band === "2.4g").length,
    clientsIot: 0,
    clientsWired: 0,
    online: true,
  };
  // Mesh sub-APs behind the main AP. Their stations come from the main
  // AP's Mesh topology + bridge FDB (apHost = sub-AP IP); band/RSSI are
  // not exposed for them, so counts go to clientsIot (unknown band).
  const children: ApRadioNode[] = meshAps.map((m) => {
    const stations = attributed.filter((t) => t.apHost === m.host);
    return {
      id: m.id,
      name: m.label,
      model: m.model ? `${m.model} Mesh` : "ZTE Mesh",
      location: `${m.host} · Mesh 回程 · ${stations.length} 台终端${m.online ? "" : " · 当前无响应"}`,
      ip: m.host,
      mac: m.mac ?? "",
      backhaul: "mesh" as const,
      channel5g: "",
      channel24g: "",
      clients5g: stations.filter((t) => t.band === "5g").length,
      clients24g: stations.filter((t) => t.band === "2.4g").length,
      clientsIot: stations.filter((t) => t.band !== "5g" && t.band !== "2.4g").length,
      clientsWired: 0,
      online: m.online,
      parentId: ZTE_AP_NODE_ID,
    };
  });
  const missingChildren = children.filter((c) => !apNodes.some((a) => a.id === c.id));
  return existingMain ? [...apNodes, ...missingChildren] : [...apNodes, node, ...children];
}
