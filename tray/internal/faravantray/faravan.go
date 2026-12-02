// Package faravantray is the small boundary between the native Faravan tray
// helper and the local v1 app. It owns no lending logic.
package faravantray

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode"
)

const defaultPollInterval = 2 * time.Second

// VisualState is the small visual vocabulary exposed by the tray icon.
type VisualState string

const (
	VisualActive    VisualState = "active"
	VisualIdle      VisualState = "idle"
	VisualAttention VisualState = "attention"
	VisualPaused    VisualState = "paused"
	VisualError     VisualState = "error"
)

// HomePath mirrors lib/local-state.mjs configHome().
func HomePath() (string, error) {
	if home := os.Getenv("FARAVAN_HOME"); home != "" {
		return home, nil
	}
	if home := os.Getenv("SPAREKIN_HOME"); home != "" {
		return home, nil
	}
	if home := os.Getenv("FARAVAN_DATA_HOME"); home != "" {
		if !filepath.IsAbs(home) {
			return "", fmt.Errorf("FARAVAN_DATA_HOME must be absolute")
		}
		return home, nil
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("find user home for Faravan: %w", err)
	}
	channel, channelErr := installedChannel()
	if channelErr != nil {
		return "", channelErr
	}
	if channel.ID != "" && channel.ID != "stable" {
		if runtime.GOOS == "darwin" {
			return filepath.Join(userHome, "Library", "Application Support", channel.DataFolder), nil
		}
		if runtime.GOOS == "windows" {
			base := windowsDataBase(os.Getenv("LOCALAPPDATA"), userHome)
			return filepath.Join(base, channel.DataFolder), nil
		}
		base := os.Getenv("XDG_DATA_HOME")
		if base == "" || !filepath.IsAbs(base) {
			base = filepath.Join(userHome, ".local", "share")
		}
		return filepath.Join(base, channel.DataFolder), nil
	}
	candidates := []string{filepath.Join(userHome, ".sparekin"), filepath.Join(userHome, ".waspflow", "federation"), filepath.Join(userHome, ".faravan")}
	var empty, populated, conflict string
	for _, candidate := range candidates {
		state, err := committedHomeState(candidate)
		if err != nil {
			return "", err
		}
		if state == 2 {
			if populated == "" {
				populated = candidate
			} else if conflict == "" {
				conflict = candidate
			}
		} else if state == 1 && empty == "" {
			empty = candidate
		}
	}
	if conflict != "" {
		return "", fmt.Errorf("conflicting committed device state at %s and %s; set FARAVAN_HOME explicitly to choose a device home. Both directories were left unchanged", populated, conflict)
	}
	if populated != "" {
		return populated, nil
	}
	if empty != "" {
		return empty, nil
	}
	info, err := homePathStat(candidates[0])
	if err != nil {
		return "", err
	}
	if info != nil {
		return candidates[0], nil
	}
	return candidates[2], nil
}

// homePathStat treats a missing leaf as absent only after checking its ancestors.
func homePathStat(path string) (os.FileInfo, error) {
	parent := filepath.Dir(path)
	if parent != path {
		ancestor, err := homePathStat(parent)
		if err != nil {
			return nil, err
		}
		if ancestor != nil && ancestor.Mode()&os.ModeSymlink != 0 {
			ancestor, err = os.Stat(parent)
			if err != nil {
				return nil, fmt.Errorf("unknown device home ancestor %s: %w", parent, err)
			}
		}
		if ancestor != nil && !ancestor.IsDir() {
			return nil, fmt.Errorf("invalid device home ancestor: %s", parent)
		}
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	return info, err
}

// committedHomeState returns 0 for absent, 1 for empty, and 2 for populated.
func committedHomeState(home string) (int, error) {
	for _, part := range []struct {
		path string
		file bool
	}{
		{home, false},
		{filepath.Join(home, "v1"), false},
		{filepath.Join(home, "v1", "state.json"), true},
	} {
		info, err := homePathStat(part.path)
		if err != nil {
			return 0, err
		}
		if info == nil {
			return 0, nil
		}
		if (!part.file && !info.IsDir()) || (part.file && !info.Mode().IsRegular()) {
			return 0, fmt.Errorf("invalid device home path: %s", part.path)
		}
	}
	data, err := os.ReadFile(filepath.Join(home, "v1", "state.json"))
	if err != nil {
		return 0, err
	}
	var record map[string]json.RawMessage
	if err := json.Unmarshal(data, &record); err != nil {
		return 0, fmt.Errorf("invalid committed device state at %s: %w", home, err)
	}
	var version float64
	var circles []json.RawMessage
	versionErr := json.Unmarshal(record["version"], &version)
	circlesErr := json.Unmarshal(record["circles"], &circles)
	if versionErr != nil || version != 1 || circlesErr != nil || circles == nil {
		return 0, fmt.Errorf("invalid committed device state at %s; refusing home selection", home)
	}
	if len(circles) > 0 {
		return 2, nil
	}
	return 1, nil
}

type channelFile struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	DataFolder       string `json:"dataFolder"`
	BundleID         string `json:"bundleId"`
	HelperBundleID   string `json:"helperBundleId"`
	LaunchAgentLabel string `json:"launchAgentLabel"`
	LinuxPrefix      string `json:"linuxPrefix"`
}

