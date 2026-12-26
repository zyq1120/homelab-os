package main

import "strings"

// Automatic IoT/device identification shared by Ruijie downstream
// terminals and R5C local clients. Three evidence layers, strongest
// first: DHCP hostname patterns (确定), MAC OUI vendor (推测), and
// traffic shape (推测). Vendor alone never decides a category; an
// unknown hostname gets the most likely type plus the evidence, never
// a fabricated certainty.

type deviceClass struct {
	Label      string
	Kind       string
	Vendor     string
	Confidence string // "确定" | "推测"
	Evidence   string
}

type hostRule struct {
	patterns []string
	label    string
	kind     string
}

var hostRules = []hostRule{
	{[]string{"chuangmi.camera", "ipcamera", "ja_ipc", "ipc-", "_ipc", "camera", "hikvision", "dahua", "ezviz", "imou", "reolink", "tapocam", "v380", "yoosee"}, "摄像头", "camera"},
	{[]string{"miaisooundbox", "miaisoundbox", "soundbox", "xiaoai", "echo-", "homepod", "google-home", "nest-mini"}, "智能音箱", "speaker"},
	{[]string{"cuco-plug", "smart-plug", "smartplug", "sonoff", "shelly", "tasmota", "plug"}, "智能插座/开关", "smart-plug"},
	{[]string{"washer", "washing"}, "洗衣机", "washer"},
	{[]string{"fridge", "refrigerator"}, "冰箱", "appliance"},
	{[]string{"aircondition", "air-condition", "acpartner", "midea-ac", "gree"}, "空调", "appliance"},
	{[]string{"roborock", "robot-vacuum", "vacuum", "sweep"}, "扫地机器人", "appliance"},
	{[]string{"yeelink", "yeelight", "smart-light", "bulb", "lamp"}, "智能灯", "iot"},
	{[]string{"mijia", "miio", "lumi.", "aqara", "tuya", "smartlife", "ewelink", "zigbee", "gateway-mi"}, "米家/涂鸦智能设备", "iot"},
	{[]string{"esp_", "esp-", "esp32", "esp8266"}, "ESP 智能设备", "iot"},
	{[]string{"realme", "oppo", "vivo", "redmi", "xiaomi-", "mi-", "honor", "huawei-p", "mate", "galaxy", "pixel", "oneplus", "iqoo"}, "手机", "phone"},
	{[]string{"iphone"}, "iPhone", "iphone"},
	{[]string{"ipad"}, "iPad", "tablet"},
	{[]string{"macbook", "mbp"}, "MacBook", "macbook"},
	{[]string{"desktop-", "laptop", "thinkpad", "dell-", "hp-", "lenovo", "surface"}, "电脑", "pc-tower"},
	{[]string{"appletv", "apple-tv", "chromecast", "firetv", "mitv", "mi-tv", "smarttv", "bravia", "webos"}, "电视/盒子", "tv"},
	{[]string{"printer", "epson", "canon-", "brother"}, "打印机", "printer"},
	{[]string{"nas", "synology", "qnap", "diskstation"}, "NAS", "nas"},
	{[]string{"watch", "band-"}, "手表/手环", "iot"},
}

// OUI vendor blocks for common IoT/phone/network hardware. Generic
// vendor identification only; no household identity hardcoded.
var ouiVendors = map[string]string{
	"94f827": "创米 Imilab", "607ea4": "创米 Imilab",
	"b850d8": "小米", "4cc64c": "小米", "58b623": "小米", "b460ed": "小米",
	"64cc2e": "小米", "f8a45f": "小米", "28e31f": "小米", "d4970b": "小米",
	"8cdc02": "中兴 ZTE", "cc29bd": "中兴 ZTE", "08aa89": "中兴 ZTE",
	"d4d7cf": "realme", "3cc5dd": "高盛达", "44291e": "AltoBeam",
	"48d890": "FN-LINK", "2cdd5f": "iComm",
	"dc4f22": "乐鑫 Espressif", "c44f33": "乐鑫 Espressif",
	"840d8e": "乐鑫 Espressif", "cc50e3": "乐鑫 Espressif",
	"ecfabc": "乐鑫 Espressif", "a4cf12": "乐鑫 Espressif", "30aea4": "乐鑫 Espressif",
	"18fe34": "乐鑫 Espressif", "5ccf7f": "乐鑫 Espressif", "bcddc2": "乐鑫 Espressif",
	"50c7bf": "TP-Link", "a842a1": "TP-Link", "ec086b": "TP-Link",
	"001b11": "D-Link", "1cbdb9": "D-Link",
	"0022b0": "D-Link", "f0b429": "华为", "ac85a9": "华为", "e468a3": "华为",
	"3c5a37": "Google", "f4f5d8": "Google", "54607e": "Google",
	"b827eb": "树莓派", "dca632": "树莓派", "e45f01": "树莓派",
	"001132": "Synology", "00089b": "QNAP",
	"44d9e7": "Ubiquiti", "788a20": "Ubiquiti", "fcecda": "Ubiquiti",
	"001e06": "Wyze", "2cfda1": "涂鸦 Tuya", "10d07a": "涂鸦 Tuya",
	"68c63a": "涂鸦 Tuya", "d8f15b": "涂鸦 Tuya",
	"7c2c67": "Sonoff/易微联", "e868e7": "Sonoff/易微联",
	"001a2b": "海康威视", "bcad28": "海康威视", "c056e3": "大华",
	"3c1e04": "大华", "e0508b": "萤石 EZVIZ",
	"accf23": "美的 Midea", "786a89": "美的 Midea",
	"001a7d": "格力 Gree", "f4c714": "海尔 Haier",
}

