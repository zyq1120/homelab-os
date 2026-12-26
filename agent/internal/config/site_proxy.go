package config

import "strings"

// SpeedTestConfig tunes the WAN and proxy speed tests for one site.
type SpeedTestConfig struct {
	// ServerID is a preferred speedtest.net server. Empty picks one automatically.
	ServerID string `json:"serverId,omitempty"`
	// StrictServer forbids falling back to an automatic server when the
	// chosen one fails (user picked this node explicitly).
	StrictServer bool `json:"strictServer,omitempty"`
	// PreferredRegions are lowercase city or province words that rank servers of the
	// site's own carrier when the preferred server is unavailable.
	PreferredRegions []string `json:"preferredRegions,omitempty"`
	// ProxyGroup is a mihomo Selector reserved for speed tests. It is switched for the
	// test and restored afterwards. Without it only latency is measured.
	ProxyGroup string `json:"proxyGroup,omitempty"`
	// ContractDownMbps / ContractUpMbps are the carrier plan rates used
	// for the achievement percentage on WAN results. Zero means default:
	// 1000 Mbps down, and the SQM cake upload limit up (when configured).
	ContractDownMbps float64 `json:"contractDownMbps,omitempty"`
	ContractUpMbps   float64 `json:"contractUpMbps,omitempty"`
}

// RuijieConfig points at a downstream Ruijie gateway's local eWeb API.
// The admin password is read from PasswordFile (mode 600) at runtime and
// never stored in site.json or the repository.
type RuijieConfig struct {
	BaseURL      string `json:"baseUrl,omitempty"`      // e.g. http://192.168.110.1
	PasswordFile string `json:"passwordFile,omitempty"` // default <dataDir>/ruijie.pass
}

// ZteAPConfig points at a downstream ZTE AP whose factory Telnet shell
// reports associated WiFi stations for per-AP attribution. The web
// password is read from PasswordFile (mode 600); HelperPath is the
// zteonu binary used to refresh temporary factory credentials.
type ZteAPConfig struct {
	Host         string `json:"host,omitempty"`
	Label        string `json:"label,omitempty"`
	SSID         string `json:"ssid,omitempty"`
	PasswordFile string `json:"passwordFile,omitempty"` // default <dataDir>/zte.pass
	HelperPath   string `json:"helperPath,omitempty"`   // default <dataDir>/zteonu
	Iface        string `json:"iface,omitempty"`        // default eth2
	// MeshChildren are sub-APs behind the main AP (operator-confirmed).
	// They exist so the topology shows the real Mesh hierarchy instead
	// of a flat list. A child with PasswordFile set is also collected
	// directly over its own factory Telnet for station RSSI/band.
	MeshChildren []ZteMeshChild `json:"meshChildren,omitempty"`
}

type ZteMeshChild struct {
	Host   string `json:"host"`
	MAC    string `json:"mac,omitempty"`
	Label  string `json:"label,omitempty"`
	Model  string `json:"model,omitempty"`
	Note   string `json:"note,omitempty"`
	Source string `json:"source,omitempty"`
	// WebUser/WebPasswordFile enable direct station collection from
	// this sub-AP (factory Telnet via the zteonu helper). The web
	// password lives in a 600-permission file, never in the repo.
	WebUser         string `json:"webUser,omitempty"`
	WebPasswordFile string `json:"webPasswordFile,omitempty"`
}

// ProxyViewConfig describes how the console presents this site's proxy groups.
// Group names are compared without a leading emoji and without case.
type ProxyViewConfig struct {
	ExpandedGroups []string          `json:"expandedGroups,omitempty"` // opened by default
	HiddenGroups   []string          `json:"hiddenGroups,omitempty"`   // helper groups, folded away
	NodeProviders  map[string]string `json:"nodeProviders,omitempty"`  // word in a node name -> hosting provider
}

// GatewayDeviceLabel names the gateway in speed-test history.
func (s *SiteConfig) GatewayDeviceLabel() string {
	label := DefaultRouterLabel
	if s != nil && s.RouterLabel != "" {
		label = s.RouterLabel
	}
	return strings.TrimSuffix(label, "本机")
}

// LatencyProxyGroups are the mihomo groups used to measure sites behind the proxy.
func (s *SiteConfig) LatencyProxyGroups() []string {
	if s == nil || len(s.ProbeTargets.ProxyGroups) == 0 {
		return []string{"GLOBAL"}
	}
	return s.ProbeTargets.ProxyGroups
}

// ProxyNodeConfig describes the upstream proxy node whose free period ends.
type ProxyNodeConfig struct {
	Label       string `json:"label,omitempty"`
	ExpiryDate  string `json:"expiryDate,omitempty"` // YYYY-MM-DD
	Host        string `json:"host,omitempty"`
	Port        int    `json:"port,omitempty"`
	BackupLabel string `json:"backupLabel,omitempty"`
}

// DeviceAlertsConfig tunes anomaly detection thresholds.
type DeviceAlertsConfig struct {
	UploadSurgeMbps float64 `json:"uploadSurgeMbps,omitempty"`
	NightTotalMbps  float64 `json:"nightTotalMbps,omitempty"`
	CooldownMinutes int     `json:"cooldownMinutes,omitempty"`
}

// SpeedScheduleConfig is the daily automatic WAN speed test.
type SpeedScheduleConfig struct {
	Enabled *bool `json:"enabled,omitempty"`
	Hour    int   `json:"hour,omitempty"`
	Minute  int   `json:"minute,omitempty"`
}
