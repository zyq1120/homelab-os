// Friendly display names for collected device hostnames.
// The raw collected name is never discarded: callers keep it in
// `hostname` (list subtitle / detail / search), this only decides the
// short primary name shown first.

const RULES: Array<[RegExp, string]> = [
  [/^chuangmi\.camera/i, "创米摄像头"],
  [/ja_ipc|ipcamera|^ipc[-_]/i, "摄像头"],
  [/camera|hikvision|dahua|ezviz|imou|reolink/i, "摄像头"],
  [/miaisoundbox[-_]?lx06/i, "小爱音箱 LX06"],
  [/miaisoundbox|soundbox|xiaoai/i, "小爱音箱"],
  [/cuco-plug/i, "小米智能插座"],
  [/smart-?plug|sonoff|shelly|tasmota/i, "智能插座"],
  [/mib\w*-washer|washer|washing/i, "米家洗衣机"],
  [/^esp[-_]([0-9a-f]{4,})$/i, "ESP 智能设备"],
  [/^esp[-_]/i, "ESP 智能设备"],
  [/^desktop-/i, "Windows 电脑"],
  [/^laptop-/i, "笔记本电脑"],
  [/^xiaomi-(\d+)-pro-max$/i, "小米 $1 Pro Max"],
  [/^xiaomi-(\d+)-pro$/i, "小米 $1 Pro"],
  [/^redmi[- ]?note[- ]?(\d+)/i, "Redmi Note $1"],
  [/^honor[- ]?(\d+)/i, "荣耀 $1"],
  [/^iphone[- ]?(\d+)(?:[- ]?(pro|max|plus))?/i, "iPhone $1"],
  [/^ipad/i, "iPad"],
  [/^macbook/i, "MacBook"],
  [/istoreos/i, "主路由 R5C"],
  [/roborock|vacuum/i, "扫地机器人"],
  [/yeelink|yeelight/i, "智能灯"],
  [/fridge|refrigerator/i, "冰箱"],
  [/^mi(tv|box)/i, "小米电视/盒子"],
];

/** Split a backend label "友好名 · 原始名" into its parts. */
export function splitDeviceLabel(label: string): { friendly: string; raw: string } {
  const s = (label || "").trim();
  const idx = s.indexOf(" · ");
  if (idx > 0) {
    const friendly = s.slice(0, idx).trim();
    const raw = s.slice(idx + 3).trim();
    if (friendly && raw && raw !== "*" && !/^\d+\.\d+\.\d+\.\d+$/.test(raw)) {
      return { friendly: shortenFriendly(friendly), raw };
    }
    if (friendly) return { friendly: shortenFriendly(friendly), raw: "" };
  }
  return { friendly: "", raw: s === "*" ? "" : s };
}

function shortenFriendly(s: string): string {
  return s
    .replace(/^中兴路由器 AP.*$/, "中兴路由器 AP")
    .replace(/^主路由 R5C.*$/, "主路由 R5C")
    .replace(/^(疑似)?IoT 智能设备$/, "IoT 智能设备")
    .trim();
}

/**
 * Primary display name for a device. `label` may be a backend label
 * ("摄像头 · chuangmi.camera.040a02") or a bare collected hostname.
 * Returns "" when nothing meaningful can be derived (caller falls
 * back to IP/MAC). The original name stays available via
 * splitDeviceLabel(label).raw or the untouched hostname field.
 */
export function friendlyDeviceName(label: string): string {
  const { friendly, raw } = splitDeviceLabel(label);
  if (friendly) {
    // Prefer the specific rule name over a generic backend category
    // (创米摄像头 beats 摄像头), keep backend name otherwise.
    const ruled = ruleName(raw);
    if (ruled && ruled.length > friendly.length && ruled.includes(friendly)) return ruled;
    return friendly;
  }
  return ruleName(raw) || raw;
}

function ruleName(raw: string): string {
  if (!raw) return "";
  for (const [re, name] of RULES) {
    const m = raw.match(re);
    if (m) return name.replace("$1", m[1] ?? "").trim();
  }
  return "";
}