// Vendors whose hardware is almost always an IoT endpoint; used only
// as 推测 evidence when the hostname says nothing.
var iotVendors = map[string]bool{
	"乐鑫 Espressif": true, "涂鸦 Tuya": true, "Sonoff/易微联": true,
	"创米 Imilab": true, "FN-LINK": true, "iComm": true, "高盛达": true,
	"AltoBeam": true,
}

func ouiOf(mac string) string {
	s := strings.ToLower(strings.NewReplacer(":", "", "-", "", " ", "").Replace(mac))
	if len(s) > 6 {
		s = s[:6]
	}
	return s
}

// classifyDevice identifies one terminal. upBps/downBps are the
// current traffic snapshot (0 when unknown).
func classifyDevice(name, mac string, upBps, downBps int64) deviceClass {
	vendor := ouiVendors[ouiOf(mac)]
	n := strings.ToLower(strings.TrimSpace(name))
	nameless := n == "" || n == "*" || isRuijieIPName(n)

	if strings.Contains(n, "istoreos") {
		return deviceClass{"主路由 R5C（eth2 上联）", "router-ap", vendor, "确定", "主机名 istoreos"}
	}
	if vendor == "中兴 ZTE" {
		// Owner-confirmed: ZTE-OUI terminals downstream of the Ruijie
		// gateway are router APs broadcasting the household WiFi.
		return deviceClass{"中兴路由器 AP · 发射 WiFi", "router-ap", vendor, "确定", "中兴 OUI + 户主确认"}
	}
	if !nameless {
		for _, r := range hostRules {
			for _, p := range r.patterns {
				if strings.Contains(n, p) {
					label := r.label + " · " + name
					if r.kind == "phone" {
						brand := vendor
						if brand == "" {
							brand = p
						}
						label = brand + " 手机 · " + name
					}
					if r.kind == "washer" && (vendor == "小米" || strings.HasPrefix(n, "mib")) {
						label = "米家洗衣机 · " + name
					}
					if r.kind == "speaker" && strings.Contains(n, "miai") {
						label = "小米小爱音箱 · " + name
					}
					if r.kind == "smart-plug" && strings.Contains(n, "cuco") {
						label = "小米智能插座 · " + name
					}
					return deviceClass{label, r.kind, vendor, "确定", "主机名匹配 " + p}
				}
			}
		}
	}
	// Traffic shape: sustained upload-dominant = camera-like;
	// tiny symmetric traffic = IoT heartbeat. Guess only.
	if upBps >= 50_000 && upBps > downBps*2 {
		return deviceClass{"疑似摄像头 · " + displayName(name, vendor), "camera", vendor, "推测", "上行持续占优（摄像头流量特征）"}
	}
	if vendor == "realme" {
		return deviceClass{"realme 手机 · " + displayName(name, vendor), "phone", vendor, "推测", "realme OUI 厂商"}
	}
	if vendor == "小米" {
		return deviceClass{"小米智能设备 · " + displayName(name, vendor), "iot", vendor, "推测", "小米 OUI 厂商"}
	}
	if iotVendors[vendor] {
		return deviceClass{"IoT 智能设备 · " + displayName(name, vendor), "iot", vendor, "推测", vendor + " 芯片厂商（多为 IoT 配件）"}
	}
	if upBps+downBps > 0 && upBps+downBps < 10_000 {
		return deviceClass{"疑似 IoT 设备 · " + displayName(name, vendor), "iot", vendor, "推测", "低速小流量（心跳特征）"}
	}
	if vendor != "" {
		return deviceClass{"未知设备（" + vendor + "）", "iot", vendor, "推测", "仅 OUI 厂商 " + vendor}
	}
	if !nameless {
		return deviceClass{name, "iot", vendor, "推测", "主机名无匹配模式"}
	}
	return deviceClass{"未知设备", "iot", vendor, "推测", "无主机名、无 OUI 厂商"}
}

func displayName(name, vendor string) string {
	if name != "" && name != "*" && !isRuijieIPName(name) {
		return name
	}
	if vendor != "" {
		return vendor
	}
	return "未命名"
}
