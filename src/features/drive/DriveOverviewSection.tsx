import { tr } from "../../i18n/index.ts";
import type { StorageDrive } from "../../types/network";
import { fmtBytes, fmtDiskRate, fmtGb, isValidNum } from "../../lib/format";
export { fmtDiskRate };
import { IconFolderOpen as FolderOpen } from "../../components/v5/KubaiIcons";
import { DriveActivityLeds } from "../../components/v5/UniFiPrimitives";
import type { DriveRootKey } from "./driveTypes";

export interface HdIdleSummary {
  available?: boolean;
  enabled?: boolean;
  idleMinutes?: number;
  disk?: string;
}

export function isSystemOverlayDrive(d: StorageDrive): boolean {
  const hay = `${d.id} ${d.name} ${d.mountPoint}`.toLowerCase();
  return hay.includes("overlay") || hay.includes("系统") || d.mountPoint === "/" || d.mountPoint === "/overlay";
}

export function getDriveRootKey(d: StorageDrive): DriveRootKey {
  const hay = `${d.interface} ${d.id} ${d.mountPoint} ${d.model}`.toLowerCase();
  return hay.includes("emmc") || hay.includes("mmcblk2") ? "emmc" : "sd";
}

export function fmtDiskPeak(mbs: number | undefined | null): string {
  if (!isValidNum(mbs) || mbs < 0.0005) return "";
  return `${fmtBytes(mbs * 1024 * 1024)}/s`;
}

