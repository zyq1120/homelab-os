import { useEffect, useState, type ReactNode } from "react";
import { getJSON, postJSON } from "../tools/toolsApi";
import { HardwareGlyph, zteApGlyphKind } from "../HardwareGlyph";

// Mesh AP settings: per-AP web username/password, one-click factory
// Telnet, and auto-collect toggle. Passwords are write-only from the
// UI (stored 600 on the router, never returned).
interface MeshAP {
  host: string; label: string; model?: string; role: string;
  webUser: string; hasPassword: boolean; telnetOpen: boolean; autoCollect: boolean;
}

function Badge({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span
      className="u5-badge"
      style={{
        background: ok ? "var(--u5-ok-soft)" : "var(--u5-hover)",
        color: ok ? "var(--u5-ok)" : "var(--u5-ink-3)",
      }}
    >
      <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: "currentColor" }} />
      {children}
    </span>
  );
}

export function MeshAPPanel() {
  const [aps, setAps] = useState<MeshAP[] | null>(null);
  const [draft, setDraft] = useState<Record<string, { user: string; pass: string }>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({});

  const load = () => getJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps")
    .then((d) => setAps(d.aps ?? [])).catch(() => setAps([]));
  useEffect(() => { load(); }, []);

  const save = async (ap: MeshAP) => {
    const d = draft[ap.host] ?? { user: ap.webUser, pass: "" };
    setBusy(ap.host + ":save");
    try {
      const r = await postJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps/save",
        { host: ap.host, webUser: d.user, password: d.pass });
      setAps(r.aps ?? []);
      setDraft((m) => ({ ...m, [ap.host]: { user: d.user, pass: "" } }));
      setMsg((m) => ({ ...m, [ap.host]: { ok: true, text: "已保存" } }));
    } catch {
      setMsg((m) => ({ ...m, [ap.host]: { ok: false, text: "保存失败" } }));
    } finally { setBusy(""); }
  };

  const telnet = async (ap: MeshAP) => {
    setBusy(ap.host + ":telnet");
    setMsg((m) => ({ ...m, [ap.host]: { ok: true, text: "正在开启 Telnet…" } }));
    try {
      const r = await postJSON<{ ok: boolean; message: string; aps: MeshAP[] }>(
        "/api/v1/mesh-aps/telnet", { host: ap.host });
      setAps(r.aps ?? []);
      setMsg((m) => ({ ...m, [ap.host]: { ok: r.ok, text: r.message } }));
    } catch {
      setMsg((m) => ({ ...m, [ap.host]: { ok: false, text: "开启失败，先保存密码再试" } }));
    } finally { setBusy(""); }
  };

  const toggleAuto = async (ap: MeshAP) => {
    const r = await postJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps/save",
      { host: ap.host, autoCollect: !ap.autoCollect }).catch(() => null);
    if (r) setAps(r.aps ?? []);
  };

  if (aps === null) {
    return <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">加载中…</div>;
  }
  if (aps.length === 0) {
    return <div className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">未配置 Mesh AP</div>;
  }

  const telnetCount = aps.filter((a) => a.telnetOpen).length;
  const collectCount = aps.filter((a) => a.autoCollect).length;

  return (
    <div className="flex w-full max-w-[960px] flex-col gap-4 lg:gap-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
        <span><strong className="text-[var(--u5-ink)]">{aps.length}</strong> 台 AP</span>
        <span>Telnet 已开 <strong className="text-[var(--u5-ink)]">{telnetCount}</strong></span>
        <span>自动采集 <strong className="text-[var(--u5-ink)]">{collectCount}</strong></span>
      </div>

      {aps.map((ap) => {
        const d = draft[ap.host] ?? { user: ap.webUser, pass: "" };
        const dirty = d.user !== ap.webUser || d.pass !== "";
        const kind = zteApGlyphKind(`${ap.label} ${ap.model ?? ""}`) ?? "mesh-ap";
        const m = msg[ap.host];
        return (
          <section key={ap.host} className="u5-m-card flex flex-col gap-4 p-4 lg:p-5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-14 w-[72px] shrink-0 items-end justify-center">
                <HardwareGlyph kind={kind} size="md" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="u5-sec-title">{ap.label}{ap.model ? ` ${ap.model}` : ""}</span>
                  <span className="u5-badge" style={{ background: "var(--u5-selected)", color: "var(--u5-blue)" }}>
                    {ap.role === "controller" ? "主 AP" : "子 AP"}
                  </span>
                </div>
                <div className="mt-0.5 text-[length:var(--u5-fs-sm)] tabular-nums text-[var(--u5-ink-3)]">{ap.host}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Badge ok={ap.telnetOpen}>Telnet {ap.telnetOpen ? "已开" : "未开"}</Badge>
                <Badge ok={ap.hasPassword}>{ap.hasPassword ? "密码已保存" : "未保存密码"}</Badge>
                <Badge ok={ap.autoCollect}>自动采集{ap.autoCollect ? "开" : "关"}</Badge>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-3)]">管理用户名</span>
                <input className="u5-input" placeholder="用户名" value={d.user} autoComplete="off"
                  onChange={(e) => setDraft((s) => ({ ...s, [ap.host]: { ...d, user: e.target.value } }))} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-3)]">管理密码</span>
                <input className="u5-input" type="password" placeholder={ap.hasPassword ? "留空不改" : "输入管理密码"}
                  value={d.pass} autoComplete="new-password"
                  onChange={(e) => setDraft((s) => ({ ...s, [ap.host]: { ...d, pass: e.target.value } }))} />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="u5-btn u5-btn-secondary"
                disabled={busy !== "" || !dirty} onClick={() => save(ap)}>
                {busy === ap.host + ":save" ? "保存中…" : "保存"}
              </button>
              <button type="button" className="u5-btn u5-btn-primary"
                disabled={busy !== "" || !ap.hasPassword} onClick={() => telnet(ap)}>
                {busy === ap.host + ":telnet" ? "开启中…" : ap.telnetOpen ? "重新开 Telnet" : "一键开 Telnet"}
              </button>
              <button type="button" role="switch" aria-checked={ap.autoCollect}
                className="ml-auto flex items-center gap-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]"
                onClick={() => toggleAuto(ap)}>
                自动采集
                <span aria-hidden className="relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors"
                  style={{ background: ap.autoCollect ? "var(--u5-blue)" : "var(--u5-border)" }}>
                  <span className="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all"
                    style={{ left: ap.autoCollect ? "18px" : "2px" }} />
                </span>
              </button>
            </div>

            {m ? (
              <div role="status" className="text-[length:var(--u5-fs-sm)]"
                style={{ color: m.ok ? "var(--u5-ok)" : "var(--u5-bad)" }}>{m.text}</div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
