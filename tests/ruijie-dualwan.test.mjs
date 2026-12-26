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

// Measured eWeb devSta mllb state (2026-12-26): primary/backup, mobile
// WAN primary and currently carrying traffic. The UI must show that,
// not the former hardcoded 1:1 load balance.
const master = {
  ipv4: {
    mode: "master", enable: true, policy: "sip", activeIntf: "wan",
    interfaces: [
      { id: "wan", master: true, weight: 1 },
      { id: "wan1", master: false, weight: 1 },
    ],
  },
  ipv6: {
    mode: "master", enable: true, policy: "sdip",
    interfaces: [
      { id: "wan", master: true, weight: 1 },
      { id: "wan1", master: false, weight: 1 },
    ],
  },
};

test("dual-WAN labels follow the measured mllb mode", async () => {
  const { ruijieDualWanShortLabel, ruijieDualWanMetric, ruijieMllbLabel } =
    await vite.ssrLoadModule("/src/features/clients/ruijie.ts");
  assert.equal(ruijieDualWanShortLabel(master), "双 WAN 主备");
  assert.equal(ruijieMllbLabel(master.ipv4), "主备（移动 WAN 主 · WAN1 备） · 当前出口 移动 WAN");
  assert.deepEqual(ruijieDualWanMetric(master), {
    label: "双 WAN 模式", value: "主备", sub: "移动 WAN 主 · WAN1 备",
  });

  const weight = {
    ipv4: {
      mode: "weight", enable: true, policy: "sip",
      interfaces: [
        { id: "wan", master: false, weight: 1 },
        { id: "wan1", master: false, weight: 1 },
      ],
    },
  };
  assert.equal(ruijieDualWanShortLabel(weight), "双 WAN 负载均衡 1:1");
  assert.equal(ruijieDualWanMetric(weight).value, "1 : 1");

  // Unmeasured stays uncollected, never a guessed mode.
  assert.equal(ruijieDualWanShortLabel(null), "双 WAN 模式未采集");
  assert.equal(ruijieMllbLabel(undefined), "模式未采集");
  assert.equal(ruijieDualWanMetric(null).value, "—");
});
