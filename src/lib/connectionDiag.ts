import { httpGet } from "./http";

export type DiagStatus = "ok" | "checking" | "fail" | "unknown";
export interface DiagSegment { id: string; label: string; status: DiagStatus; lastSuccessAt: number | null; reason: string }
export interface DiagState { checking: boolean; segments: DiagSegment[] }

const LABELS = ["浏览器 → HomeLab", "HomeLab → 主路由遥测", "主路由 → 锐捷下级路由"];
const KEY = "hl-diag-last-success";
function loadLast(): (number | null)[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return [0,1,2].map(i => typeof v[i] === "number" ? v[i] : null); } catch { return [null,null,null]; }
}
let state: DiagState = { checking: false, segments: LABELS.map((label, i) => ({ id: String(i), label, status: "unknown" as DiagStatus, lastSuccessAt: loadLast()[i], reason: "尚未检测" })) };
const listeners = new Set<(s: DiagState) => void>();
let inFlight: Promise<void> | null = null;
function emit() { listeners.forEach(f => f(state)); }
function setSeg(i: number, status: DiagStatus, reason: string) {
  const seg = { ...state.segments[i], status, reason, lastSuccessAt: status === "ok" ? Date.now() : state.segments[i].lastSuccessAt };
  state = { ...state, segments: state.segments.map((s, j) => j === i ? seg : s) };
  try { localStorage.setItem(KEY, JSON.stringify(state.segments.map(s => s.lastSuccessAt))); } catch {}
  emit();
}
const reasonOf = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/timeout|abort/i.test(m)) return "请求超时（5 秒）";
  if (/failed to fetch|network|refused/i.test(m)) return "请求未成功（连接被拒或网络中断），不能据此断定主路由离线";
  return m.slice(0, 80);
};
export function subscribeDiag(fn: (s: DiagState) => void) { listeners.add(fn); fn(state); return () => { listeners.delete(fn); }; }
export function runDiag(): Promise<void> {
  if (inFlight) return inFlight; // single in-flight probe
  state = { ...state, checking: true }; emit();
  inFlight = (async () => {
    [0,1,2].forEach(i => setSeg(i, "checking", "检测中…"));
    try { await httpGet("/api/v1/health", { timeoutMs: 5000 }); setSeg(0, "ok", "健康接口响应正常"); }
    catch (e) { setSeg(0, "fail", reasonOf(e)); setSeg(1, "unknown", "缺少观测：HomeLab 接口未响应，无法区分遥测段"); setSeg(2, "unknown", "缺少观测：HomeLab 接口未响应，无法区分锐捷段"); return; }
    try { await httpGet("/api/v1/telemetry?compact=1", { timeoutMs: 5000 }); setSeg(1, "ok", "遥测接口响应正常"); }
    catch (e) { setSeg(1, "fail", reasonOf(e)); }
    try {
      const d = await httpGet<{ ok: boolean; configured: boolean; error?: string }>("/api/v1/ruijie/status", { timeoutMs: 5000 });
      if (!d.configured) setSeg(2, "unknown", "缺少观测：锐捷采集未配置");
      else if (d.ok) setSeg(2, "ok", "锐捷本地 eWeb 采集正常");
      else setSeg(2, "fail", d.error || "锐捷采集返回失败");
    } catch (e) { setSeg(2, "fail", reasonOf(e)); }
  })().finally(() => { state = { ...state, checking: false }; inFlight = null; emit(); });
  return inFlight;
}
export function goDiag() { try { sessionStorage.setItem("hl-diag-focus", "1"); } catch {} window.location.href = "/settings?tab=info"; }
