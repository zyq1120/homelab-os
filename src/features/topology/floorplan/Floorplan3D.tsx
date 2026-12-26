import { tr } from "../../../i18n/index.ts";
import { useMemo, useRef, useState } from "react";
import type { FloorplanFloor } from "./floorplanCalc";

export interface Floorplan3DDot {
  id: string;
  label: string;
  floorId: string;
  x: number;
  y: number;
  confidence: "high" | "medium" | "low";
}

const TINT: Record<string, string> = {
  living: "#dbeafe", bedroom: "#e2e8f0", wet: "#cffafe", balcony: "#dcfce7", hall: "#fef3c7",
};
const CONF: Record<string, string> = { high: "#16a34a", medium: "#d97706", low: "#9ca3af" };
const FLOOR_H = 3000; // mm storey height (schematic)
const WALL_H = 900; // low extruded wall so rooms stay readable

/**
 * Isometric 3D stack of all floors: rooms as tinted slabs with low walls,
 * AP/gateway markers and probed terminal dots on their floor.
 * Drag to rotate azimuth; slider controls exploded spacing.
 */
export function Floorplan3D({
  floors, dots, selectedFloorId, onSelectFloor,
}: {
  floors: FloorplanFloor[];
  dots: Floorplan3DDot[];
  selectedFloorId: string;
  onSelectFloor: (id: string) => void;
}) {
  const [az, setAz] = useState(-32); // degrees
  const [gap, setGap] = useState(1400); // exploded spacing mm
  const drag = useRef<{ x: number; az: number } | null>(null);

  const W = Math.max(...floors.map((f) => f.widthMm));
  const H = Math.max(...floors.map((f) => f.heightMm));
  const totalZ = floors.length * FLOOR_H + (floors.length - 1) * gap;

  const proj = useMemo(() => {
    const a = (az * Math.PI) / 180;
    const el = 0.62; // elevation factor sin
    const cosE = Math.sqrt(1 - el * el);
    const raw = (x: number, y: number, z: number): [number, number] => {
      const cx = x - W / 2, cy = y - H / 2;
      const rx = cx * Math.cos(a) - cy * Math.sin(a);
      const ry = cx * Math.sin(a) + cy * Math.cos(a);
      return [rx, ry * el - (z - totalZ / 2) * cosE];
    };
    // Fit into viewBox 1000x760
    const corners: Array<[number, number]> = [];
    for (const x of [0, W]) for (const y of [0, H]) for (const z of [0, totalZ]) corners.push(raw(x, y, z));
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const s = Math.min(940 / (maxX - minX), 660 / (maxY - minY));
    return (x: number, y: number, z: number): [number, number] => {
      const [rx, ry] = raw(x, y, z);
      return [500 + (rx - (minX + maxX) / 2) * s, 400 + (ry - (minY + maxY) / 2) * s];
    };
  }, [az, gap, W, H, totalZ]);

  const pts = (poly: Array<[number, number]>, z: number) =>
    poly.map(([x, y]) => proj(x, y, z).map((v) => v.toFixed(1)).join(",")).join(" ");

  return (
    <section className="ui-panel overflow-hidden lg:col-span-7">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 ui-hairline-b">
        <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("3D 户型")}</h3>
        <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{tr("拖动旋转 · 点楼层切换平面")}</span>
        <label className="ml-auto flex items-center gap-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
          {tr("楼层间距")}
          <input type="range" min={0} max={3200} step={200} value={gap}
            onChange={(e) => setGap(Number(e.target.value))} className="w-28" />
        </label>
        <button type="button" className="u5-btn u5-btn-secondary" onClick={() => { setAz(-32); setGap(1400); }}>
          {tr("复位视角")}
        </button>
      </div>
      <svg viewBox="0 0 1000 760" className="block w-full touch-none select-none" role="img"
        aria-label={tr("三层户型 3D 堆叠图")}
        onPointerDown={(e) => { drag.current = { x: e.clientX, az }; (e.target as Element).setPointerCapture?.(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setAz(drag.current.az + (e.clientX - drag.current.x) * 0.35); }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}>
        {floors.map((floor, fi) => {
          const z = fi * (FLOOR_H + gap);
          const selected = floor.id === selectedFloorId;
          const floorDots = dots.filter((d) => d.floorId === floor.id);
          const [lx, ly] = proj(0, floor.heightMm, z + WALL_H);
          return (
            <g key={floor.id} opacity={selected ? 1 : 0.82}>
              {/* slab side (front outline extruded down) */}
              {floor.outline.map(([x1, y1], i) => {
                const [x2, y2] = floor.outline[(i + 1) % floor.outline.length];
                const quad: Array<[number, number]> = [
                  proj(x1, y1, z), proj(x2, y2, z), proj(x2, y2, z - 260), proj(x1, y1, z - 260),
                ];
                return <polygon key={`s${i}`} points={quad.map((p) => p.join(",")).join(" ")}
                  fill="#94a3b8" stroke="#64748b" strokeWidth="0.7" />;
              })}
              {/* rooms */}
              {floor.rooms.map((room) => (
                <polygon key={room.id} points={pts(room.poly, z)}
                  fill={TINT[room.tint] ?? "#e5e7eb"} stroke="#64748b" strokeWidth="1" />
              ))}
              {/* low walls along room edges (shared edges drawn once-ish) */}
              {floor.walls.map((w, i) => {
                const quad: Array<[number, number]> = [
                  proj(w.x1, w.y1, z), proj(w.x2, w.y2, z),
                  proj(w.x2, w.y2, z + WALL_H), proj(w.x1, w.y1, z + WALL_H),
                ];
                return <polygon key={`w${i}`} points={quad.map((p) => p.join(",")).join(" ")}
                  fill="#cbd5e1" fillOpacity="0.45" stroke="#94a3b8" strokeWidth="0.6" />;
              })}
              {/* room labels */}
              {floor.rooms.map((room) => {
                const [x, y] = proj(room.labelPos[0], room.labelPos[1], z);
                return (
                  <text key={`l${room.id}`} x={x} y={y} textAnchor="middle" fontSize="15"
                    fill="#334155" pointerEvents="none">{room.name.replace(/^(左栋|右栋)/, "")}</text>
                );
              })}
              {/* AP / gateway markers */}
              {(floor.markers ?? []).map((m) => {
                const [x, y] = proj(m.x, m.y, z + WALL_H);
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
              {/* terminal dots */}
              {floorDots.map((d) => {
                const [x, y] = proj(d.x, d.y, z + 500);
                return (
                  <g key={d.id}>
                    <circle cx={x} cy={y} r="6" fill={CONF[d.confidence]} stroke="#fff" strokeWidth="1.6">
                      <title>{d.label}</title>
                    </circle>
                  </g>
                );
              })}
              {/* floor label / click target */}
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
      </svg>
      <div className="flex flex-wrap gap-4 px-4 py-2.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#2563eb]" />AP</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#0f766e]" />{tr("网关")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#16a34a]" />{tr("终端 置信高")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#d97706]" />{tr("置信中")}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-[#9ca3af]" />{tr("置信低")}</span>
        <span>{tr("终端位置为信号推测")}</span>
      </div>
    </section>
  );
}
