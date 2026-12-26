import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Guard the real source: group ids, eligibility (Ruijie downstream
// only, AP rows excluded) and classification hooks must stay wired.
const src = readFileSync(new URL("../src/lib/policyGroups.ts", import.meta.url), "utf8");
for (const id of ["iot", "camera", "esp", "phone", "computer", "all"]) {
  assert.ok(src.includes(`"${id}"`), `group ${id} present`);
}
assert.ok(src.includes("routeViaR5c !== undefined"), "only Ruijie downstream eligible");
assert.ok(src.includes('c.kind !== "router-ap"'), "AP rows excluded");
assert.ok(src.includes("isIoTDevice(c)"), "IoT group reuses IoT marking");
assert.ok(src.includes("/^esp[-_]/i"), "ESP group by hostname");
const panel = readFileSync(new URL("../src/features/clients/PolicyGroupPanel.tsx", import.meta.url), "utf8");
assert.ok(panel.includes("/api/v1/ruijie/route-r5c-group"), "panel calls batch endpoint");
console.log("policy-groups ok");
