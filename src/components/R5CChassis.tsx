import { tr } from "../i18n/index.ts";
import type { EthernetPort } from "../types/network";

// NanoPi R5C model traced from the official FriendlyElec wiki photo
// (https://wiki.friendlyelec.com/wiki/images/5/55/R5CC-01.jpg), same
// 3/4 viewpoint: finned top lid, front panel, right side face.
// Photo layout: USB-C/5V silk above the USB-C port, RESET silk below
// it, two silver-shielded RJ45 (LAN eth1, WAN eth0) with labels below,
// vertical HDMI at the front right edge with HDMI/MASK silk below.
// Right side: round power button above the microSD slot (R5CC-01).
// The two USB 3.0 Type-A sockets are on the BACK face with the
// SYS/WAN/LAN/WL LEDs between them (R5CC-03), not visible in this
// 3/4 view: the eth2 USB NIC cable emerges from behind the rear
// corner next to the microSD side and runs down to the NIC.
// Port LEDs follow live telemetry negotiation state.
const PORTS = [
  { id: "eth1", label: "LAN", x: 138 },
  { id: "eth0", label: "WAN", x: 212 },
] as const;

// Front face x 40..340, y 150..262; depth vector (+88,-46) matches the
// photo projection of the 62.5 x 62.5 x 29 mm case.
const DEPTH = { x: 104, y: -52 };

function ledColor(port?: EthernetPort): string {
  if (!port || port.status === "down" || port.status === "standby") return "#3f454d";
  if (port.speedMbps >= 2500) return "#2dd4bf";
  if (port.speedMbps >= 1000) return "#4ade80";
  return "#fbbf24";
}

