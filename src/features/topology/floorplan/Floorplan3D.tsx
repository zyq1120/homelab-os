import { tr } from "../../../i18n/index.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FloorplanFloor, RoomDef } from "./floorplanCalc";

export interface Floorplan3DDot {
  id: string;
  label: string;
  floorId: string;
  x: number;
  y: number;
  confidence: "high" | "medium" | "low";
  /** Serving AP host, for the signal link line. */
  apHost?: string;
  rssiDbm?: number;
}

interface TrailPoint { floorId: string; x: number; y: number; t: number }

const TINT: Record<string, string> = {
  living: "#dbeafe", bedroom: "#e2e8f0", wet: "#cffafe", balcony: "#dcfce7", hall: "#fef3c7",
};
const CONF: Record<string, string> = { high: "#16a34a", medium: "#d97706", low: "#9ca3af" };
const FLOOR_H = 3000; // mm storey height (schematic)
const TRAIL_KEY = "hl-fp3d-trails-v1";
const TRAIL_MAX = 40;

type Pt = [number, number];
type Proj = (x: number, y: number, z: number) => Pt;

function bbox(room: RoomDef) {
  const xs = room.poly.map((p) => p[0]), ys = room.poly.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Schematic furniture boxes per room kind: [x,y,w,d,h,color] in room-local fractions. */
function furniture(room: RoomDef): Array<[number, number, number, number, number, string]> {
  const b = bbox(room);
  const W = b.x1 - b.x0, D = b.y1 - b.y0;
  const at = (fx: number, fy: number, fw: number, fd: number, h: number, c: string): [number, number, number, number, number, string] =>
    [b.x0 + fx * W, b.y0 + fy * D, fw * W, fd * D, h, c];
  const name = room.name;
  if (name.includes("楼梯")) {
    // ascending steps along the room depth
    return Array.from({ length: 7 }, (_, i) =>
      at(0.12, 0.06 + i * 0.125, 0.76, 0.125, 220 + i * 300, i % 2 ? "#d6c7a8" : "#e3d5b8"));
  }
  if (name.includes("厨房")) return [
    at(0.04, 0.03, 0.92, 0.2, 900, "#b8c4ce"), // counter
    at(0.04, 0.3, 0.18, 0.24, 1800, "#94a3b8"), // fridge
    at(0.55, 0.55, 0.36, 0.3, 760, "#d8c3a5"), // table
  ];
  if (name.includes("卫生间")) return [
    at(0.05, 0.05, 0.62, 0.34, 620, "#e8f4f8"), // tub
    at(0.78, 0.06, 0.18, 0.26, 760, "#f1f5f9"), // basin
    at(0.78, 0.55, 0.18, 0.3, 460, "#f1f5f9"), // toilet
  ];
  if (room.tint === "living") return [
    at(0.18, 0.04, 0.64, 0.07, 1250, "#475569"), // TV panel
    at(0.14, 0.62, 0.72, 0.2, 820, "#7d9bb3"), // sofa
    at(0.34, 0.4, 0.32, 0.14, 430, "#c9b18c"), // coffee table
    at(0.88, 0.6, 0.09, 0.24, 700, "#8fa9bd"), // side chair
  ];
  if (room.tint === "bedroom") return [
    at(0.06, 0.08, 0.52, 0.62, 560, "#a8bdd0"), // bed
    at(0.06, 0.08, 0.52, 0.16, 720, "#e6edf3"), // pillow end
    at(0.82, 0.05, 0.15, 0.7, 2100, "#b49b78"), // wardrobe
    at(0.64, 0.78, 0.3, 0.16, 760, "#c9b18c"), // desk
  ];
  return [at(0.3, 0.35, 0.4, 0.3, 700, "#cbd5e1")];
}

function loadTrails(): Record<string, TrailPoint[]> {
  try {
    const raw = localStorage.getItem(TRAIL_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

/**
 * Isometric 3D stack of all floors with adjustable wall height, schematic
 * doors/windows and furniture, AP signal clouds, and per-terminal trails of
 * the inferred position over time (session history, stored locally).
 * Drag horizontally to rotate, vertically to tilt.
 */
export function Floorplan3D({
  floors, dots, selectedFloorId, onSelectFloor,
}: {
  floors: FloorplanFloor[];
  dots: Floorplan3DDot[];
  selectedFloorId: string;
  onSelectFloor: (id: string) => void;
}) {
  const [az, setAz] = useState(-32);
  const [el, setEl] = useState(0.62); // elevation factor
  const [gap, setGap] = useState(1400);
  const [wallH, setWallH] = useState(1500);
  const [showOpenings, setShowOpenings] = useState(true);
  const [showFurniture, setShowFurniture] = useState(true);
  const [showCloud, setShowCloud] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const drag = useRef<{ x: number; y: number; az: number; el: number } | null>(null);
  const [trails, setTrails] = useState<Record<string, TrailPoint[]>>(loadTrails);

  // Record inferred-position history per terminal (only when it moves).
  useEffect(() => {
    if (dots.length === 0) return;
    setTrails((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const d of dots) {
        const hist = next[d.id] ?? [];
        const last = hist[hist.length - 1];
        if (!last || last.floorId !== d.floorId || Math.hypot(last.x - d.x, last.y - d.y) > 250) {
          next[d.id] = [...hist, { floorId: d.floorId, x: d.x, y: d.y, t: Date.now() }].slice(-TRAIL_MAX);
          changed = true;
        }
      }
      if (!changed) return prev;
      try { localStorage.setItem(TRAIL_KEY, JSON.stringify(next)); } catch { /* full/blocked */ }
      return next;
    });
  }, [dots]);

  const W = Math.max(...floors.map((f) => f.widthMm));
  const H = Math.max(...floors.map((f) => f.heightMm));
  const totalZ = floors.length * FLOOR_H + (floors.length - 1) * gap;
  const floorZ = (fi: number) => fi * (FLOOR_H + gap);

  const proj = useMemo<Proj>(() => {
    const a = (az * Math.PI) / 180;
    const cosE = Math.sqrt(Math.max(0.05, 1 - el * el));
    const raw = (x: number, y: number, z: number): Pt => {
      const cx = x - W / 2, cy = y - H / 2;
      const rx = cx * Math.cos(a) - cy * Math.sin(a);
      const ry = cx * Math.sin(a) + cy * Math.cos(a);
      return [rx, ry * el - (z - totalZ / 2) * cosE];
    };
    const corners: Pt[] = [];
    for (const x of [0, W]) for (const y of [0, H]) for (const z of [0, totalZ]) corners.push(raw(x, y, z));
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const s = Math.min(940 / (maxX - minX), 660 / (maxY - minY));
    return (x, y, z) => {
      const [rx, ry] = raw(x, y, z);
      return [500 + (rx - (minX + maxX) / 2) * s, 400 + (ry - (minY + maxY) / 2) * s];
    };
  }, [az, el, gap, W, H, totalZ]);

  const poly = (pts: Pt[]) => pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
  const quad = (x1: number, y1: number, x2: number, y2: number, z0: number, z1: number) =>
    poly([proj(x1, y1, z0), proj(x2, y2, z0), proj(x2, y2, z1), proj(x1, y1, z1)]);

  /** Extruded box: top + two visible sides (painter-friendly, translucent-free). */
  const box = (x: number, y: number, w: number, d: number, h: number, z: number, color: string, key: string) => {
    const top = poly([proj(x, y, z + h), proj(x + w, y, z + h), proj(x + w, y + d, z + h), proj(x, y + d, z + h)]);
    const sideA = quad(x, y + d, x + w, y + d, z, z + h);
    const sideB = quad(x + w, y, x + w, y + d, z, z + h);
    return (
      <g key={key} stroke="#64748b" strokeWidth="0.5">
        <polygon points={sideA} fill={color} fillOpacity="0.72" />
        <polygon points={sideB} fill={color} fillOpacity="0.52" />
        <polygon points={top} fill={color} fillOpacity="0.95" />
      </g>
    );
  };

  const toggle = (label: string, on: boolean, set: (v: boolean) => void) => (
    <button type="button" aria-pressed={on} onClick={() => set(!on)}
      className={`u5-btn ${on ? "u5-btn-primary" : "u5-btn-secondary"}`}>{tr(label)}</button>
  );

  return (
    <section className="ui-panel overflow-hidden lg:col-span-7">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 ui-hairline-b">
        <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("3D 户型")}</h3>
        <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{tr("拖动旋转俯仰 · 点楼层切换平面")}</span>
        <label className="ml-auto flex items-center gap-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
          {tr("墙高")}
          <input type="range" min={300} max={2700} step={150} value={wallH}
            onChange={(e) => setWallH(Number(e.target.value))} className="w-24" />
        </label>
        <label className="flex items-center gap-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
          {tr("楼层间距")}
          <input type="range" min={0} max={3200} step={200} value={gap}
            onChange={(e) => setGap(Number(e.target.value))} className="w-24" />
        </label>
        <button type="button" className="u5-btn u5-btn-secondary"
          onClick={() => { setAz(-32); setEl(0.62); setGap(1400); setWallH(1500); }}>
          {tr("复位视角")}
        </button>
      </div>
      <div className="flex flex-wrap gap-2 px-4 py-2 ui-hairline-b">
        {toggle("门窗", showOpenings, setShowOpenings)}
        {toggle("家具", showFurniture, setShowFurniture)}
        {toggle("信号云", showCloud, setShowCloud)}
        {toggle("终端轨迹", showTrails, setShowTrails)}
        {showTrails && (
          <button type="button" className="u5-btn u5-btn-ghost"
            onClick={() => { setTrails({}); try { localStorage.removeItem(TRAIL_KEY); } catch { /* noop */ } }}>
            {tr("清空轨迹")}
          </button>
        )}
      </div>
      <svg viewBox="0 0 1000 760" className="block w-full touch-none select-none" role="img"
        aria-label={tr("三层户型 3D 堆叠图")}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, az, el }; (e.target as Element).setPointerCapture?.(e.pointerId); }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setAz(drag.current.az + (e.clientX - drag.current.x) * 0.35);
          setEl(Math.min(0.92, Math.max(0.25, drag.current.el + (e.clientY - drag.current.y) * 0.002)));
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}>
        <defs>
          <radialGradient id="fp3d-cloud" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.34" />
            <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
          </radialGradient>
        </defs>
        {floors.map((floor, fi) => {
          const z = floorZ(fi);
          const selected = floor.id === selectedFloorId;
          const floorDots = dots.filter((d) => d.floorId === floor.id);
          const [lx, ly] = proj(0, floor.heightMm, z + wallH);
          // dedupe walls (shared edges listed twice), keep strongest kind
          const wallMap = new Map<string, (typeof floor.walls)[number]>();
          const rank = (k: string) => (k === "exterior" ? 3 : k === "load-bearing" ? 2 : 1);
          for (const w of floor.walls) {
            const a = `${w.x1},${w.y1}`, b = `${w.x2},${w.y2}`;
            const key = a < b ? `${a}|${b}` : `${b}|${a}`;
            const old = wallMap.get(key);
            if (!old || rank(w.kind) > rank(old.kind)) wallMap.set(key, w);
          }
          const walls = [...wallMap.values()]
            .map((w) => ({ w, depth: proj((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2, z)[1] }))
            .sort((p, q) => p.depth - q.depth);
          const apMarkers = (floor.markers ?? []).filter((m) => m.kind === "ap");
          return (
            <g key={floor.id} opacity={selected ? 1 : 0.85}>
              {floor.outline.map(([x1, y1], i) => {
                const [x2, y2] = floor.outline[(i + 1) % floor.outline.length];
                return <polygon key={`s${i}`} points={quad(x1, y1, x2, y2, z - 260, z)}
                  fill="#94a3b8" stroke="#64748b" strokeWidth="0.7" />;
              })}
              {floor.rooms.map((room) => (
                <polygon key={room.id}
                  points={poly(room.poly.map(([x, y]) => proj(x, y, z)))}
                  fill={TINT[room.tint] ?? "#e5e7eb"} stroke="#64748b" strokeWidth="1" />
              ))}
              {/* signal cloud: translucent discs + rings around each AP */}
              {showCloud && apMarkers.map((m) => (
                <g key={`cloud-${m.id}`} pointerEvents="none">
                  {[6200, 4500, 3000, 1700].map((r) => {
                    const ring: Pt[] = Array.from({ length: 40 }, (_, i) => {
                      const t = (i / 40) * Math.PI * 2;
                      return proj(m.x + r * Math.cos(t), m.y + r * Math.sin(t), z + 60);
                    });
                    return <polygon key={r} points={poly(ring)} fill="url(#fp3d-cloud)"
                      stroke="#0284c7" strokeOpacity="0.28" strokeWidth="1" strokeDasharray="5 5" />;
                  })}
                  {[0, 1, 2, 3].map((i) => {
                    const t = (i / 4) * Math.PI * 2 + 0.4;
                    const [x1, y1] = proj(m.x, m.y, z + wallH);
                    const [x2, y2] = proj(m.x + 4500 * Math.cos(t), m.y + 4500 * Math.sin(t), z + 60);
                    return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2}
                      stroke="#0284c7" strokeOpacity="0.18" strokeWidth="1" />;
                  })}
                </g>
              ))}
              {/* furniture (schematic) */}
              {showFurniture && floor.rooms.flatMap((room) =>
                furniture(room).map(([x, y, w, d, h, c], i) =>
                  box(x, y, w, d, Math.min(h, wallH + 600), z, c, `f-${room.id}-${i}`)))}
              {/* walls, painter-sorted; exterior full height, partitions lower */}
              {walls.map(({ w }, i) => {
                const h = w.kind === "exterior" ? wallH : w.kind === "load-bearing" ? wallH * 0.92 : wallH * 0.78;
                return (
                  <g key={`w${i}`}>
                    <polygon points={quad(w.x1, w.y1, w.x2, w.y2, z, z + h)}
                      fill={w.kind === "exterior" ? "#b6c2cf" : "#cbd5e1"}
                      fillOpacity={w.kind === "exterior" ? 0.62 : 0.42}
                      stroke="#94a3b8" strokeWidth="0.6" />
                    <line {...(() => { const [ax, ay] = proj(w.x1, w.y1, z + h); const [bx, by] = proj(w.x2, w.y2, z + h); return { x1: ax, y1: ay, x2: bx, y2: by }; })()}
                      stroke="#64748b" strokeWidth="1.1" strokeOpacity="0.7" />
                  </g>
                );
              })}
              {/* doors (interior) + windows (exterior), schematic placement */}
              {showOpenings && walls.flatMap(({ w }, wi) => {
                const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
                if (len < 1700) return [];
                const ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len;
                const seg = (center: number, width: number, z0: number, z1: number) =>
                  quad(w.x1 + ux * (center - width / 2), w.y1 + uy * (center - width / 2),
                    w.x1 + ux * (center + width / 2), w.y1 + uy * (center + width / 2), z + z0, z + z1);
                if (w.kind === "exterior") {
                  const count = Math.max(1, Math.floor(len / 2600));
                  return Array.from({ length: count }, (_, i) => (
                    <g key={`win-${wi}-${i}`}>
                      <polygon points={seg(((i + 0.5) / count) * len, 1300, wallH * 0.32, wallH * 0.86)}
                        fill="#bae6fd" fillOpacity="0.85" stroke="#0369a1" strokeWidth="1" />
                      <polygon points={seg(((i + 0.5) / count) * len, 60, wallH * 0.32, wallH * 0.86)}
                        fill="#0369a1" fillOpacity="0.7" />
                    </g>
                  ));
                }
                const doorH = Math.min(2100, wallH * 0.92);
                const c = len * 0.32;
                const [kx, ky] = proj(w.x1 + ux * (c + 330), w.y1 + uy * (c + 330), z + doorH * 0.48);
                return [(
                  <g key={`door-${wi}`}>
                    <polygon points={seg(c, 900, 0, doorH)} fill="#c99a5c" fillOpacity="0.92"
                      stroke="#92600f" strokeWidth="1" />
                    <polygon points={seg(c, 700, doorH * 0.12, doorH * 0.88)} fill="none"
                      stroke="#92600f" strokeWidth="0.8" strokeOpacity="0.65" />
                    <circle cx={kx} cy={ky} r="3.2" fill="#713f12" />
                  </g>
                )];
              })}
              {floor.rooms.map((room) => {
                const [x, y] = proj(room.labelPos[0], room.labelPos[1], z + 30);
                return (
                  <text key={`l${room.id}`} x={x} y={y} textAnchor="middle" fontSize="15"
                    fill="#334155" pointerEvents="none">{room.name.replace(/^(左栋|右栋)/, "")}</text>
                );
              })}
              {/* terminal -> serving AP signal links */}
              {showCloud && floorDots.map((d) => {
                const ap = apMarkers.find((m) => m.host && d.apHost === m.host);
                if (!ap) return null;
                const [x1, y1] = proj(d.x, d.y, z + 500);
                const [x2, y2] = proj(ap.x, ap.y, z + wallH);
                const strong = (d.rssiDbm ?? -99) >= -60;
                return <line key={`link-${d.id}`} x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={strong ? "#16a34a" : "#d97706"} strokeOpacity="0.4"
                  strokeWidth="1.2" strokeDasharray="4 4" pointerEvents="none" />;
              })}
              {(floor.markers ?? []).map((m) => {
                const [x, y] = proj(m.x, m.y, z + wallH);
                const [, gy] = proj(m.x, m.y, z);
                const color = m.kind === "gateway" ? "#0f766e" : "#2563eb";
                return (
                  <g key={m.id}>
                    <line x1={x} y1={gy} x2={x} y2={y} stroke={color} strokeWidth="1.6" strokeDasharray="3 3" />
                    <circle cx={x} cy={y} r="9" fill={color} stroke="#fff" strokeWidth="2" />
                    <text x={x} y={y - 15} textAnchor="middle" fontSize="15" fontWeight="700" fill={color}>
                      {m.label}{m.sub ? ` ${m.sub}` : ""}
                    </text>
                  </g>
                );
              })}
              {floorDots.map((d) => {
                const [x, y] = proj(d.x, d.y, z + 500);
                return (
                  <circle key={d.id} cx={x} cy={y} r="6" fill={CONF[d.confidence]} stroke="#fff" strokeWidth="1.6">
                    <title>{d.label}{d.rssiDbm ? ` ${d.rssiDbm} dBm` : ""}</title>
                  </circle>
                );
              })}
              <g onClick={() => onSelectFloor(floor.id)} className="cursor-pointer">
                <rect x={lx - 46} y={ly - 20} width="92" height="34" rx="8"
                  fill={selected ? "#2563eb" : "#e2e8f0"} />
                <text x={lx} y={ly + 3} textAnchor="middle" fontSize="17" fontWeight="700"
                  fill={selected ? "#fff" : "#334155"}>
                  {floor.name} · {floorDots.length}{tr("台")}
                </text>
              </g>
            </g>
          );
        })}
        {/* terminal trails across floors (inferred-position history) */}
        {showTrails && dots.map((d) => {
          const hist = trails[d.id] ?? [];
          if (hist.length < 2) return null;
          const pts = hist.flatMap((p) => {
            const fi = floors.findIndex((f) => f.id === p.floorId);
            return fi < 0 ? [] : [proj(p.x, p.y, floorZ(fi) + 500)];
          });
          if (pts.length < 2) return null;
          return (
            <g key={`trail-${d.id}`} pointerEvents="none">
              <polyline points={poly(pts)} fill="none" stroke={CONF[d.confidence]}
                strokeOpacity="0.55" strokeWidth="2" strokeDasharray="2 5" strokeLinecap="round" />
              {pts.slice(0, -1).map(([x, y], i) => (
                <circle key={i} cx={x} cy={y} r="3" fill={CONF[d.confidence]} fillOpacity={0.25 + 0.5 * (i / pts.length)} />
              ))}
            </g>
          );
        })}
      </svg>
      <div className="flex flex-wrap gap-4 px-4 py-2.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#2563eb]" />AP</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#0f766e]" />{tr("网关")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#16a34a]" />{tr("终端 置信高")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#d97706]" />{tr("置信中")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#9ca3af]" />{tr("置信低")}</span>
        <span>{tr("门窗家具为示意 · 终端位置与轨迹为信号推测")}</span>
      </div>
    </section>
  );
}