func validChannel(ch channelFile) bool {
	fields := []string{ch.ID, ch.Name, ch.DataFolder, ch.BundleID, ch.HelperBundleID, ch.LaunchAgentLabel, ch.LinuxPrefix}
	for _, field := range fields {
		if strings.TrimSpace(field) == "" || field != strings.TrimSpace(field) || hasChannelControl(field) {
			return false
		}
	}
	if !validBundleID(ch.BundleID) || !validBundleID(ch.HelperBundleID) {
		return false
	}
	if ch.ID != strings.TrimSpace(ch.ID) || strings.Contains(ch.DataFolder, "..") || strings.HasSuffix(ch.DataFolder, ".") || strings.HasSuffix(ch.DataFolder, " ") {
		return false
	}
	for i, r := range ch.DataFolder {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || strings.ContainsRune(" ._+-", r)) {
			return false
		}
		if i == 0 && !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || strings.ContainsRune("._+-", r)) {
			return false
		}
	}
	if ch.ID == "stable" {
		return ch.Name == "Faravan" && ch.DataFolder == ".faravan" && ch.BundleID == "com.sparekin.app" &&
			ch.HelperBundleID == "com.sparekin.app.notify" && ch.LaunchAgentLabel == "com.sparekin.agent" && ch.LinuxPrefix == "faravan"
	}
	return true
}

func validBundleID(value string) bool {
	parts := strings.Split(value, ".")
	if len(parts) < 2 {
		return false
	}
	for _, part := range parts {
		if part == "" {
			return false
		}
		for _, r := range part {
			if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

func hasChannelControl(value string) bool {
	for _, r := range value {
		if unicode.IsControl(r) && (r <= 0x1f || r == 0x7f) {
			return true
		}
	}
	return false
}

func absoluteWindowsPath(value string) bool {
	if len(value) >= 3 && ((value[0] >= 'A' && value[0] <= 'Z' || value[0] >= 'a' && value[0] <= 'z') && value[1] == ':' && (value[2] == '\\' || value[2] == '/')) {
		return true
	}
	unc := strings.ReplaceAll(value, "/", `\`)
	if !strings.HasPrefix(unc, `\\`) {
		return false
	}
	parts := strings.Split(unc[2:], `\`)
	return len(parts) >= 2 && parts[0] != "" && parts[1] != ""
}

func windowsDataBase(localAppData, home string) string {
	if absoluteWindowsPath(localAppData) {
		return localAppData
	}
	return filepath.Join(home, "AppData", "Local")
}

func installedChannel() (channelFile, error) {
	exe, err := os.Executable()
	if err != nil {
		return channelFile{}, nil
	}
	return channelBeside(exe)
}

// channelBeside gives the installed app's channel.json authority over stray
// metadata beside a Mac executable. Wrong-layout-only metadata is an error.
func channelBeside(exe string) (channelFile, error) {
	dir := filepath.Dir(exe)
	adjacent := filepath.Join(dir, "channel.json")
	macResources := filepath.Join(dir, "..", "Resources", "sparekin", "channel.json")
	expected, alternate := adjacent, macResources
	if filepath.Base(dir) == "MacOS" {
		expected, alternate = macResources, adjacent
	}
	channelAt := func(path string) (channelFile, bool, error) {
		data, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			return channelFile{}, false, nil
		}
		if err != nil {
			return channelFile{}, false, fmt.Errorf("read channel metadata %s: %w", path, err)
		}
		var ch channelFile
		if err := json.Unmarshal(data, &ch); err != nil {
			return channelFile{}, true, fmt.Errorf("invalid channel metadata at %s: %w", path, err)
		}
		if !validChannel(ch) {
			return channelFile{}, true, fmt.Errorf("invalid channel metadata at %s: expected a complete channel identity with a safe dataFolder", path)
		}
		return ch, true, nil
	}
	ch, found, err := channelAt(expected)
	if err != nil {
		return channelFile{}, err
	}
	if found {
		return ch, nil
	}
	_, otherFound, err := channelAt(alternate)
	if err != nil {
		return channelFile{}, err
	}
	if otherFound {
		return channelFile{}, fmt.Errorf("channel metadata exists only at the wrong layout: %s", alternate)
	}
	return channelFile{}, nil
}

// TooltipForVisualState gives every visual state an accessible text equivalent.
func TooltipForVisualState(state VisualState) string {
	switch state {
	case VisualActive:
		return "Faravan — On or finishing a job"
	case VisualIdle:
		return "Faravan — Off or paused"
	case VisualPaused:
		return "Faravan — Paused"
	case VisualError:
		return "Faravan — Status needs attention"
	default:
		return "Faravan — Needs you"
	}
}

func localURL(port int, endpoint string) string {
	return fmt.Sprintf("http://127.0.0.1:%d%s", port, endpoint)
}

// PollInterval exposes the intentionally low-frequency ambient polling rate.
func PollInterval() time.Duration { return defaultPollInterval }
