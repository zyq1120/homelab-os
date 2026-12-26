import { tr } from "../../i18n/index.ts";
import type { FanTelemetry, NetworkSnapshot, StorageDrive } from "../../types/network";
import { fmtGb, fmtUptimeZh } from "../../components/v5/UniFiPrimitives";

export function HardwareSpecsCard({
  snap,
  fan,
  sdDrive,
  compact,
}: {
  snap: NetworkSnapshot;
  fan: FanTelemetry | undefined;
  sdDrive: StorageDrive | undefined;
  compact: boolean;
}) {
  const cores =
    snap.router.cpuCores && snap.router.cpuCores.length > 0
      ? snap.router.cpuCores
      : typeof snap.router.cpuLoadPct === "number"
        ? [snap.router.cpuLoadPct]
        : [];
  const hasMem =
    typeof snap.router.memUsedGb === "number" &&
    typeof snap.router.memTotalGb === "number" &&
    snap.router.memTotalGb > 0;
  const memPct = hasMem ? Math.min(100, (snap.router.memUsedGb! / snap.router.memTotalGb!) * 100) : 0;
  const dataDrives = snap.storage.filter(
    (d) =>
      !`${d.id} ${d.name} ${d.mountPoint}`.toLowerCase().includes("overlay") &&
      !d.name.includes("系统") &&
      d.mountPoint !== "/",
  );
  const io = snap.router.hardwareIo;
  const portMacCounts: Record<string, number> = {};
  if (io?.lanPorts) {
    for (const pName of Object.values(io.lanPorts)) {
      const key = pName.toUpperCase();
      portMacCounts[key] = (portMacCounts[key] ?? 0) + 1;
    }
  }
  // Prefer the agent's sensor list (it knows both NICs and which hardware
  // has no sensor at all); the flat temp fields are the older fallback.
  const sensorById = new Map((snap.router.sensors ?? []).map((sensor) => [sensor.id, sensor]));
  const sensorValue = (id: string, fallback?: number) => {
    const sensor = sensorById.get(id);
    if (sensor) return sensor.available && typeof sensor.tempC === "number" ? `${sensor.tempC}°C` : tr("不可用");
    return fallback ? `${fallback}°C` : tr("无此传感器");
  };
  const nicValue =
    sensorById.has("nic0") || sensorById.has("nic1")
      ? `${sensorValue("nic0")} / ${sensorValue("nic1")}`
      : sensorValue("nic0", snap.router.nicTempC);
  const sensorRows = [
    {
      label: "CPU RK3568",
      value: typeof snap.router.tempC === "number" ? `${snap.router.tempC}°C` : sensorValue("cpu"),
      tone:
        typeof snap.router.tempC !== "number"
          ? "text-[var(--u5-ink-3)]"
          : snap.router.tempC >= 70
            ? "text-[var(--u5-warn)]"
            : "text-[var(--u5-ok)]",
    },
    { label: "GPU", value: sensorValue("gpu", snap.router.gpuTempC), tone: "text-[var(--u5-ink)]" },
    { label: tr("网卡 RTL8125"), value: nicValue, tone: "text-[var(--u5-ink)]" },
    {
      label: tr("WiFi 芯片"),
      value: sensorValue("wifi", snap.router.wifiTempC),
      tone: "text-[var(--u5-ink)]",
    },
    { label: tr("SD 卡"), value: sdDrive ? tr("{0}GB 已挂载", Math.round(sdDrive.totalGb)) : tr("未挂载"), tone: sdDrive ? "text-[var(--u5-ok)]" : "text-[var(--u5-ink-3)]" },
    {
      label: tr("风扇"),
      value: fan?.available ? `${fan.rpm} RPM` : tr("无风扇（被动散热）"),
      tone: "text-[var(--u5-blue)]",
    },
  ];

  // R5C physical I/O: two external USB 3.0 sockets plus the internal USB
  // Wi-Fi module. Occupancy comes from the sysfs device list the agent
  // reports; the legacy usb2/usb3 slot arrays are speed-grouped logical
  // slots from the old chassis and are not rendered.
  const usbDevices = io?.usbDevices;
  const isInternalWifi = (name: string) => /mt7921|802\.11|wireless|wlan/i.test(name);
  const internalWifi = usbDevices?.find((u) => isInternalWifi(u.name));
  const externalUsb = usbDevices?.filter((u) => !isInternalWifi(u.name));
  const frontIoItems = [
    ...[0, 1].map((i) => {
      const dev = externalUsb?.[i];
      return {
        label: `USB 3.0 #${i + 1}`,
        active: Boolean(dev),
        detail: !usbDevices ? "—" : dev ? (dev.deviceClass === "network" ? tr("USB 网卡 eth2") : dev.name) : tr("空闲"),
      };
    }),
    ...(externalUsb ?? []).slice(2).map((dev) => ({
      label: dev.name,
      active: true,
      detail: dev.deviceClass === "network" ? tr("USB 网卡 eth2") : tr("已接入"),
    })),
    {
      label: tr("内置 WiFi (USB)"),
      active: Boolean(internalWifi),
      detail: !usbDevices ? "—" : internalWifi ? internalWifi.name : tr("未检测到"),
    },
    { label: "HDMI", active: io?.hdmi === "connected", detail: io?.hdmi === "connected" ? tr("已连接") : io?.hdmi === "disconnected" ? tr("未接显示器") : "—" },
    { label: "USB-C", active: true, detail: tr("5V 供电") },
    { label: "microSD", active: Boolean(sdDrive), detail: sdDrive ? tr("已挂载") : tr("未挂载") },
    ...(io?.console && io.console !== "unknown"
      ? [{ label: `Console (${io.console})`, active: Boolean(io.consoleActive), detail: io.consoleActive ? tr("会话活跃") : tr("待机") }]
      : []),
  ];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-8 lg:border-t lg:border-[var(--u5-hairline)] lg:pt-6">
      <section className="u5-m-card flex flex-col gap-4 p-4 lg:gap-5 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="u5-sec-title">{compact ? tr("算力与传感器") : tr("算力、内存与主板传感器")}</span>
          <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
            {typeof snap.router.cpuLoadPct === "number"
              ? compact
                ? `${snap.router.cpuLoadPct.toFixed(1)}%`
                : tr("总负载 {0}%{1}", snap.router.cpuLoadPct.toFixed(1), typeof snap.router.load1 === "number" ? ` / Load ${snap.router.load1.toFixed(2)}` : "")
              : "—"}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
          {cores.map((pct, idx) => (
            <div key={idx} className="flex flex-col gap-1">
              <div className="u5-mono flex items-center justify-between text-[length:var(--u5-fs-xs)]">
                <span className="text-[var(--u5-ink-3)]">Core {idx}</span>
                <span className="font-semibold text-[var(--u5-ink)]">{pct.toFixed(1)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--u5-blue)] transition-[width] duration-300"
                  style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-2 border-t border-[var(--u5-hairline)] pt-3.5">
          <div className="flex items-center justify-between text-[length:var(--u5-fs-sm)]">
            <span className="font-medium text-[var(--u5-ink)]">{tr("系统内存")}</span>
            <span className="u5-mono text-[var(--u5-ink-2)]">
              {hasMem
                ? `${snap.router.memUsedGb!.toFixed(1)} / ${snap.router.memTotalGb!.toFixed(1)} GB (${memPct.toFixed(0)}%)`
                : "—"}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-subtle)]">
            <div
              className="h-full rounded-full bg-[var(--u5-ok)] transition-[width] duration-300"
              style={{ width: `${Math.max(2, memPct)}%` }}
            />
          </div>
          {!compact && (
            <div className="u5-mono flex flex-wrap items-center justify-between gap-2 pt-1 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
              <span>
                {tr("活动连接追踪 (Conntrack):")}{" "}
                <strong className="font-medium text-[var(--u5-ink)]">
                  {typeof snap.router.conntrackCount === "number" ? snap.router.conntrackCount.toLocaleString() : "—"}
                </strong>{" "}{tr("条")}
              </span>
              <span>
                {tr("连续运行:")}{" "}<strong className="font-medium text-[var(--u5-ink)]">{fmtUptimeZh(snap.router.uptimeSec)}</strong>
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-x-4 gap-y-3 border-t border-[var(--u5-hairline)] pt-3.5">
          {sensorRows.map((s) => (
            <div key={s.label}>
              <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{s.label}</div>
              <div className={`u5-mono mt-0.5 text-[length:var(--u5-fs-md)] font-semibold ${s.tone}`}>{s.value}</div>
              {s.label === tr("PWM 占空比") && fan?.available && Number.isFinite(fan.pwm) && (
                <div className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">{tr("寄存器 {0}", fan.pwm)}</div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="u5-m-card flex flex-col gap-5 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="u5-sec-title">{tr("平台规格、内置存储与接口状态")}</span>
          <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
            {snap.router.kernelVersion
              ? /^linux\b/i.test(snap.router.kernelVersion)
                ? snap.router.kernelVersion
                : `Linux ${snap.router.kernelVersion}`
              : "—"}
          </span>
        </div>

        <dl className="grid grid-cols-1 gap-x-3 gap-y-2 text-[length:var(--u5-fs-sm)] min-[380px]:grid-cols-2 md:gap-x-6">
          {[
            [tr("处理器"), snap.router.cpuModel],
            [tr("温控芯片"), fan?.available ? fan.chip || "—" : tr("无风扇（被动散热）")],
            [tr("网卡"), snap.ports.some((p) => p.id === "eth2") ? tr("板载 RTL8125 ×2 + USB 网卡 eth2") : tr("板载 RTL8125 ×2")],
            [tr("温控阈值"), fan?.available ? tr("{0}°C 起转 / {1}°C 满速", fan.autoStartC, fan.autoFullC) : "—"],
          ].map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col gap-1 border-b border-[var(--u5-hairline)] py-1.5 md:flex-row md:items-center md:justify-between md:gap-2">
              <dt className="shrink-0 text-[var(--u5-ink-3)]">{label}</dt>
              <dd className="u5-mono font-medium text-[var(--u5-ink)] [overflow-wrap:anywhere] md:truncate">{value}</dd>
            </div>
          ))}
        </dl>

        {dataDrives.length > 0 && (
          <div className="flex flex-col gap-2.5">
            <div className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-3)]">{tr("内置数据存储槽位")}</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {dataDrives.map((d) => {
                const pct = d.totalGb > 0 ? Math.min(100, (d.usedGb / d.totalGb) * 100) : 0;
                const standby = d.state === "standby";
                return (
                  <div key={d.id} className="flex flex-col gap-1.5 rounded-[var(--u5-r-ctrl)] border border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/55 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[length:var(--u5-fs-sm)] font-semibold text-[var(--u5-ink)]">{d.model || d.name}</span>
                      <span className={`u5-mono shrink-0 text-[length:var(--u5-fs-xs)] font-medium ${standby ? "text-[var(--u5-ink-3)]" : "text-[var(--u5-ok)]"}`}>
                        {standby ? tr("休眠中") : d.tempC ? `${d.tempC}°C` : tr("活跃")}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--u5-border)]/70">
                      <div className="h-full rounded-full bg-[var(--u5-blue)]" style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                    <div className="u5-mono flex items-center justify-between text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                      <span>{d.interface} / {d.filesystem}</span>
                      <span>{fmtGb(d.usedGb)} / {fmtGb(d.totalGb)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-[var(--u5-hairline)] pt-3">
          <div className="flex flex-col gap-1 text-[length:var(--u5-fs-sm)] md:flex-row md:items-center md:justify-between md:gap-0">
            <span className="font-medium text-[var(--u5-ink-3)]">{tr("接口状态与网桥 MAC 分布")}</span>
            {Object.keys(portMacCounts).length > 0 && (
              <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                {Object.entries(portMacCounts)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([p, cnt]) => tr("{0}: {1} 台", p, cnt))
                  .join(" / ")}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {frontIoItems.map((item) => (
              <span
                key={item.label}
                className={`u5-mono inline-flex items-center gap-1.5 rounded-[var(--u5-r-xs)] border px-2 py-1 text-[length:var(--u5-fs-xs)] ${
                  item.active
                    ? "border-[var(--u5-blue)]/40 bg-[var(--u5-selected)] text-[var(--u5-blue)]"
                    : "border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/55 text-[var(--u5-ink-3)]"
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${item.active ? "bg-[var(--u5-ok)]" : "bg-[var(--u5-border)]"}`} />
                <span>{item.label}</span>
                <span className="opacity-75">{item.detail}</span>
              </span>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
