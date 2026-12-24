import { tr } from "../i18n/index.ts";
import type { EthernetPort } from "../types/network";

// NanoPi R5C front-panel model drawn from the official FriendlyElec
// wiki photo (https://wiki.friendlyelec.com/wiki/images/5/55/R5CC-01.jpg).
// Real layout left to right: USB-C 5V, RESET pinhole, LAN RJ45 (eth1),
// WAN RJ45 (eth0) with "2.5G" between the two onboard ports, HDMI,
// MASK; power button and microSD slot are on the right side face.
// eth2 is a USB external NIC drawn separately. LEDs follow telemetry.
const PORTS = [
  { id: "eth1", label: "LAN", x: 168 },
  { id: "eth0", label: "WAN", x: 248 },
] as const;

function ledColor(port?: EthernetPort): string {
  if (!port || port.status === "down" || port.status === "standby") return "#3f454d";
  if (port.speedMbps >= 2500) return "#2dd4bf";
  if (port.speedMbps >= 1000) return "#4ade80";
  return "#fbbf24";
}

export function R5CChassis({
  size = 212,
  ports,
}: {
  size?: number;
  ports?: EthernetPort[];
  leads?: boolean;
}) {
  const h = Math.round(size * 0.56);
  const eth2 = ports?.find((q) => q.id.toLowerCase() === "eth2");
  const eth2Up = Boolean(eth2 && eth2.status !== "down" && eth2.status !== "standby");
  return (
    <svg
      viewBox="0 0 460 256"
      width={size}
      height={h}
      role="img"
      aria-label={tr("NanoPi R5C 机箱")}
      style={{ maxWidth: "100%" }}
    >
      <defs>
        <linearGradient id="r5c-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3a4048" />
          <stop offset="18%" stopColor="#23272e" />
          <stop offset="100%" stopColor="#14171c" />
        </linearGradient>
        <linearGradient id="r5c-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#4b525c" />
          <stop offset="100%" stopColor="#2a2f37" />
        </linearGradient>
        <linearGradient id="r5c-jack" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0b0d10" />
          <stop offset="100%" stopColor="#1c2026" />
        </linearGradient>
      </defs>
      {/* shadow + top lid with cooling ribs */}
      <ellipse cx="220" cy="212" rx="196" ry="10" fill="rgba(0,0,0,0.35)" />
      <path d="M28 62 L52 30 H388 L412 62 Z" fill="url(#r5c-top)" stroke="#0c0e11" strokeWidth="2" />
      {Array.from({ length: 16 }, (_, i) => (
        <line key={i} x1={84 + i * 18} y1="38" x2={76 + i * 18} y2="58" stroke="#171b20" strokeWidth="4" />
      ))}
      <text x="220" y="52" textAnchor="middle" fontSize="13" fontWeight="600" fill="#c8ced6" letterSpacing="2">
        NanoPi R5C
      </text>
      {/* front panel */}
      <rect x="28" y="62" width="384" height="140" rx="10" fill="url(#r5c-body)" stroke="#0c0e11" strokeWidth="2" />
      {/* USB-C 5V + SYS LED */}
      <circle cx="62" cy="120" r="4" fill="#4ade80" />
      <text x="62" y="108" textAnchor="middle" fontSize="10" fill="#9aa3ae">SYS</text>
      <rect x="45" y="146" width="34" height="13" rx="6.5" fill="#0b0d10" stroke="#565e68" strokeWidth="1.5" />
      <text x="62" y="176" textAnchor="middle" fontSize="10" fill="#9aa3ae">USB-C 5V</text>
      {/* RESET pinhole */}
      <circle cx="106" cy="152" r="4" fill="#0b0d10" stroke="#565e68" strokeWidth="1.5" />
      <text x="106" y="176" textAnchor="middle" fontSize="10" fill="#9aa3ae">RESET</text>
      {/* RJ45 ports */}
      {PORTS.map((p) => {
        const port = ports?.find((q) => q.id.toLowerCase() === p.id);
        const up = Boolean(port && port.status !== "down" && port.status !== "standby");
        return (
          <g key={p.id}>
            <rect x={p.x - 31} y="92" width="62" height="58" rx="5" fill="url(#r5c-jack)" stroke="#565e68" strokeWidth="1.5" />
            {Array.from({ length: 8 }, (_, i) => (
              <line key={i} x1={p.x - 24 + i * 7} y1="98" x2={p.x - 24 + i * 7} y2="112" stroke="#c9a227" strokeWidth="2.4" />
            ))}
            <circle cx={p.x - 22} cy="140" r="4" fill={ledColor(port)} />
            <circle cx={p.x + 22} cy="140" r="4" fill={up ? "#fbbf24" : "#3f454d"} />
            <text x={p.x} y="170" textAnchor="middle" fontSize="11" fontWeight="600" fill="#c8ced6">
              {p.label} {p.id}
            </text>
            <text x={p.x} y="186" textAnchor="middle" fontSize="10" fill="#9aa3ae">
              {up && port ? (port.speedMbps >= 1000 ? `${port.speedMbps / 1000}G` : `${port.speedMbps}M`) : "未连接"}
            </text>
          </g>
        );
      })}
      <text x="208" y="124" textAnchor="middle" fontSize="11" fontWeight="700" fill="#c8ced6">2.5G</text>
      {/* HDMI + MASK */}
      <rect x="300" y="140" width="48" height="17" rx="3" fill="#0b0d10" stroke="#565e68" strokeWidth="1.5" />
      <text x="324" y="176" textAnchor="middle" fontSize="10" fill="#9aa3ae">HDMI</text>
      <rect x="366" y="142" width="26" height="13" rx="6" fill="#0b0d10" stroke="#565e68" strokeWidth="1.5" />
      <text x="379" y="176" textAnchor="middle" fontSize="10" fill="#9aa3ae">MASK</text>
      <text x="346" y="196" textAnchor="middle" fontSize="10" fill="#9aa3ae">侧面：电源键 · microSD</text>
      {/* USB external NIC, separate from chassis */}
      <rect x="140" y="208" width="62" height="40" rx="5" fill="url(#r5c-jack)" stroke="#565e68" strokeWidth="1.5" strokeDasharray="5 4" />
      <circle cx="152" cy="236" r="4" fill={ledColor(eth2)} />
      <circle cx="190" cy="236" r="4" fill={eth2Up ? "#fbbf24" : "#3f454d"} />
      <text x="212" y="226" fontSize="11" fontWeight="600" fill="#c8ced6">eth2 USB 外接网卡</text>
      <text x="212" y="243" fontSize="10" fill="#9aa3ae">
        {eth2Up && eth2 ? (eth2.speedMbps >= 1000 ? `${eth2.speedMbps / 1000}G 已连接` : `${eth2.speedMbps}M 已连接`) : "未连接"}
      </text>
    </svg>
  );
}
