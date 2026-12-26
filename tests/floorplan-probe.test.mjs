import test from "node:test";
import assert from "node:assert/strict";
import { collectApAnchors, parseFloorplanLayout, probeRoomByRssi } from "../src/features/topology/floorplan/floorplanCalc.ts";

function floor(id, name, apX) {
  return {
    id, name, widthMm: 10000, heightMm: 6000,
    outline: [[0, 0], [10000, 0], [10000, 6000], [0, 6000]],
    rooms: [
      { id: `${id}-a`, name: "客厅", poly: [[0, 0], [5000, 0], [5000, 6000], [0, 6000]], labelPos: [2500, 3000], probePos: [2500, 3000], tint: "living" },
      { id: `${id}-b`, name: "房间", poly: [[5000, 0], [10000, 0], [10000, 6000], [5000, 6000]], labelPos: [7500, 3000], probePos: [7500, 3000], tint: "bedroom" },
    ],
    walls: [{ x1: 5000, y1: 0, x2: 5000, y2: 6000, kind: "partition" }],
    markers: apX == null ? [] : [{ id: "ap", label: "AP", x: apX, y: 3000, kind: "ap", host: "10.0.0.2" }],
  };
}

test("strong RSSI locates to the AP room on the AP floor", () => {
  const layout = parseFloorplanLayout({ version: 1, ...floor("f2", "二楼", 2500), floors: [floor("f1", "一楼", null), floor("f2", "二楼", 2500)] });
  assert.ok(layout?.floors);
  const anchors = collectApAnchors(layout.floors);
  assert.equal(anchors.length, 1);
  const r = probeRoomByRssi(layout.floors, anchors, { apHost: "10.0.0.2", rssiDbm: -38, band: "5g" });
  assert.equal(r.best.floorId, "f2");
  assert.equal(r.best.roomId, "f2-a");
  assert.equal(r.confidence, "high");
});

test("unknown AP host or missing RSSI yields no probe", () => {
  const floors = [floor("f1", "一楼", 2500)];
  const anchors = collectApAnchors(floors);
  assert.equal(probeRoomByRssi(floors, anchors, { apHost: "10.0.0.9", rssiDbm: -50, band: "2.4g" }), null);
  assert.equal(probeRoomByRssi(floors, anchors, { apHost: "10.0.0.2", rssiDbm: 0, band: "2.4g" }), null);
});
