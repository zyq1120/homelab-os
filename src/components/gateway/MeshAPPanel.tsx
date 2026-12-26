import { useEffect, useState } from "react";
import { getJSON, postJSON } from "../tools/toolsApi";

// Mesh AP settings: per-AP web username/password, one-click factory
// Telnet, and auto-collect toggle. Passwords are write-only from the
// UI (stored 600 on the router, never returned).
interface MeshAP {
  host: string; label: string; model?: string; role: string;
  webUser: string; hasPassword: boolean; telnetOpen: boolean; autoCollect: boolean;
}

export function MeshAPPanel() {
  const [aps, setAps] = useState<MeshAP[]>([]);
  const [draft, setDraft] = useState<Record<string, { user: string; pass: string }>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<Record<string, string>>({});

  const load = () => getJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps")
    .then((d) => setAps(d.aps ?? [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const save = async (ap: MeshAP) => {
    const d = draft[ap.host] ?? { user: ap.webUser, pass: "" };
    setBusy(ap.host + ":save");
    try {
      const r = await postJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps/save",
        { host: ap.host, webUser: d.user, password: d.pass });
      setAps(r.aps ?? []);
      setDraft((m) => ({ ...m, [ap.host]: { user: d.user, pass: "" } }));
      setMsg((m) => ({ ...m, [ap.host]: "已保存" }));
    } catch (e) {
      setMsg((m) => ({ ...m, [ap.host]: "保存失败" }));
    } finally { setBusy(""); }
  };

  const telnet = async (ap: MeshAP) => {
    setBusy(ap.host + ":telnet");
    setMsg((m) => ({ ...m, [ap.host]: "正在开启 Telnet…" }));
    try {
      const r = await postJSON<{ ok: boolean; message: string; aps: MeshAP[] }>(
        "/api/v1/mesh-aps/telnet", { host: ap.host });
      setAps(r.aps ?? []);
      setMsg((m) => ({ ...m, [ap.host]: r.message }));
    } catch {
      setMsg((m) => ({ ...m, [ap.host]: "开启失败，先保存密码再试" }));
    } finally { setBusy(""); }
  };

  const toggleAuto = async (ap: MeshAP) => {
    const r = await postJSON<{ aps: MeshAP[] }>("/api/v1/mesh-aps/save",
      { host: ap.host, autoCollect: !ap.autoCollect }).catch(() => null);
    if (r) setAps(r.aps ?? []);
  };

  return (
    <div className="flex w-full max-w-[960px] flex-col gap-4 lg:gap-6">
      {aps.map((ap) => {
        const d = draft[ap.host] ?? { user: ap.webUser, pass: "" };
        return (
          <section key={ap.host} className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="u5-sec-title">{ap.label} {ap.model ?? ""} · {ap.host}</span>
              <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {ap.role === "controller" ? "主 AP" : "子 AP"} · Telnet {ap.telnetOpen ? "已开" : "未开"}
                {ap.hasPassword ? " · 密码已保存" : " · 未保存密码"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input className="u5-input" placeholder="用户名" value={d.user}
                onChange={(e) => setDraft((m) => ({ ...m, [ap.host]: { ...d, user: e.target.value } }))} />
              <input className="u5-input" type="password" placeholder={ap.hasPassword ? "密码（留空不改）" : "管理密码"}
                value={d.pass} autoComplete="new-password"
                onChange={(e) => setDraft((m) => ({ ...m, [ap.host]: { ...d, pass: e.target.value } }))} />
              <button type="button" className="u5-btn u5-btn-secondary"
                disabled={busy !== ""} onClick={() => save(ap)}>保存</button>
              <button type="button" className="u5-btn u5-btn-primary"
                disabled={busy !== "" || !ap.hasPassword} onClick={() => telnet(ap)}>
                {busy === ap.host + ":telnet" ? "开启中…" : "一键开 Telnet"}</button>
              <label className="flex items-center gap-2 text-[length:var(--u5-fs-sm)]">
                <input type="checkbox" checked={ap.autoCollect} onChange={() => toggleAuto(ap)} />
                自动采集
              </label>
            </div>
            {msg[ap.host] ? <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{msg[ap.host]}</span> : null}
          </section>
        );
      })}
      {aps.length === 0 ? <span className="text-[var(--u5-ink-3)]">未配置 Mesh AP</span> : null}
    </div>
  );
}
