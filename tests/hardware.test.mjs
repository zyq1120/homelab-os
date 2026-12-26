import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { createLiveBaseSnapshot, mergeLiveTelemetry } from "../src/engine/liveAdapter.ts";

// The N150 chassis (rotating twin, exploded view, n150.css) was removed in
// the R5C adaptation; the hardware page now renders the traced R5C chassis,
// the thermal/sensor sections and the specs card from reported telemetry.
test("Hardware views use reported measurements, including a stopped fan, and clear missing samples", async (t) => {
  const vite = await createServer({
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  });
  t.after(() => vite.close());
  const { R5CChassis } = await vite.ssrLoadModule("/src/components/R5CChassis.tsx");
  const { HardwareThermalSection } = await vite.ssrLoadModule("/src/features/hardware/HardwareThermalSection.tsx");
  const { HardwareSpecsCard } = await vite.ssrLoadModule("/src/features/hardware/HardwareSpecsCard.tsx");

  const fan = {
    available: true,
    chip: "ITE IT8784E (it8728)",
    mode: "auto",
    rpm: 0,
    cpuPeciC: 39,
    boardTempC: 42,
    vrmTempC: 47,
    autoStopC: 37,
    autoStartC: 40,
    autoRampC: 45,
    autoFullC: 75,
    autoStartPct: 100,
  };
  const hardwareIo = {
    hdmi: "connected",
    dp: "disconnected",
    diskActiveMBs: 0,
    usbDevices: [],
  };
  const sensors = [
    { id: "cpu", label: "CPU", tempC: 52.4, available: true },
    { id: "gpu", label: "GPU", tempC: 49.1, available: true },
    { id: "nic0", label: "网卡 1 (RTL8125)", tempC: 45, available: true },
    { id: "nic1", label: "网卡 2 (RTL8125)", tempC: 46, available: true },
    { id: "wifi", label: "WiFi 芯片", tempC: null, available: false },
    { id: "sd", label: "SD 卡", tempC: null, available: false },
  ];
  const live = {
    timestamp: 1000,
    dns: {
      mode: "dnsmasq → Mihomo fake-ip (0.0.0.0:1053)",
      upstreamCn: "https://dns.alidns.com/dns-query",
      upstreamGlobal: "https://dns.google/dns-query",
      servers: ["127.0.0.1#1053"],
      source: "/etc/openclash/hk-rule.yaml",
    },
    contractDownMbps: 1000,
    contractUpMbps: 50,
    contractSource: "site.json",
    system: {
      fan,
      fanRpm: 0,
      hardwareIo,
      tempC: 52.4,
      wanIp: "203.0.113.10",
      wanOnline: true,
      wanIface: "pppoe-WAN",
      wanState: "dialed",
      sensors,
    },
    ports: [
      { id: "eth0", status: "up-2.5g", speedMbps: 2500, duplex: "Full", ratesValid: true, rxMbps: 2.5, txMbps: 1.1, crcErrors: 2 },
      { id: "eth1", status: "down", speedMbps: 0, duplex: "--", ratesValid: true, rxMbps: 0, txMbps: 0, crcErrors: 0 },
      { id: "eth2", status: "up-1g", speedMbps: 1000, duplex: "Full", ratesValid: true, rxMbps: 0.5, txMbps: 0.2, crcErrors: 0 },
    ],
    clients: [],
    docker: [],
    disks: [],
  };
  const snap = mergeLiveTelemetry(createLiveBaseSnapshot(), live, true);

  await t.test("agent DNS, contract, WAN state and sensors reach the snapshot", () => {
    assert.equal(snap.dns.mode, "dnsmasq → Mihomo fake-ip (0.0.0.0:1053)");
    assert.equal(snap.dns.upstreamCn, "https://dns.alidns.com/dns-query");
    assert.equal(snap.dns.upstreamGlobal, "https://dns.google/dns-query");
    assert.deepEqual(snap.dns.servers, ["127.0.0.1#1053"]);
    assert.equal(snap.dns.source, "/etc/openclash/hk-rule.yaml");
    assert.equal(snap.router.contractDownMbps, 1000);
    assert.equal(snap.router.contractUpMbps, 50);
    assert.equal(snap.router.contractSource, "site.json");
    assert.equal(snap.router.ispPeakMbps, 1000);
    assert.equal(snap.router.wanIface, "pppoe-WAN");
    assert.equal(snap.router.wanState, "dialed");
    assert.match(snap.router.publicState, /已拨号/);
    assert.equal(snap.router.sensors.length, 6);
    assert.deepEqual(snap.router.sensors.find((s) => s.id === "sd"), {
      id: "sd",
      label: "SD 卡",
      tempC: undefined,
      available: false,
    });
  });

  await t.test("missing DNS and contract render unknown, never a guessed plan", () => {
    const bare = mergeLiveTelemetry(createLiveBaseSnapshot(), {
      timestamp: 2000,
      contractDownMbps: 0,
      contractUpMbps: 0,
      contractSource: "unknown",
      system: { wanOnline: false, wanState: "unknown" },
      ports: [],
      clients: [],
      docker: [],
      disks: [],
    }, true);
    assert.equal(bare.dns.mode, "—");
    assert.equal(bare.dns.upstreamCn, "—");
    assert.equal(bare.dns.upstreamGlobal, "—");
    assert.equal(bare.router.contractDownMbps, undefined);
    assert.equal(bare.router.contractUpMbps, undefined);
    assert.equal(bare.router.contractSource, "unknown");
    assert.equal(bare.router.ispPeakMbps, 0);
    // No address and no explicit state must not be reported as not dialed.
    assert.equal(bare.router.wanState, "unknown");
    assert.doesNotMatch(bare.router.publicState, /未拨号/);
    assert.doesNotMatch(bare.router.ispName, /未拨号/);

    const notDialed = mergeLiveTelemetry(bare, {
      timestamp: 3000,
      system: { wanOnline: false, wanState: "not-dialed" },
      ports: [],
      clients: [],
      docker: [],
      disks: [],
    });
    assert.equal(notDialed.router.wanState, "not-dialed");
    assert.match(notDialed.router.publicState, /未拨号/);
  });

  await t.test("R5C chassis shows the two onboard ports and the USB NIC from telemetry", () => {
    assert.equal(snap.router.fanRpm, 0);
    assert.equal(snap.router.hardwareIo, hardwareIo);
    const html = renderToStaticMarkup(createElement(R5CChassis, { size: 300, ports: snap.ports }));
    assert.match(html, /aria-label="NanoPi R5C 机箱"/);
    assert.match(html, />LAN</);
    assert.match(html, />WAN</);
    assert.match(html, /eth0 2\.5G/);
    assert.match(html, /eth1 未连接/);
    assert.match(html, /eth2 USB 外接网卡/);
    assert.match(html, /1G 已连接/);
    assert.doesNotMatch(html, /N150|bk-/);

    const idle = renderToStaticMarkup(createElement(R5CChassis, { size: 132, ports: [] }));
    assert.match(idle, /eth0 未连接/);
    assert.match(idle, /eth1 未连接/);
    assert.match(idle, /未连接/);
    assert.doesNotMatch(idle, /已连接/);
  });

  await t.test("thermal section renders every sensor, SD unavailable as unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(HardwareThermalSection, { snap, fan, sdDrive: undefined, compact: false }),
    );
    assert.match(html, /温度传感器/);
    assert.match(html, /52\.4°C/);
    assert.match(html, /网卡 1 \(RTL8125\)/);
    assert.match(html, /45°C/);
    assert.match(html, /46°C/);
    // WiFi and SD have no sensor reading: labelled unavailable, not a fake value.
    assert.equal(html.match(/不可用/g)?.length, 2);

    const specs = renderToStaticMarkup(
      createElement(HardwareSpecsCard, { snap, fan, sdDrive: undefined, compact: false }),
    );
    assert.match(specs, /45°C \/ 46°C/);
    assert.match(specs, /49\.1°C/);
  });

  await t.test("passive cooling hides the fan curve and mode switch, no zeroed labels", () => {
    // Agent reports available=false with every threshold zeroed on fanless
    // hardware; that must not render as a flat 100% curve with 0°C labels.
    const noFan = {
      available: false, chip: "", mode: "", rpm: 0, dutyPct: 0, cpuPeciC: 0,
      autoStopC: 0, autoStartC: 0, autoRampC: 0, autoFullC: 0, autoStartPct: 0,
    };
    const html = renderToStaticMarkup(
      createElement(HardwareThermalSection, { snap, fan: noFan, sdDrive: undefined, compact: false }),
    );
    assert.match(html, /无风扇（被动散热）/);
    assert.doesNotMatch(html, /0°C 停转|0°C 满速|100%/);
    assert.doesNotMatch(html, /智能|静音|满速/);
    assert.doesNotMatch(html, /0\s*RPM/);
  });

  await t.test("a stopped fan is reported, an unavailable fan clears the sample", () => {
    const stopped = mergeLiveTelemetry(snap, { ...live, system: { fan: { available: false }, fanRpm: 0 } });
    assert.equal(stopped.router.fanRpm, undefined);
    assert.equal(stopped.router.hardwareIo, undefined);
    const moving = mergeLiveTelemetry(snap, { ...live, system: { fan: { ...fan, rpm: 1520 }, fanRpm: 1520 } });
    assert.equal(moving.router.fanRpm, 1520);
  });
});
