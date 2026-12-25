import { tr } from "../../i18n/index.ts";
import { useEffect, useState } from "react";
import { fmtCompactRate } from "../../components/v5/UniFiPrimitives";

interface RuijieTerminal {
  name: string;
  ip: string;
  mac: string;
  connectType: string;
  upBps: number;
  downBps: number;
}
interface RuijieWAN {
  id: string;
  label: string;
  upBps: number;
  downBps: number;
}
interface RuijieStatus {
  ok: boolean;
  configured: boolean;
  error?: string;
  terminals: RuijieTerminal[];
  wans: RuijieWAN[];
}

// Downstream Ruijie gateway terminals + dual-WAN rates, collected by the
// agent from the gateway's local eWeb API. Polls every 5s while mounted.
export function RuijiePanel() {
  const [st, setSt] = useState<RuijieStatus | null>(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/v1/ruijie/status", { credentials: "same-origin" })
        .then((r) => r.json())
        .then((d) => alive && setSt(d as RuijieStatus))
        .catch(() => alive && setSt(null));
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (!st || !st.configured) return null;

  const totalUp = st.terminals.reduce((s, t) => s + t.upBps, 0);
  const totalDown = st.terminals.reduce((s, t) => s + t.downBps, 0);

  return (
    <section className="rounded-[var(--u5-r-card,12px)] border border-[var(--u5-border)] bg-[var(--u5-surface)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left"
        aria-expanded={open}
      >
        <span className="font-medium text-[var(--u5-ink)]">{tr("锐捷下级路由")}</span>
        <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
          {st.ok
            ? tr("{0} 台终端", st.terminals.length)
            : tr("采集失败：{0}", st.error ?? "")}
        </span>
        {st.wans.map((w) => (
          <span key={w.id} className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
            {w.label} ↑{fmtCompactRate(w.upBps / 1e6)} ↓{fmtCompactRate(w.downBps / 1e6)}
          </span>
        ))}
        <span className="u5-mono ml-auto text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
          ↑{fmtCompactRate(totalUp / 1e6)} ↓{fmtCompactRate(totalDown / 1e6)}
        </span>
      </button>
      {open && st.ok && (
        <div className="border-t border-[var(--u5-border)]">
          {st.terminals.map((t) => (
            <div
              key={t.mac || t.ip}
              className="flex items-center gap-3 border-b border-[var(--u5-border)] px-4 py-2 last:border-b-0"
            >
              <span className="min-w-0 flex-1 truncate text-[var(--u5-ink)]">{t.name}</span>
              <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">{t.ip}</span>
              <span className="u5-mono w-28 text-right text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
                ↑{fmtCompactRate(t.upBps / 1e6)}
              </span>
              <span className="u5-mono w-28 text-right text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
                ↓{fmtCompactRate(t.downBps / 1e6)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
