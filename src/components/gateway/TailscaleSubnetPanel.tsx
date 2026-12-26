import type { NetworkSnapshot } from "../../types/network";
import { mergeRuijieClients, useRuijieStatus } from "../../features/clients/ruijie";
import { DeviceIcon } from "../DeviceIcon";

// Tailscale subnet-router view: this node's Tailscale IP, the routes it
// actually advertises (from `tailscale status` AllowedIPs, host routes
// excluded), and every known device in the home subnets (gateway LAN +
// downstream Ruijie LAN), deduped by MAC. Subnets are derived from the
// device IPs themselves; nothing is hardcoded.
function subnetOf(ip: string): string {
  const p = ip.split(".");
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : "其他";
}
const ipNum = (ip: string) => ip.split(".").reduce((a, p) => a * 256 + (Number(p) || 0), 0);

export function TailscaleSubnetPanel({ snap }: { snap: NetworkSnapshot }) {
  const ruijie = useRuijieStatus();
  const devices = mergeRuijieClients(snap.clients, ruijie.clients)
    .filter((c) => /^\d+\.\d+\.\d+\.\d+$/.test(c.ip))
    .sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
  const groups = new Map<string, typeof devices>();
  for (const d of devices) {
    const s = subnetOf(d.ip);
    groups.set(s, [...(groups.get(s) ?? []), d]);
  }
  const ts = snap.tailscale;
  const routes = ts.advertisedRoutes ?? [];

  return (
    <div className="flex w-full max-w-[960px] flex-col gap-4 lg:gap-6">
      <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
        <div className="flex items-center justify-between">
          <span className="u5-sec-title">Tailscale 子网路由</span>
          <span className={`u5-badge ${ts.online ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]" : "bg-[var(--u5-subtle)] text-[var(--u5-ink-3)]"}`}>
            {ts.online ? "在线" : "离线"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-x-8 gap-y-3 py-1 text-[length:var(--u5-fs-sm)] sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">本机 Tailscale IP</span>
            <span className="u5-mono truncate text-right font-medium text-[var(--u5-ink)]">{ts.ip || "—"}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">宣告子网</span>
            <span className="u5-mono truncate text-right font-medium text-[var(--u5-ink)]">
              {routes.length > 0 ? routes.join("、") : "未宣告"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">Tailscale 版本</span>
            <span className="u5-mono truncate text-right text-[var(--u5-ink)]">{ts.version || "—"}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">直连 / 中继节点</span>
            <span className="u5-mono whitespace-nowrap text-[var(--u5-ink)]">{ts.directPeers ?? "—"} / {ts.relayPeers ?? "—"} 台</span>
          </div>
        </div>
        {routes.length === 0 && ts.online ? (
          <p className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
            当前未宣告子网路由，Tailnet 设备只能访问本机；下方为家庭子网已知设备。
          </p>
        ) : null}
      </section>

      {[...groups.entries()].map(([subnet, list]) => (
        <section key={subnet} className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
          <div className="flex items-baseline justify-between gap-2">
            <span className="u5-sec-title u5-mono">{subnet}</span>
            <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
              {list.filter((d) => d.online).length} / {list.length} 台在线
            </span>
          </div>
          <div className="flex flex-col">
            {list.map((d) => (
              <div key={d.id} className="flex items-center gap-3 border-b border-[var(--u5-hairline)] py-2 text-[length:var(--u5-fs-sm)] last:border-0">
                <DeviceIcon mac={d.mac} ip={d.ip} name={d.alias || d.name} size={26} />
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--u5-ink)]">{d.alias || d.name || d.hostname || "未知设备"}</span>
                <span className="u5-mono shrink-0 text-[var(--u5-ink-2)]">{d.ip}</span>
                <span className="u5-mono hidden shrink-0 text-[var(--u5-ink-3)] sm:inline">{d.mac || "—"}</span>
                <span className={`shrink-0 ${d.online ? "text-[var(--u5-ok)]" : "text-[var(--u5-ink-3)]"}`}>
                  {d.online ? "在线" : "离线"}
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
      {devices.length === 0 ? (
        <p className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">暂无已知设备数据</p>
      ) : null}
    </div>
  );
}
