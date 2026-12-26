import type { ClientDevice, DeviceKind } from "../types/network";

// Kinds that are smart-home / IoT endpoints (not phones, PCs, TVs,
// routers). Classification itself comes from the agent (hostname /
// OUI / traffic evidence); this only decides the IoT marking.
const IOT_KINDS = new Set<DeviceKind>([
  "camera", "speaker", "speaker-screen", "homepod", "watch",
  "ceiling-light", "ceiling-fan", "vacuum", "ac", "curtain",
  "kettle", "water-purifier", "range-hood", "clothes-airer",
  "towel-warmer", "smart-plug", "washer", "dryer", "refrigerator",
  "pedestal-fan", "air-purifier", "blender", "wall-switch",
  "wireless-switch", "light-strip", "downlight", "door-lock",
  "smart-toilet", "smart-scale", "window-sensor", "water-leak",
  "temp-sensor", "presence-sensor", "appliance", "smart-hub", "iot",
]);

export function isIoTDevice(c: Pick<ClientDevice, "kind" | "band">): boolean {
  return IOT_KINDS.has(c.kind) || c.band === "iot";
}
