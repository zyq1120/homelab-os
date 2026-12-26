import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

let vite;
test.before(async () => {
  vite = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  });
});
test.after(() => vite.close());

const row = (mac, extra = {}) => ({
  id: mac, name: mac, hostname: mac, model: "", mac, ip: "192.168.110.9",
  fixedIp: false, localDns: "", zone: "iot", kind: "iot", online: true,
  historyRx: [], policy: "direct", topApps: [], blockedAdsToday: 0, ...extra,
});

test("ruijie terminals already in telemetry clients are not duplicated", async () => {
  const { mergeRuijieClients } = await vite.ssrLoadModule("/src/features/clients/ruijie.ts");
  // Server row: classified, uplink is the Ruijie aggregate.
  const base = [
    row("AA:BB:CC:00:00:01", { name: "摄像头", uplinkNodeId: "ruijie", band: "wired", totalRxGb: 3 }),
    row("AA:BB:CC:00:00:02", { name: "锐捷聚合", ip: "192.168.6.150" }),
  ];
  // Same device from the Ruijie endpoint (lowercase MAC) with AP attribution,
  // plus one Ruijie-only device the server has not folded in yet.
  const ruijie = [
    row("aa:bb:cc:00:00:01", { name: "cam", uplinkNodeId: "zte-e2633-ap", uplinkLabel: "经中兴 E2633 AP 2.4G -60 dBm", band: "2.4g", signalDbm: -60 }),
    row("AA:BB:CC:00:00:03", { name: "new" }),
  ];
  const merged = mergeRuijieClients(base, ruijie);
  assert.equal(merged.length, 3);
  const cam = merged.find((c) => c.mac === "AA:BB:CC:00:00:01");
  assert.equal(cam.name, "摄像头"); // server classification kept
  assert.equal(cam.totalRxGb, 3);
  assert.equal(cam.uplinkNodeId, "zte-e2633-ap"); // attribution overlaid
  assert.equal(cam.signalDbm, -60);
  assert.equal(cam.band, "2.4g");
  assert.ok(merged.some((c) => c.mac === "AA:BB:CC:00:00:03"));
});