function shortenDriveModel(model?: string): string {
  if (!model) return "";
  const compact = model
    .replace(/\b(?:Solid State Drive|SSD|M\.2|PCIe)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return compact || model.trim();
}

export function DriveIoSparkline({
  readSeries,
  writeSeries,
  standby,
}: {
  readSeries: Array<number | undefined>;
  writeSeries: Array<number | undefined>;
  standby: boolean;
}) {
  const W = 402;
  const H = 30;
  const mid = 15;
  const pitch = 3;
  const slots = Math.floor((W + 1) / pitch);
  const rPts: Array<number | undefined> =
    readSeries.length >= 2
      ? readSeries
      : [undefined, readSeries.length === 1 && isValidNum(readSeries[0]) ? readSeries[0] : undefined];
  const wPts: Array<number | undefined> =
    writeSeries.length >= 2
      ? writeSeries
      : [undefined, writeSeries.length === 1 && isValidNum(writeSeries[0]) ? writeSeries[0] : undefined];
  let peakVal = 0;
  for (const v of rPts) if (isValidNum(v) && v > peakVal) peakVal = v;
  for (const v of wPts) if (isValidNum(v) && v > peakVal) peakVal = v;
  const scaleMax = Math.max(0.05, peakVal);

  const sample = (arr: Array<number | undefined>, i: number): number | undefined => {
    const pos = (i / Math.max(1, slots - 1)) * (arr.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(arr.length - 1, lo + 1);
    const t = pos - lo;
    const a = arr[lo];
    const b = arr[hi];
    const aOk = isValidNum(a);
    const bOk = isValidNum(b);
    if (!aOk && !bOk) return undefined;
    if (!aOk) return t >= 0.5 ? b : undefined;
    if (!bOk) return t <= 0.5 ? a : undefined;
    return a * (1 - t) + b * t;
  };

  const rBars = !standby
    ? Array.from({ length: slots }, (_, i) => {
        const v = sample(rPts, i);
        if (v === undefined || v < 0.0005) return "";
        const h = Math.max(2, Math.sqrt(Math.min(1, v / scaleMax)) * (mid - 2.5));
        return `M${i * pitch + 1} ${mid - 1}v${(-h).toFixed(1)}`;
      }).join("")
    : "";

  const wBars = !standby
    ? Array.from({ length: slots }, (_, i) => {
        const v = sample(wPts, i);
        if (v === undefined || v < 0.0005) return "";
        const h = Math.max(2, Math.sqrt(Math.min(1, v / scaleMax)) * (mid - 2.5));
        return `M${i * pitch + 1} ${mid + 1}v${h.toFixed(1)}`;
      }).join("")
    : "";

  return (
    <div className="flex flex-col">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block h-[30px] w-full overflow-visible"
        aria-hidden="true"
      >
        <line x1={0} y1={mid} x2={W} y2={mid} stroke="var(--u5-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {standby ? (
          <line
            x1={0}
            y1={mid}
            x2={W}
            y2={mid}
            stroke="var(--u5-ink-3)"
            strokeOpacity={0.45}
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
          />
        ) : (
          <>
            {rBars && (
              <path
                d={rBars}
                stroke="var(--u5-ok)"
                strokeWidth={2}
                strokeLinecap="butt"
                shapeRendering="crispEdges"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {wBars && (
              <path
                d={wBars}
                stroke="var(--u5-blue)"
                strokeWidth={2}
                strokeLinecap="butt"
                shapeRendering="crispEdges"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </>
        )}
      </svg>
      <div className="u5-mono mt-0.5 flex items-center justify-between text-[length:var(--u5-fs-xs)] leading-none text-[var(--u5-ink-3)]">
        <span>{tr("早期")}</span>
        <span>{standby ? tr("休眠") : peakVal >= 0.0005 ? tr("峰值 {0}", fmtDiskPeak(peakVal)) : tr("近期")}</span>
        <span>{tr("现在")}</span>
      </div>
    </div>
  );
}


// microSD card shape: notched corner, gold contact fingers, capacity label.
export function SdCardShape({ capacity }: { capacity?: string }) {
  return (
    <svg viewBox="0 0 120 140" className="h-full w-full" fill="none" aria-hidden="true">
      <path d="M14 4 H78 L106 32 V128 Q106 136 98 136 H14 Q6 136 6 128 V12 Q6 4 14 4 Z"
        fill="#1d2127" stroke="#565e68" strokeWidth="2.5" />
      <path d="M14 4 H78 L106 32 H86 Q78 32 78 24 V4" fill="#2a2f37" stroke="#565e68" strokeWidth="1.5" />
      {[0,1,2,3,4,5,6,7].map((i) => (
        <rect key={i} x={16 + i * 10.5} y={104} width={7} height={24} rx={1.5} fill="#c9a227" opacity={0.9} />
      ))}
      <text x="56" y="52" textAnchor="middle" fontSize="17" fontWeight="700" fill="#e5e9ef">microSD</text>
      <text x="56" y="76" textAnchor="middle" fontSize="15" fill="#9aa3ae">{capacity || "SD"}</text>
      <text x="56" y="94" textAnchor="middle" fontSize="10" fill="#6b7280">UHS-I</text>
    </svg>
  );
}

// eMMC chip shape: BGA package with pin-1 dot and label.
export function EmmcChipShape({ capacity }: { capacity?: string }) {
  return (
    <svg viewBox="0 0 140 120" className="h-full w-full" fill="none" aria-hidden="true">
      <rect x="10" y="10" width="120" height="100" rx="8" fill="#1d2127" stroke="#565e68" strokeWidth="2.5" />
      <rect x="22" y="22" width="96" height="76" rx="5" fill="none" stroke="#3a4048" strokeWidth="1.5" />
      <circle cx="34" cy="34" r="5" fill="#c8ced6" />
      <text x="70" y="58" textAnchor="middle" fontSize="18" fontWeight="700" fill="#e5e9ef">eMMC</text>
      <text x="70" y="80" textAnchor="middle" fontSize="14" fill="#9aa3ae">{capacity || ""}</text>
    </svg>
  );
}

export function MobileDriveSelector({
  drives,
  activeRoot,
  onSelect,
  onDoubleOpen,
}: {
  drives: StorageDrive[];
  activeRoot: DriveRootKey;
  onSelect: (root: DriveRootKey) => void;
  onDoubleOpen?: (d: StorageDrive) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2.5 md:hidden">
      {drives.map((d) => {
        const pct = d.totalGb > 0 ? Math.min(100, +((d.usedGb / d.totalGb) * 100).toFixed(1)) : 0;
        const isStandby = d.state === "standby";
        const rootKey = getDriveRootKey(d);
        const isSelected = activeRoot === rootKey;
        const isSd = rootKey === "sd";
        const shortUsed = fmtGb(d.usedGb);
        const shortTotal = fmtGb(d.totalGb);
        const shortModel = shortenDriveModel(d.model) || d.mountPoint || d.interface;
        return (
          <button
            key={d.id}
            type="button"
            onClick={() => onSelect(rootKey)}
            onDoubleClick={onDoubleOpen ? () => onDoubleOpen(d) : undefined}
            aria-pressed={isSelected}
            className={`flex min-w-0 flex-col gap-2 rounded-[var(--u5-r-panel)] border bg-[var(--u5-surface)] p-3 text-left transition ${
              isSelected
                ? "border-[var(--u5-blue)]"
                : "border-[var(--u5-border)]"
            }`}
          >
            <div className="flex h-[24px] items-center justify-between gap-1.5">
              {isSd ? (
                <div className="h-[16px] w-[58px] shrink-0">
                  <SdCardShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                </div>
              ) : (
                <div className="h-[22px] w-[31px] shrink-0">
                  <EmmcChipShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <span
                  className={`u5-mono text-[length:var(--u5-fs-xs)] font-semibold ${
                    isStandby
                      ? "font-medium text-[var(--u5-ink-3)]"
                      : !isValidNum(d.tempC) || d.tempC <= 0
                        ? "text-[var(--u5-ink-3)]"
                        : d.tempC >= 55
                          ? "text-[var(--u5-warn)]"
                          : "text-[var(--u5-ok)]"
                  }`}
                >
                  {isStandby ? tr("休眠") : isValidNum(d.tempC) && d.tempC > 0 ? `${Math.round(d.tempC)}°C` : "—"}
                </span>
                <DriveActivityLeds readMBs={d.readMBs} writeMBs={d.writeMBs} sleeping={isStandby} />
              </div>
            </div>

            <div className="min-w-0">
              <div className={`truncate text-[length:var(--u5-fs-base)] font-semibold leading-tight ${isSelected ? "text-[var(--u5-blue)]" : "text-[var(--u5-ink)]"}`}>
                {d.interface}
              </div>
              <div className="u5-mono mt-0.5 truncate text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]" title={d.model || d.mountPoint || d.interface}>
                {shortModel}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <div className="u5-mono flex items-baseline justify-between text-[length:var(--u5-fs-xs)]">
                <span className="truncate font-medium text-[var(--u5-ink)]">
                  {shortUsed} / {shortTotal}
                </span>
                <span className="shrink-0 font-semibold text-[var(--u5-blue)]">{pct}%</span>
              </div>
              <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
                <div
                  className={`h-full rounded-full ${pct > 85 ? "bg-[var(--u5-warn)]" : "bg-[var(--u5-blue)]"}`}
                  style={{ width: `${Math.max(3, pct)}%` }}
                />
              </div>
            </div>

            <div className="u5-mono truncate text-[length:var(--u5-fs-xs)] leading-none text-[var(--u5-ink-3)]">
              {isStandby ? (
                <span>{tr("停转待机")}</span>
              ) : (
                <>
                  <span className="text-[var(--u5-ok)]">R {fmtDiskRate(d.readMBs)}</span>{" "}
                  <span className="text-[var(--u5-blue)]">W {fmtDiskRate(d.writeMBs)}</span>
                </>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function DesktopDriveBayGrid({
  drives,
  usageRoot,
  diskIoHistory,
  hdIdle,
  onSelectUsageRoot,
  onOpenDriveFiles,
}: {
  drives: StorageDrive[];
  usageRoot: DriveRootKey;
  diskIoHistory: Record<string, { r: Array<number | undefined>; w: Array<number | undefined> }>;
  hdIdle: HdIdleSummary | null;
  onSelectUsageRoot: (root: DriveRootKey) => void;
  onOpenDriveFiles: (d: StorageDrive) => void;
}) {
  return (
    <div className="hidden grid-cols-2 gap-4 md:grid">
      {drives.map((d) => {
        const pct = d.totalGb > 0 ? Math.min(100, +((d.usedGb / d.totalGb) * 100).toFixed(1)) : 0;
        const isStandby = d.state === "standby";
        const hist = diskIoHistory[d.id] ?? { r: [], w: [] };
        const rootKey = getDriveRootKey(d);
        const isActiveUsage = usageRoot === rootKey;
        const isSd = rootKey === "sd";
        const slotLabel = `${d.name} / ${d.interface}`;
        return (
          <div
            key={d.id}
            onClick={() => onSelectUsageRoot(rootKey)}
            onDoubleClick={() => onOpenDriveFiles(d)}
            title={tr("单击切换空间分析，双击进入文件浏览")}
            className={`flex cursor-pointer select-none flex-col gap-2 rounded-[var(--u5-r-panel)] border bg-[var(--u5-surface)] px-4 py-3 transition ${
              isActiveUsage
                ? "border-[var(--u5-blue)]"
                : "border-[var(--u5-border)] hover:border-[var(--u5-ink-3)]/45"
            }`}
          >
            <div className="flex min-h-[44px] items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className={`truncate text-[length:var(--u5-fs-base)] font-semibold ${isActiveUsage ? "text-[var(--u5-blue)]" : "text-[var(--u5-ink)]"}`}>
                    {slotLabel}
                  </span>
                  <DriveActivityLeds readMBs={d.readMBs} writeMBs={d.writeMBs} sleeping={isStandby} />
                  <span
                    className={`u5-mono text-[length:var(--u5-fs-sm)] font-semibold ${
                      isStandby
                        ? "font-medium text-[var(--u5-ink-3)]"
                        : !isValidNum(d.tempC) || d.tempC <= 0
                          ? "text-[var(--u5-ink-3)]"
                          : d.tempC >= 55
                            ? "text-[var(--u5-warn)]"
                            : "text-[var(--u5-ok)]"
                    }`}
                  >
                    {isStandby ? tr("休眠中") : isValidNum(d.tempC) && d.tempC > 0 ? `${Math.round(d.tempC)}°C` : "—"}
                  </span>
                </div>
                <div className="u5-mono flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                  <span className="truncate">{d.model || d.name}</span>
                  <span className="whitespace-nowrap">
                    <span className={isStandby ? "text-[var(--u5-ink-3)]" : "text-[var(--u5-ok)]"}>
                      R {fmtDiskRate(d.readMBs)}
                    </span>{" "}
                    <span className={isStandby ? "text-[var(--u5-ink-3)]" : "text-[var(--u5-blue)]"}>
                      W {fmtDiskRate(d.writeMBs)}
                    </span>
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-end">
                {isSd ? (
                  <div className="h-[28px] w-[102px]">
                    <SdCardShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                  </div>
                ) : (
                  <div className="h-[44px] w-[63px]">
                    <EmmcChipShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                  </div>
                )}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-baseline justify-between text-[length:var(--u5-fs-sm)]">
                <span className="u5-mono font-medium text-[var(--u5-ink)]">
                  {tr("已用 {0} / {1}", fmtGb(d.usedGb), fmtGb(d.totalGb))}
                </span>
                <span className="u5-mono font-medium text-[var(--u5-blue)]">{pct}%</span>
              </div>
              <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
                <div
                  className={`h-full rounded-full ${pct > 85 ? "bg-[var(--u5-warn)]" : "bg-[var(--u5-blue)]"}`}
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </div>
            </div>

            <DriveIoSparkline
              readSeries={hist.r.length >= 2 ? hist.r : [undefined, isValidNum(d.readMBs) && d.readMBs >= 0 ? d.readMBs : undefined]}
              writeSeries={hist.w.length >= 2 ? hist.w : [undefined, isValidNum(d.writeMBs) && d.writeMBs >= 0 ? d.writeMBs : undefined]}
              standby={isStandby}
            />

            <div className="flex items-center justify-between gap-2 border-t border-[var(--u5-hairline)] pt-2 text-[length:var(--u5-fs-xs)]">
              <div className="u5-mono flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[var(--u5-ink-3)]">
                <span>{isValidNum(d.healthPct) && d.healthPct >= 0 ? `SMART ${d.healthPct}%` : tr("SMART 未读取")}</span>
                {isStandby ? (
                  <span>
                    {tr("空闲停转 {0}", isValidNum(hdIdle?.idleMinutes) && hdIdle.idleMinutes > 0 ? tr("{0} 分钟", hdIdle.idleMinutes) : tr("未配置"))}
                  </span>
                ) : (
                  <span className="truncate">{d.mountPoint || d.interface}</span>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDriveFiles(d);
                }}
                className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--u5-blue)] hover:underline"
              >
                <FolderOpen size={12} />
                {tr("文件浏览")}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function DesktopDriveSlimSwitcher({
  drives,
  fileRoot,
  onSelectFileRoot,
}: {
  drives: StorageDrive[];
  fileRoot: DriveRootKey;
  onSelectFileRoot: (root: DriveRootKey) => void;
}) {
  return (
    <div className="hidden grid-cols-2 gap-3 md:grid">
      {drives.map((d) => {
        const pct = d.totalGb > 0 ? Math.min(100, +((d.usedGb / d.totalGb) * 100).toFixed(1)) : 0;
        const isStandby = d.state === "standby";
        const rootKey = getDriveRootKey(d);
        const isSelected = fileRoot === rootKey;
        const isSd = rootKey === "sd";
        return (
          <button
            key={d.id}
            type="button"
            onClick={() => onSelectFileRoot(rootKey)}
            aria-pressed={isSelected}
            className={`flex min-w-0 items-center justify-between gap-4 rounded-[var(--u5-r-panel)] border bg-[var(--u5-surface)] px-4 py-3 text-left transition ${
              isSelected
                ? "border-[var(--u5-blue)]"
                : "border-[var(--u5-border)] hover:border-[var(--u5-ink-3)]/45"
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex shrink-0 items-center justify-center">
                {isSd ? (
                  <div className="h-[18px] w-[66px]">
                    <SdCardShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                  </div>
                ) : (
                  <div className="h-[26px] w-[37px]">
                    <EmmcChipShape capacity={d.totalGb ? `${Math.round(d.totalGb)}GB` : undefined} />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`truncate text-[length:var(--u5-fs-base)] font-semibold ${isSelected ? "text-[var(--u5-blue)]" : "text-[var(--u5-ink)]"}`}>
                    {d.name}
                  </span>
                  <DriveActivityLeds readMBs={d.readMBs} writeMBs={d.writeMBs} sleeping={isStandby} />
                  <span
                    className={`u5-mono text-[length:var(--u5-fs-xs)] font-medium ${
                      isStandby || !isValidNum(d.tempC) || d.tempC <= 0 ? "text-[var(--u5-ink-3)]" : "text-[var(--u5-ok)]"
                    }`}
                  >
                    {isStandby ? tr("休眠中") : isValidNum(d.tempC) && d.tempC > 0 ? `${Math.round(d.tempC)}°C` : "—"}
                  </span>
                </div>
                <div className="u5-mono mt-0.5 truncate text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                  {d.mountPoint || d.model}
                </div>
              </div>
            </div>

            <div className="flex w-[144px] shrink-0 flex-col gap-1">
              <div className="u5-mono flex items-baseline justify-between text-[length:var(--u5-fs-xs)]">
                <span className="font-medium text-[var(--u5-ink)]">
                  {fmtGb(d.usedGb)} / {fmtGb(d.totalGb)}
                </span>
                <span className="font-semibold text-[var(--u5-blue)]">{pct}%</span>
              </div>
              <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
                <div
                  className={`h-full rounded-full ${pct > 85 ? "bg-[var(--u5-warn)]" : "bg-[var(--u5-blue)]"}`}
                  style={{ width: `${Math.max(3, pct)}%` }}
                />
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
