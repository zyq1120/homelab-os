import { useEffect, useState } from "react";
import type { ClientDevice, DeviceKind } from "../../types/network";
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
export function useRuijieStatus(): { clients: ClientDevice[]; wans: RuijieWAN[] } {
  const [state, setState] = useState<{ clients: ClientDevice[]; wans: RuijieWAN[] }>({ clients: [], wans: [] });
  useEffect(() => {
    let alive = true;
    const load = () => {
      httpGet<RuijieStatus>("/api/v1/ruijie/status")
        .then((d) => {
          if (!alive) return;
          setState(d.ok ? { clients: ruijieToClients(d.terminals), wans: d.wans ?? [] } : { clients: [], wans: [] });
        })
        .catch(() => alive && setState({ clients: [], wans: [] }));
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
      band: "wired" as const,
      kind: (t.kind || "iot") as DeviceKind,
      connection: "wired-1g" as const,
      uplinkLabel: t.kind === "router-ap" ? "锐捷下级 · 发射 WiFi" : "锐捷下级 · 经中兴 AP WiFi（归属未知）",
      uplinkNodeId: "ruijie",
      online: true,
      rxMbps: t.downBps / 1e6,
      txMbps: t.upBps / 1e6,
      historyRx: [],
      policy: "direct" as const,
      topApps: [],
      blockedAdsToday: 0,
    }));
}
