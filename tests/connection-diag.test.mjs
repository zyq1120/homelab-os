import assert from "node:assert"; import fs from "node:fs";
const lib=fs.readFileSync("src/lib/connectionDiag.ts","utf8");
assert.match(lib,/if \(inFlight\) return inFlight/); assert.match(lib,/timeoutMs: 5000/);
assert.match(lib,/浏览器 → HomeLab/); assert.match(lib,/主路由 → 锐捷/); assert.match(lib,/缺少观测/);
assert.match(fs.readFileSync("src/components/gateway/GatewayInfoPanel.tsx","utf8"),/connection-diagnosis/);
assert.match(fs.readFileSync("src/components/v5/UniFiShell.tsx","utf8"),/查看连接诊断/);
assert.match(fs.readFileSync("src/features/timeline/TimelineView.tsx","utf8"),/查看连接诊断/);
console.log("connection-diag ok");
