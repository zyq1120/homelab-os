import { useEffect, useState } from "react";
import type { ApRadioNode, ClientDevice, DeviceKind } from "../../types/network";
import { httpGet } from "../../lib/http";

export interface RuijieTerminal {
  name: string;
  label: string;
  kind: string;
  vendor?: string;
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
}
export interface RuijieStatus {
  ok: boolean;
  configured: boolean;
  error?: string;
  terminals: RuijieTerminal[];
  wans: Array<{ id: string; label: string; upBps: number; downBps: number }>;
}

// Downstream Ruijie terminals, collected by the agent from the gateway's
// local eWeb API. They merge into the ordinary device list / topology as
// regular terminals whose uplink is the Ruijie node; no special panel.
export interface RuijieWAN { id: string; label: string; upBps: number; downBps: number }
export function useRuijieStatus(): { clients: ClientDevice[]; wans: RuijieWAN[]; terminals: RuijieTerminal[] } {
  const [state, setState] = useState<{ clients: ClientDevice[]; wans: RuijieWAN[]; terminals: RuijieTerminal[] }>({ clients: [], wans: [], terminals: [] });
  useEffect(() => {
    let alive = true;
    const load = () => {
      httpGet<RuijieStatus>("/api/v1/ruijie/status")
        .then((d) => {
          if (!alive) return;
          setState(d.ok ? { clients: ruijieToClients(d.terminals), wans: d.wans ?? [], terminals: d.terminals } : { clients: [], wans: [], terminals: [] });
        })
        .catch(() => alive && setState({ clients: [], wans: [], terminals: [] }));
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return state;
}
export function useRuijieClients(): ClientDevice[] {
  return useRuijieStatus().clients;
}

export function ruijieToClients(terminals: RuijieTerminal[]): ClientDevice[] {
  const apHosts = new Set(terminals.filter((t) => t.apHost).map((t) => t.apHost));
  return terminals
    // The R5C itself appears as a Ruijie LAN terminal (eth2); it is the
    // parent gateway, not a downstream device. Downstream router APs
    // (kind router-ap) stay in the list.
    .filter((t) => !t.name.toLowerCase().includes("istoreos"))
    .map((t) => ({
      id: `ruijie-${t.mac || t.ip}`,
      name: t.label || t.name,
      hostname: t.name,
      model: t.vendor ?? "",
      mac: t.mac,
      ip: t.ip,
      fixedIp: false,
      localDns: "",
      zone: "iot" as const,
      band: (t.apLabel && (t.band === "2.4g" || t.band === "5g") ? t.band : "wired") as "wired" | "2.4g" | "5g",
      ssid: t.ssid || undefined,
      signalDbm: t.rssi && Number(t.rssi) < 0 ? Number(t.rssi) : undefined,
      linkSpeedMbps: t.linkMbps && t.linkMbps > 0 ? t.linkMbps : undefined,
      kind: (t.kind || "iot") as DeviceKind,
      connection: (t.apLabel ? (t.band === "5g" ? "wifi-7" : "wifi-6") : "wired-1g") as "wired-1g" | "wifi-6" | "wifi-7",
      uplinkLabel:
        t.kind === "router-ap"
          ? "锐捷下级 · 发射 WiFi"
          : t.apLabel
            ? `锐捷下级 · 经${t.apLabel} ${t.band === "5g" ? "5G" : "2.4G"}${t.rssi ? ` ${t.rssi} dBm` : ""}`
            : "锐捷下级 · 经中兴 AP WiFi（归属未知）",
      uplinkNodeId: t.apLabel ? ZTE_AP_NODE_ID : t.kind === "router-ap" && apHosts.has(t.ip) ? `${ZTE_AP_NODE_ID}-self` : "ruijie",
      online: true,
      rxMbps: t.downBps / 1e6,
      txMbps: t.upBps / 1e6,
      historyRx: [],
      policy: "direct" as const,
      topApps: [],
      blockedAdsToday: 0,
    }));
}

export const ZTE_AP_NODE_ID = "zte-e2633-ap";

// The attributed ZTE Mesh AP is a real topology level between the Ruijie
// gateway and its stations; synthesize its AP node from the attribution
// data so stations hang under it instead of directly under Ruijie.
export function withZteApNode(apNodes: ApRadioNode[], terminals: RuijieTerminal[]): ApRadioNode[] {
  const attributed = terminals.filter((t) => t.apLabel);
  if (attributed.length === 0 || apNodes.some((a) => a.id === ZTE_AP_NODE_ID)) return apNodes;
  const host = attributed.find((t) => t.apHost)?.apHost ?? "";
  const apSelf = terminals.find((t) => t.kind === "router-ap" && host && t.ip === host);
  const node: ApRadioNode = {
    id: ZTE_AP_NODE_ID,
    name: attributed[0].apLabel ?? "ZTE AP",
    model: "ZTE Mesh",
    location: host,
    ip: host,
    mac: apSelf?.mac ?? "",
    backhaul: "mesh",
    channel5g: "",
    channel24g: "",
    clients5g: attributed.filter((t) => t.band === "5g").length,
    clients24g: attributed.filter((t) => t.band === "2.4g").length,
    clientsIot: 0,
    clientsWired: 0,
    online: true,
  };
  return [...apNodes, node];
}