export function R5CChassis({
  size = 212,
  ports,
  interactive = false,
  selectedPort,
  onSelectPort,
}: {
  size?: number;
  ports?: EthernetPort[];
  leads?: boolean;
  interactive?: boolean;
  selectedPort?: string;
  onSelectPort?: (id: string) => void;
}) {
  const vbH = interactive ? 420 : 340;
  const h = Math.round(size * (vbH / 460));
  const eth2 = ports?.find((q) => q.id.toLowerCase() === "eth2");
  const eth2Up = Boolean(eth2 && eth2.status !== "down" && eth2.status !== "standby");
  const fins = Array.from({ length: 25 }, (_, i) => 40 + i * 11.2);
  return (
    <svg
      viewBox={`0 0 460 ${vbH}`}
      width={size}
      height={h}
      role="img"
      aria-label={tr("NanoPi R5C 机箱")}
      style={{ maxWidth: "100%" }}
    >
      <defs>
        <linearGradient id="r5c-front" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#565d66" />
          <stop offset="18%" stopColor="#454b53" />
          <stop offset="100%" stopColor="#33383f" />
        </linearGradient>
        <linearGradient id="r5c-top" x1="0" y1="1" x2="0.3" y2="0">
          <stop offset="0%" stopColor="#4c535c" />
          <stop offset="100%" stopColor="#31363e" />
        </linearGradient>
        <linearGradient id="r5c-side" x1="0" y1="0" x2="1" y2="0.35">
          <stop offset="0%" stopColor="#3d434b" />
          <stop offset="100%" stopColor="#2b3037" />
        </linearGradient>
        <linearGradient id="r5c-shield" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d7dce1" />
          <stop offset="100%" stopColor="#9aa2ab" />
        </linearGradient>
        <clipPath id="r5c-top-clip">
          <polygon points={`35,150 305,150 ${305 + DEPTH.x},${150 + DEPTH.y} ${35 + DEPTH.x},${150 + DEPTH.y}`} />
        </clipPath>
      </defs>

      <ellipse cx="234" cy="274" rx="192" ry="10" fill="rgba(0,0,0,0.25)" />

      {/* right side face: power button above microSD slot, as photographed */}
      <polygon
        points={`305,150 ${305 + DEPTH.x},${150 + DEPTH.y} ${305 + DEPTH.x},${262 + DEPTH.y} 305,262`}
        fill="url(#r5c-side)"
        stroke="#22262c"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <g transform="matrix(0.897 -0.448 0 1 305 150)">
        <circle cx="58" cy="40" r="11" fill="#2b3037" stroke="#6b727c" strokeWidth="1.6" />
        <rect x="40" y="72" width="36" height="7" rx="3.5" fill="#14171c" stroke="#6b727c" strokeWidth="1.3" />
        <text x="58" y="96" textAnchor="middle" fontSize="9" fill="#aeb6c0">microSD</text>
      </g>

      {/* top lid cooling fins running front-to-back */}
      <polygon
        points={`35,150 305,150 ${305 + DEPTH.x},${150 + DEPTH.y} ${35 + DEPTH.x},${150 + DEPTH.y}`}
        fill="url(#r5c-top)"
        stroke="#22262c"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <g clipPath="url(#r5c-top-clip)">
        {fins.map((x, i) => (
          <g key={i}>
            <line x1={x} y1="151" x2={x + DEPTH.x} y2={151 + DEPTH.y} stroke="#1d2127" strokeWidth="4.6" />
            <line x1={x + 3.2} y1="151" x2={x + 3.2 + DEPTH.x} y2={151 + DEPTH.y} stroke="#646c76" strokeWidth="1.5" />
          </g>
        ))}
      </g>

      {/* front panel */}
      <rect x="35" y="150" width="270" height="112" rx="6" fill="url(#r5c-front)" stroke="#22262c" strokeWidth="2" />
      <line x1="35" y1="152" x2="305" y2="152" stroke="#6b727c" strokeWidth="1.3" />

      {/* USB-C with silk above, RESET silk below, as photographed */}
      <text x="54" y="186" fontSize="10" fontWeight="600" fill="#e3e8ed">USB-C</text>
      <text x="54" y="198" fontSize="10" fontWeight="600" fill="#e3e8ed">5V</text>
      <rect x="52" y="204" width="32" height="12" rx="6" fill="#14171c" stroke="#7d858f" strokeWidth="1.4" />
      <circle cx="68" cy="226" r="2.6" fill="#14171c" />
      <text x="54" y="242" fontSize="10" fontWeight="600" fill="#e3e8ed">RESET</text>

      {/* onboard RJ45 with silver shields, labels below */}
      {PORTS.map((p) => {
        const port = ports?.find((q) => q.id.toLowerCase() === p.id);
        const up = Boolean(port && port.status !== "down" && port.status !== "standby");
        const selected = interactive && selectedPort?.toLowerCase() === p.id;
        return (
          <g key={p.id} onClick={interactive ? () => onSelectPort?.(p.id) : undefined}
            style={interactive ? { cursor: "pointer" } : undefined} role={interactive ? "button" : undefined}
            aria-label={interactive ? `${p.label} ${p.id}` : undefined}>
            {selected && <rect x={p.x - 38} y="155" width="76" height="108" rx="8" fill="none" stroke="#3b82f6" strokeWidth="2.5" />}
            <rect x={p.x - 31} y="162" width="62" height="58" rx="3" fill="url(#r5c-shield)" stroke="#6b727c" strokeWidth="1.2" />
            <rect x={p.x - 26} y="167" width="52" height="48" rx="2" fill="#14171c" />
            {Array.from({ length: 8 }, (_, i) => (
              <line key={i} x1={p.x - 20 + i * 5.8} y1="171" x2={p.x - 20 + i * 5.8} y2="183" stroke="#c9a227" strokeWidth="2.1" />
            ))}
            <circle cx={p.x - 20} cy="208" r="4" fill={ledColor(port)} />
            <circle cx={p.x + 20} cy="208" r="4" fill={up ? "#fbbf24" : "#3f454d"} />
            <text x={p.x} y="238" textAnchor="middle" fontSize="11" fontWeight="600" fill="#e3e8ed">
              {p.label}
            </text>
            <text x={p.x} y="253" textAnchor="middle" fontSize="9" fill="#aeb6c0">
              {p.id} {up && port ? (port.speedMbps >= 1000 ? `${port.speedMbps / 1000}G` : `${port.speedMbps}M`) : "未连接"}
            </text>
            {interactive && up && (
              <g pointerEvents="none">
                <rect x={p.x - 17} y="188" width="34" height="30" rx="3" fill={p.id === "eth0" ? "#16a34a" : "#2563eb"} opacity="0.92" />
                <path d={`M ${p.x - 11} 218 L ${p.x + 11} 218 L ${p.x + 7} 240 L ${p.x - 7} 240 Z`} fill={p.id === "eth0" ? "#15803d" : "#1d4ed8"} />
                <path d={`M ${p.x} 240 C ${p.x} 300, ${p.x + (p.id === "eth0" ? 26 : -26)} 330, ${p.x + (p.id === "eth0" ? 34 : -34)} 412`} fill="none"
                  stroke={p.id === "eth0" ? "#22c55e" : "#3b82f6"} strokeWidth={selected ? 11 : 8} strokeLinecap="round" opacity="0.9" />
              </g>
            )}
          </g>
        );
      })}

      {/* vertical HDMI at front right edge, HDMI/MASK silk below */}
      <rect x="268" y="164" width="18" height="48" rx="3" fill="url(#r5c-shield)" stroke="#6b727c" strokeWidth="1.2" />
      <rect x="272" y="168" width="10" height="40" rx="2" fill="#14171c" />
      {Array.from({ length: 6 }, (_, i) => (
        <line key={i} x1="274" y1={174 + i * 6} x2="280" y2={174 + i * 6} stroke="#c9a227" strokeWidth="1.6" />
      ))}
      <text x="277" y="230" textAnchor="middle" fontSize="10" fontWeight="600" fill="#e3e8ed">HDMI</text>
      <text x="277" y="247" textAnchor="middle" fontSize="10" fontWeight="600" fill="#e3e8ed">MASK</text>

      {/* USB NIC on a cable led out from behind the chassis */}
      {interactive ? (
        <g onClick={() => onSelectPort?.("eth2")} style={{ cursor: "pointer" }} role="button" aria-label="eth2 USB 网卡">
          {/* USB-A plug sits in a back-face socket (hidden in this view,
              R5CC-03); only its rear corner peeks past the microSD side,
              cable runs down behind the right face into the NIC */}
          <path d="M 424 118 C 448 170, 450 252, 420 314" fill="none" stroke="#3a4048" strokeWidth="6" strokeLinecap="round" />
          <path d="M 424 118 C 448 170, 450 252, 420 314" fill="none" stroke="#9aa2ab" strokeWidth="2" strokeLinecap="round" opacity="0.55" />
          <polygon points="402,104 430,112 424,128 398,118" fill="#1f242b" stroke="#7d858f" strokeWidth="1.4" strokeLinejoin="round" />
          <text x="446" y="104" textAnchor="middle" fontSize="9" fill="currentColor" opacity="0.65">背面</text>
          <text x="446" y="116" textAnchor="middle" fontSize="9" fill="currentColor" opacity="0.65">USB 3.0</text>
          {selectedPort?.toLowerCase() === "eth2" && <rect x="316" y="282" width="112" height="74" rx="10" fill="none" stroke="#3b82f6" strokeWidth="2.5" />}
          <rect x="326" y="292" width="92" height="54" rx="8" fill="#1f242b" stroke="#7d858f" strokeWidth="1.5" />
          <rect x="336" y="302" width="42" height="34" rx="3" fill="url(#r5c-shield)" stroke="#6b727c" />
          <rect x="341" y="307" width="32" height="24" rx="2" fill="#14171c" />
          <circle cx="390" cy="334" r="4" fill={ledColor(eth2)} />
          <circle cx="406" cy="334" r="4" fill={eth2Up ? "#fbbf24" : "#3f454d"} />
          {eth2Up && <path d="M 357 336 C 357 372, 344 388, 338 412" fill="none" stroke="#eab308" strokeWidth={selectedPort?.toLowerCase() === "eth2" ? 11 : 8} strokeLinecap="round" opacity="0.9" />}
          <text x="372" y="366" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">eth2 USB 网卡</text>
          <text x="372" y="382" textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.65">
            {eth2Up && eth2 ? (eth2.speedMbps >= 1000 ? `${eth2.speedMbps / 1000}G 已连接` : `${eth2.speedMbps}M 已连接`) : "未连接"}
          </text>
        </g>
      ) : (
        <g>
          <rect x="128" y="290" width="56" height="38" rx="5" fill="#14171c" stroke="#7d858f" strokeWidth="1.5" strokeDasharray="5 4" />
          <circle cx="140" cy="317" r="4" fill={ledColor(eth2)} />
          <circle cx="172" cy="317" r="4" fill={eth2Up ? "#fbbf24" : "#3f454d"} />
          <text x="196" y="307" fontSize="11" fontWeight="600" fill="currentColor">eth2 USB 外接网卡</text>
          <text x="196" y="324" fontSize="10" fill="currentColor" opacity="0.65">
            {eth2Up && eth2 ? (eth2.speedMbps >= 1000 ? `${eth2.speedMbps / 1000}G 已连接` : `${eth2.speedMbps}M 已连接`) : "未连接"}
          </text>
        </g>
      )}
    </svg>
  );
}
