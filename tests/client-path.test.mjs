import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let vite;
test.before(async () => {
  vite = await createServer({
    configFile: false, appType: "custom", optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  });
});
test.after(() => vite.close());

const ap = (id, name, ip, extra = {}) => ({
  id, name, model: "ZTE Mesh", location: ip, ip, mac: "", backhaul: "mesh",
  channel5g: "", channel24g: "", clients5g: 0, clients24g: 1, clientsIot: 0,
  clientsWired: 0, online: true, ...extra,
});
const snap = {
  apNodes: [
    ap("zte-e2633-ap", "中兴 E2633 主 AP", "192.168.110.14"),
    ap("zte-e1600", "中兴 E1600 子 AP", "192.168.110.4", { parentId: "zte-e2633-ap" }),
    ap("zte-e1610", "中兴 E1610 子 AP", "192.168.110.56", { parentId: "zte-e2633-ap" }),
  ],
  ports: [], wanOnline: true,
  router: { gatewayIp: "192.168.6.1", wanIp: "", ispName: "", ispDisplay: "", ispCarrierId: "" },
};
const station = (uplinkNodeId) => ({
  id: "cam", name: "摄像头", hostname: "cam", model: "", mac: "AA:BB:CC:00:00:01",
  ip: "192.168.110.8", fixedIp: false, localDns: "", zone: "iot", kind: "camera",
  band: "2.4g", signalDbm: -83, online: true, historyRx: [], policy: "direct",
  topApps: [], blockedAdsToday: 0, uplinkNodeId,
  uplinkLabel: "锐捷下级 · 经中兴 AP 2.4G -83 dBm",
});

async function render(client) {
  const { ClientPathStrip } = await vite.ssrLoadModule("/src/components/v5/ClientPathStrip.tsx");
  return renderToStaticMarkup(createElement(ClientPathStrip, { client, snap, compact: false }));
}
const order = (html, names) => names.map((n) => {
  const i = html.indexOf(n);
  assert.ok(i >= 0, `missing ${n}`);
  return i;
});

test("station behind sub-AP .4 shows station → sub AP → main AP → Ruijie → dual WAN", async () => {
  const html = await render(station("zte-e1600"));
  const idx = order(html, ["摄像头", "中兴 E1600 子 AP", "192.168.110.4", "中兴 E2633 主 AP", "192.168.110.14", "锐捷 EG105G", "双 WAN 出口"]);
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
});

test("station behind sub-AP .56 and main AP .14 chains", async () => {
  const sub = await render(station("zte-e1610"));
  const idx = order(sub, ["中兴 E1610 子 AP", "中兴 E2633 主 AP", "锐捷 EG105G"]);
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
  const main = await render(station("zte-e2633-ap"));
  assert.ok(main.includes("中兴 E2633 主 AP") && main.includes("锐捷 EG105G"));
  assert.ok(!main.includes("子 AP"));
});
