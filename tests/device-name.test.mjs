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

test("collected names become friendly, raw name retained", async () => {
  const { friendlyDeviceName, splitDeviceLabel } = await vite.ssrLoadModule("/src/lib/deviceName.ts");
  const cases = [
    ["摄像头 · chuangmi.camera.040a02", "创米摄像头", "chuangmi.camera.040a02"],
    ["摄像头 · JA_IPC", "摄像头", "JA_IPC"],
    ["ESP 智能设备 · ESP_8B35D3", "ESP 智能设备", "ESP_8B35D3"],
    ["小米小爱音箱 · MiAiSoundbox-LX06", "小米小爱音箱", "MiAiSoundbox-LX06"],
    ["小米智能插座 · cuco-plug-cp2_miap1401", "小米智能插座", "cuco-plug-cp2_miap1401"],
    ["米家洗衣机 · mibx2-washer-v2_mibt7F8F", "米家洗衣机", "mibx2-washer-v2_mibt7F8F"],
    ["中兴路由器 AP · 发射 WiFi", "中兴路由器 AP", "发射 WiFi"],
    ["chuangmi.camera.038a02", "创米摄像头", "chuangmi.camera.038a02"],
    ["Xiaomi-17-Pro-Max", "小米 17 Pro Max", "Xiaomi-17-Pro-Max"],
    ["DESKTOP-7N2R0JF", "Windows 电脑", "DESKTOP-7N2R0JF"],
    ["zhen-woQ3s", "zhen-woQ3s", "zhen-woQ3s"],
    ["*", "", ""],
  ];
  for (const [input, friendly, raw] of cases) {
    assert.equal(friendlyDeviceName(input), friendly, input);
    assert.equal(splitDeviceLabel(input).raw, raw, input);
  }
});

test("ruijie clients show friendly name with raw hostname", async () => {
  const { ruijieToClients } = await vite.ssrLoadModule("/src/features/clients/ruijie.ts");
  const [c] = ruijieToClients([{
    name: "chuangmi.camera.040a02", label: "摄像头 · chuangmi.camera.040a02",
    kind: "camera", ip: "192.168.110.3", mac: "94:f8:27:3d:f0:60",
    connectType: "wire", upBps: 0, downBps: 0,
  }]);
  assert.equal(c.name, "创米摄像头");
  assert.equal(c.hostname, "chuangmi.camera.040a02");
});
