import assert from "node:assert/strict";
// Mirror of src/lib/iotDevice.ts kind set (kept in sync by review).
const IOT = new Set(["camera","speaker","smart-plug","washer","appliance","iot","watch","vacuum"]);
const isIoT = (c) => IOT.has(c.kind) || c.band === "iot";
assert.equal(isIoT({kind:"camera",band:"2.4g"}), true);
assert.equal(isIoT({kind:"iot",band:"2.4g"}), true);
assert.equal(isIoT({kind:"phone",band:"5g"}), false);
assert.equal(isIoT({kind:"router-ap",band:"wired"}), false);
assert.equal(isIoT({kind:"pc-tower",band:"iot"}), true);
console.log("iot-device ok");
