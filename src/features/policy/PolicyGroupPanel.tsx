import { useMemo, useState } from "react";
import { tr } from "../../i18n/index.ts";
import type { ClientDevice } from "../../types/network";
import { buildPolicyGroups, type PolicyGroup } from "../../lib/policyGroups";
import { postJSON } from "../../components/tools/toolsApi";

// Common policy groups: one click pins every Ruijie downstream device
// in a class (IoT / cameras / ESP / phones / computers) to the R5C
// line, or back to the Ruijie default exit. State shown is the
// measured policy-route read-back merged into each client row.
export function PolicyGroupPanel({ clients }: { clients: ClientDevice[] }) {
  const groups = useMemo(() => buildPolicyGroups(clients), [clients]);
  const [busy, setBusy] = useState<string>("");
  const [msg, setMsg] = useState("");
  if (groups.length === 0) {
    return (
      <section className="u5-m-card flex flex-col p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none">
        <span className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("策略组")}</span>
        <span className="mt-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{tr("暂无锐捷下级在线设备")}</span>
      </section>
    );
  }

  const apply = async (group: PolicyGroup, enable: boolean) => {
    const target = enable ? tr("走 R5C 网络") : tr("恢复锐捷直连");
    if (!window.confirm(tr("{0} 共 {1} 台，确定{2}？", tr(group.label), group.devices.length, target))) return;
    setBusy(`${group.id}:${enable}`);
    setMsg("");
    try {
      const res = await postJSON<{ total: number; applied: number; skipped: number }>(
        "/api/v1/ruijie/route-r5c-group",
        { group: group.id, enable, devices: group.devices.map((c) => ({ mac: c.mac, ip: c.ip })) },
      );
      setMsg(tr("{0} 已{1}：变更 {2} 台，已是该状态 {3} 台", tr(group.label), target, res.applied, res.skipped));
    } catch {
      setMsg(tr("设置失败，锐捷未确认"));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="u5-m-card flex flex-col p-4 md:border md:border-[var(--u5-hairline)] md:shadow-none">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("策略组")}</span>
        {msg && <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{msg}</span>}
      </div>
      <div className="flex flex-col divide-y divide-[var(--u5-hairline)]">
        {groups.map((g) => (
          <div key={g.id} className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5">
            <span className="text-[length:var(--u5-fs-base)] text-[var(--u5-ink)]">
              {tr(g.label)}
              <span className="u5-mono ml-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {tr("{0} 台 · 走 R5C {1} 台", g.devices.length, g.viaR5c)}
              </span>
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                disabled={busy !== "" || g.viaR5c === g.devices.length}
                onClick={() => void apply(g, true)}
              >
                {busy === `${g.id}:true` ? tr("设置中…") : tr("走 R5C")}
              </button>
              <button
                type="button"
                className="u5-btn u5-btn-ghost"
                disabled={busy !== "" || g.viaR5c === 0}
                onClick={() => void apply(g, false)}
              >
                {busy === `${g.id}:false` ? tr("设置中…") : tr("直连")}
              </button>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
