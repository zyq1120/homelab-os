package main

// Mesh AP settings: per-AP web username/password, one-click factory
// Telnet (zteonu helper), and auto-collect toggle. Passwords are
// written to 600-permission files in the data directory and are never
// returned by the API or stored in the repository. Non-secret
// overrides (username, auto-collect) live in mesh-aps.json next to
// them, so the settings page works without editing site.json.

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type meshAPOverride struct {
	WebUser     string `json:"webUser,omitempty"`
	AutoCollect *bool  `json:"autoCollect,omitempty"`
}

var meshAPMu sync.Mutex

func meshAPOverridesPath() string { return filepath.Join(activeDataDir(), "mesh-aps.json") }

func loadMeshAPOverrides() map[string]meshAPOverride {
	out := map[string]meshAPOverride{}
	if b, err := os.ReadFile(meshAPOverridesPath()); err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return out
}

func saveMeshAPOverrides(m map[string]meshAPOverride) error {
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(meshAPOverridesPath(), b, 0o600)
}

// meshAPEntry is one AP row for the settings page (no password).
type meshAPEntry struct {
	Host        string `json:"host"`
	Label       string `json:"label"`
	Model       string `json:"model,omitempty"`
	Role        string `json:"role"` // controller | agent
	WebUser     string `json:"webUser"`
	HasPassword bool   `json:"hasPassword"`
	TelnetOpen  bool   `json:"telnetOpen"`
	AutoCollect bool   `json:"autoCollect"`
	passFile    string
}

func telnetPortOpen(host string) bool {
	c, err := net.DialTimeout("tcp", net.JoinHostPort(host, "23"), 1500*time.Millisecond)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

func (a *Agent) meshAPEntries() []meshAPEntry {
	cfg := a.siteConfig().ZteAP
	overrides := loadMeshAPOverrides()
	host, label, _, passFile, _, _, _ := a.zteAPConfig()
	entries := []meshAPEntry{{Host: host, Label: label, Role: "controller",
		WebUser: "user", passFile: passFile, AutoCollect: true}}
	for _, ch := range cfg.MeshChildren {
		h := strings.TrimSpace(ch.Host)
		if h == "" {
			continue
		}
		pf := strings.TrimSpace(ch.WebPasswordFile)
		if pf == "" {
			pf = "zte-" + strings.ReplaceAll(h, ".", "-") + ".pass"
		}
		if !filepath.IsAbs(pf) {
			pf = filepath.Join(activeDataDir(), pf)
		}
		lbl := ch.Label
		if lbl == "" {
			lbl = "中兴 Mesh 子 AP " + h
		}
		entries = append(entries, meshAPEntry{Host: h, Label: lbl, Model: ch.Model,
			Role: "agent", WebUser: ch.WebUser, passFile: pf, AutoCollect: true})
	}
	for i := range entries {
		if ov, ok := overrides[entries[i].Host]; ok {
			if ov.WebUser != "" {
				entries[i].WebUser = ov.WebUser
			}
			if ov.AutoCollect != nil {
				entries[i].AutoCollect = *ov.AutoCollect
			}
		}
		if entries[i].WebUser == "" {
			entries[i].WebUser = "user"
		}
		if _, err := os.Stat(entries[i].passFile); err == nil {
			entries[i].HasPassword = true
		}
		entries[i].TelnetOpen = telnetPortOpen(entries[i].Host)
	}
	return entries
}

// meshAPAutoCollect reports whether direct collection is enabled.
func meshAPAutoCollect(host string) bool {
	ov, ok := loadMeshAPOverrides()[host]
	return !ok || ov.AutoCollect == nil || *ov.AutoCollect
}

// meshAPWebUser returns the override username for a host, if set.
func meshAPWebUser(host, fallback string) string {
	if ov, ok := loadMeshAPOverrides()[host]; ok && ov.WebUser != "" {
		return ov.WebUser
	}
	return fallback
}

func (a *Agent) registerMeshAPRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/v1/mesh-aps", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"aps": a.meshAPEntries()})
	})
	mux.HandleFunc("/api/v1/mesh-aps/save", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		var req struct {
			Host        string `json:"host"`
			WebUser     string `json:"webUser"`
			Password    string `json:"password"`
			AutoCollect *bool  `json:"autoCollect"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeAPIError(w, http.StatusBadRequest, "bad_request", "invalid json")
			return
		}
		meshAPMu.Lock()
		defer meshAPMu.Unlock()
		var entry *meshAPEntry
		entries := a.meshAPEntries()
		for i := range entries {
			if entries[i].Host == req.Host {
				entry = &entries[i]
			}
		}
		if entry == nil {
			writeAPIError(w, http.StatusNotFound, "not_found", "unknown AP host")
			return
		}
		if req.Password != "" {
			if err := os.WriteFile(entry.passFile, []byte(req.Password), 0o600); err != nil {
				writeAPIError(w, http.StatusInternalServerError, "write_failed", err.Error())
				return
			}
			_ = os.Chmod(entry.passFile, 0o600)
		}
		overrides := loadMeshAPOverrides()
		ov := overrides[req.Host]
		if req.WebUser != "" {
			ov.WebUser = req.WebUser
		}
		if req.AutoCollect != nil {
			ov.AutoCollect = req.AutoCollect
		}
		overrides[req.Host] = ov
		if err := saveMeshAPOverrides(overrides); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "write_failed", err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true, "aps": a.meshAPEntries()})
	})
	mux.HandleFunc("/api/v1/mesh-aps/telnet", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeAPIError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		var req struct {
			Host string `json:"host"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeAPIError(w, http.StatusBadRequest, "bad_request", "invalid json")
			return
		}
		var entry *meshAPEntry
		entries := a.meshAPEntries()
		for i := range entries {
			if entries[i].Host == req.Host {
				entry = &entries[i]
			}
		}
		if entry == nil {
			writeAPIError(w, http.StatusNotFound, "not_found", "unknown AP host")
			return
		}
		if !entry.HasPassword {
			writeAPIError(w, http.StatusBadRequest, "no_password", "先保存该 AP 的管理密码")
			return
		}
		_, _, _, _, helper, iface, _ := a.zteAPConfig()
		passBytes, err := os.ReadFile(entry.passFile)
		if err != nil {
			writeAPIError(w, http.StatusInternalServerError, "read_failed", err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
		defer cancel()
		// --telnet also saves the permanent factory setting (root
		// login after reboot); the temp Telnet opens immediately.
		cmd := exec.CommandContext(ctx, helper, "-i", entry.Host, "--port", "80",
			"-u", entry.WebUser, "-p", strings.TrimSpace(string(passBytes)),
			"--iface", iface, "--telnet")
		out, runErr := cmd.CombinedOutput()
		open := telnetPortOpen(entry.Host)
		// Never echo helper output: it contains temp credentials.
		_ = out
		msg := "Telnet 已开启"
		if !open {
			msg = "Telnet 未开启，检查用户名密码"
			if runErr != nil {
				msg += "（" + runErr.Error() + "）"
			}
		}
		writeJSON(w, map[string]any{"ok": open, "telnetOpen": open, "message": msg,
			"aps": a.meshAPEntries()})
	})
}
