import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createServer } from "vite";

const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error" });
after(() => vite.close());
const model = await vite.ssrLoadModule("/src/features/timeline/timelineModel.ts");
const { foldTimeline, groupByDay, mergeEntries, mergeTraffic, sanitizeTraffic, groupOf } = model;

const noon = new Date(2026, 11, 15, 12, 0, 0).getTime();
const MIN = 60_000;
let seq = 0;
const dev = (min, mac, kind = "online") => ({ id: `c-${seq++}`, ts: noon + min * MIN, client: { ts: 0, time: "", mac: `02:00:00:00:00:0${mac}`, name: `虚构 ${mac}`, kind, detail: "" } });
const audit = (min, category, summary, level = "info") => ({ id: `a-${seq++}`, ts: noon + min * MIN, audit: { id: "", ts: 0, category, level, summary } });
const newestFirst = (list) => [...list].sort((a, b) => b.ts - a.ts);

test("TL01 folding keeps every event exactly once", () => {
  const list = newestFirst([
    ...[1, 2, 3, 4, 5, 6].map((m) => dev(-200, m)),
    dev(-100, 1, "offline"), dev(-90, 1), dev(-65, 1, "offline"), dev(-20, 1),
    dev(-10, 2, "offline"), dev(-5, 2),
    audit(-50, "container", "容器甲 状态异常", "warn"), audit(-45, "container", "容器甲 状态异常", "warn"), audit(-30, "container", "容器甲 状态异常", "warn"),
  ]);
  const rows = foldTimeline(list);
  assert.deepEqual(rows.flatMap((r) => r.entries.map((e) => e.id)).sort(), list.map((e) => e.id).sort());
  assert.deepEqual(rows.map((r) => [r.kind, r.entries.length]), [
    ["single", 1], ["single", 1], ["single", 1], ["single", 1], ["repeat", 2], ["flap", 3], ["mass", 6],
  ]);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
});

test("TL02 four devices, or one device many times in a minute, are not a mass change", () => {
  assert.ok(foldTimeline([1, 2, 3, 4].map((m) => dev(0, m))).every((r) => r.kind === "single"));
  assert.equal(foldTimeline([1, 1, 1, 1, 1].map((m) => dev(0, m)))[0].kind, "flap");
});

test("TL03 a run stops at midnight, and keeps its identity while it grows", () => {
  const cross = newestFirst([dev(-725, 1), dev(-722, 1, "offline"), dev(-719, 1), dev(-717, 1, "offline")]);
  const days = groupByDay(foldTimeline(cross));
  assert.deepEqual(days.map((d) => d.count), [2, 2]);
  const run = [dev(-20, 1), dev(-15, 1, "offline"), dev(-10, 1)];
  const before = foldTimeline(newestFirst(run))[0].id;
  assert.equal(foldTimeline(newestFirst([...run, dev(-5, 1, "offline")]))[0].id, before);
});

test("TL04 a refresh replaces what it covers and leaves older events alone", () => {
  const old = [dev(-1, 1), dev(-5, 2)];
  const fresh = [dev(0, 3), old[0]];
  assert.deepEqual(mergeEntries(old, fresh, noon - 2 * MIN).map((e) => e.id), [fresh[0].id, old[0].id, old[1].id]);
});

test("TL05 every audit category has a place", () => {
  const got = ["device", "wan", "autopilot", "operation", "safeops", "disk", "container", "guardian", "security", "new"].map((c) => groupOf(audit(0, c, "x")));
  assert.deepEqual(got, ["presence", "wan", "autopilot", "operation", "operation", "system", "system", "system", "system", "system"]);
});

test("TL06 the old connection log address opens the timeline, which keeps its device in the URL", async () => {
  const { parseRouteFromUrl, buildRouteUrl } = await vite.ssrLoadModule("/src/hooks/useRouter.ts");
  assert.equal(parseRouteFromUrl("/clients", "?tab=events", "").module, "timeline");
  const route = parseRouteFromUrl("/timeline", "?mac=02:00:00:00:00:0a", "");
  assert.equal(route.policyMac, "02:00:00:00:00:0A");
  assert.equal(new URL(buildRouteUrl(route), "http://192.0.2.1").searchParams.get("mac"), "02:00:00:00:00:0A");
});

test("TL07 hourly traffic keeps only sampled hours and merges without duplicates", () => {
  const hour = 3_600_000;
  const point = (h, down) => ({ ts: noon + h * hour, proxyDown: down, proxyUp: down / 10, directDown: 5, directUp: 1, conns: 2 });
  assert.deepEqual(sanitizeTraffic(undefined), []);
  assert.deepEqual(
    sanitizeTraffic([point(1, 100), point(0, 50), point(1, 200), { ts: -1 }, { ts: noon, proxyDown: -3 }]).map((p) => [p.ts, p.proxyDown]),
    [[noon, 0], [noon + hour, 200]],
  );
  const merged = mergeTraffic([point(-2, 10), point(-1, 20)], [point(-1, 99), point(0, 30)], noon - hour);
  assert.deepEqual(merged.map((p) => p.proxyDown), [10, 99, 30]);
});

test("TL08 hourly traffic renders up/down bars, and the empty note when there are no samples", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { TrafficSection } = await vite.ssrLoadModule("/src/features/timeline/TimelineView.tsx");
  const hour = 3_600_000;
  const traffic = [
    { ts: noon, proxyDown: 1024 ** 3, proxyUp: 100 * 1024 ** 2, directDown: 512 * 1024 ** 2, directUp: 10 * 1024 ** 2, conns: 3 },
    { ts: noon + hour, proxyDown: 2 * 1024 ** 3, proxyUp: 200 * 1024 ** 2, directDown: 0, directUp: 0, conns: 5 },
  ];
  const html = renderToStaticMarkup(createElement(TrafficSection, { traffic, note: "" }));
  assert.match(html, /小时流量/);
  assert.match(html, /↑ 310 MB \/ ↓ 3\.5 GB/);
  assert.match(html, /var\(--rate-up\)/);
  assert.match(html, /var\(--rate-down\)/);
  const empty = renderToStaticMarkup(createElement(TrafficSection, { traffic: [], note: "暂无历史流量采样记录" }));
  assert.match(empty, /小时流量.*暂无历史流量采样记录/s);
  assert.equal(renderToStaticMarkup(createElement(TrafficSection, { traffic: [], note: "" })), "");
});
