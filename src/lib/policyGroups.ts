import type { ClientDevice } from "../types/network";
import { isIoTDevice } from "./iotDevice";

// Common policy groups for one-click "route via R5C / direct" control
// of Ruijie downstream terminals. Membership derives from the same
// classification the device list already shows (kind + hostname);
// only Ruijie downstream rows are eligible (routeViaR5c is defined),
// and AP/router rows are excluded — pinning an AP's own IP would not
// move its stations' traffic.
export type PolicyGroupId = "iot" | "camera" | "esp" | "phone" | "computer" | "all";

export interface PolicyGroup {
  id: PolicyGroupId;
  label: string;
  devices: ClientDevice[];
  viaR5c: number;
}

const PHONE_KINDS = new Set(["phone", "phone-xiaomi", "phone-huawei", "phone-samsung", "phone-oppo", "phone-vivo", "phone-pixel", "iphone"]);
const COMPUTER_KINDS = new Set(["pc-tower", "laptop", "macbook", "mac-mini", "ipad"]);

export function isRouteGroupEligible(c: ClientDevice): boolean {
  return c.routeViaR5c !== undefined && c.online && Boolean(c.mac) && Boolean(c.ip)
    && c.kind !== "router-ap" && c.kind !== "mesh-ap";
}

export function policyGroupOf(c: ClientDevice): PolicyGroupId[] {
  const groups: PolicyGroupId[] = ["all"];
  if (isIoTDevice(c)) groups.push("iot");
  if (c.kind === "camera") groups.push("camera");
  if (/^esp[-_]/i.test(c.hostname || "") || /^esp[-_]/i.test(c.name || "")) groups.push("esp");
  if (PHONE_KINDS.has(c.kind)) groups.push("phone");
  if (COMPUTER_KINDS.has(c.kind)) groups.push("computer");
  return groups;
}

const GROUP_LABELS: Record<PolicyGroupId, string> = {
  iot: "IoT 设备",
  camera: "摄像头",
  esp: "ESP 设备",
  phone: "手机",
  computer: "电脑 / 平板",
  all: "全部下级设备",
};

export function buildPolicyGroups(clients: ClientDevice[]): PolicyGroup[] {
  const eligible = clients.filter(isRouteGroupEligible);
  return (Object.keys(GROUP_LABELS) as PolicyGroupId[])
    .map((id) => {
      const devices = eligible.filter((c) => policyGroupOf(c).includes(id));
      return { id, label: GROUP_LABELS[id], devices, viaR5c: devices.filter((c) => c.routeViaR5c).length };
    })
    .filter((g) => g.devices.length > 0);
}
