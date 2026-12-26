import { tr } from "../../i18n/index.ts";
import { GatewayPanel, GatewayRow, useGatewayData } from "./GatewayTable";

interface DdnsStatus {
  running: boolean; configExists: boolean; port?: string; provider?: string;
  ipv4Enabled: boolean; ipv6Enabled: boolean; domains: string[];
  credentialsConfigured: boolean; notAllowWanAccess: boolean; configured: boolean;
}

const isCgnat = (ip?: string) => {
  const p = (ip ?? "").split(".").map(Number);
  return p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] <= 127;
};

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] px-3.5 py-3 text-center">
      <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{label}</div>
      <div className={`mt-1 truncate text-[length:var(--u5-fs-base)] font-semibold ${tone ?? "text-[var(--u5-ink)]"}`}>{value}</div>
    </div>
  );
}

export function DdnsPanel({ wanIp, ipv6Prefix }: { wanIp?: string; ipv6Prefix?: string }) {
  const { data, status } = useGatewayData<DdnsStatus>("/api/v1/ddns/status");
  const cgnat = isCgnat(wanIp);
  const state = !data ? "" : !data.running ? tr("未运行") : data.configured ? tr("已配置") : tr("运行中，未配置");
  const uiUrl = data?.port ? `http://${window.location.hostname}:${data.port}` : "";
  return (
    <GatewayPanel title="DDNS" status={status}
      action={data && (
        <span className={`u5-badge ${data.configured ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]" : "bg-[var(--u5-subtle)] text-[var(--u5-warn)]"}`}>{state}</span>
      )}>
      {data && (
        <>
          <div className="grid grid-cols-3 gap-2.5 px-4 py-3">
            <Metric label={tr("服务")} value={data.running ? tr("运行中") : tr("未运行")} tone={data.running ? "text-[var(--u5-ok)]" : "text-[var(--u5-bad)]"} />
            <Metric label={tr("域名")} value={data.domains.length ? tr("{0} 个", data.domains.length) : tr("未填写")} tone={data.domains.length ? undefined : "text-[var(--u5-warn)]"} />
            <Metric label={tr("凭据")} value={data.credentialsConfigured ? tr("已配置") : tr("未配置")} tone={data.credentialsConfigured ? undefined : "text-[var(--u5-warn)]"} />
          </div>
          {cgnat && (
            <p role="alert" className="mx-4 mb-3 rounded-[var(--u5-r-panel)] bg-[var(--u5-subtle)] px-3.5 py-2.5 text-[length:var(--u5-fs-sm)] text-[var(--u5-warn)]">
              {tr("当前 WAN IPv4 为运营商 CGNAT，IPv4 DDNS 无法从外网直达；可用 IPv6 DDNS 或 Tailscale。")}
            </p>
          )}
          <div className="divide-y divide-[var(--u5-hairline)] ui-hairline-t">
            <GatewayRow name={tr("域名")} detail={data.domains.length ? data.domains.join(", ") : tr("未填写")}
              value={[data.ipv4Enabled && "IPv4", data.ipv6Enabled && "IPv6"].filter(Boolean).join(" / ") || tr("未启用")} />
            <GatewayRow name={tr("DNS 服务商")} detail={data.provider || "—"}
              value={data.notAllowWanAccess ? tr("禁止 WAN 访问管理页") : undefined} />
            <GatewayRow name={tr("当前 WAN IPv4")} detail={wanIp || "—"} value={cgnat ? "CGNAT" : undefined} />
            <GatewayRow name={tr("IPv6 前缀")} detail={ipv6Prefix || "—"}
              value={ipv6Prefix && !data.ipv6Enabled ? tr("可用 IPv6 DDNS") : undefined} />
            {uiUrl && data.running && (
              <div className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5">
                <span className="text-[length:var(--u5-fs-base)] font-medium text-[var(--u5-ink)]">{tr("配置入口")}</span>
                <a href={uiUrl} target="_blank" rel="noreferrer" className="u5-btn u5-btn-secondary">{tr("打开 ddns-go")}</a>
              </div>
            )}
          </div>
        </>
      )}
    </GatewayPanel>
  );
}
