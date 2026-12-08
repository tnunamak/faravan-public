//go:build darwin

package processidentity

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"path/filepath"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

type Identity struct {
	Boot  string   `json:"boot"`
	Start string   `json:"start"`
	State string   `json:"state"`
	Argv  []string `json:"argv,omitempty"`
}

func Read(pid int) (Identity, error) {
	process, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return Identity{}, err
	}
	if process == nil || process.Proc.P_pid != int32(pid) {
		return Identity{}, unix.ESRCH
	}
	boot, err := unix.Sysctl("kern.bootsessionuuid")
	if err != nil || boot == "" {
		return Identity{}, fmt.Errorf("cannot read boot identity: %v", err)
	}
	state := "live"
	if process.Proc.P_stat == 5 {
		state = "Z"
	}
	start := process.Proc.P_starttime
	if start.Sec <= 0 || start.Usec < 0 || start.Usec >= 1000000 {
		return Identity{}, fmt.Errorf("unknown process birth")
	}
	identity := Identity{Boot: "darwin:" + boot, Start: fmt.Sprintf("%d", start.Sec*1000000+int64(start.Usec)), State: state}
	if state == "live" {
		argv := readArgv(pid, func(pid int) ([]byte, error) {
			return unix.SysctlRaw("kern.procargs2", pid)
		})
		if argv != nil {
			// Do not combine one process's birth with another process's argv.
			again, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
			if err == nil && again != nil && again.Proc.P_pid == int32(pid) &&
				again.Proc.P_starttime == start && again.Proc.P_stat != 5 {
				identity.Argv = argv
			}
		}
	}
	return identity, nil
}

func readArgv(pid int, query func(int) ([]byte, error)) []string {
	data, err := query(pid)
	if err != nil {
		return nil // Permission, disappearance, or unavailable sysctl is not an empty argv.
	}
	return decodeProcArgs(data)
}

// KERN_PROCARGS2 on arm64/amd64 Darwin: native int argc, NUL-terminated
// executable path, NUL padding, argc NUL-terminated arguments, then environment.
// Never parse or return the trailing environment.
func decodeProcArgs(data []byte) []string {
	if len(data) < 5 {
		return nil
	}
	argc := int32(binary.LittleEndian.Uint32(data[:4]))
	data = data[4:]
	end := bytes.IndexByte(data, 0)
	if argc <= 0 || end <= 0 || !utf8.Valid(data[:end]) {
		return nil
	}
	executable := string(data[:end])
	if !filepath.IsAbs(executable) {
		return nil
	}
	data = bytes.TrimLeft(data[end+1:], "\x00")
	if int64(argc) > int64(len(data)) {
		return nil
	}
	argv := make([]string, 0, int(argc))
	for i := int32(0); i < argc; i++ {
		end = bytes.IndexByte(data, 0)
		if end < 0 || !utf8.Valid(data[:end]) {
			return nil
		}
		arg := string(data[:end])
		// An empty or overwritten argv[0] is indistinguishable from padding.
		// Be conservative for this identity helper rather than shifting into env.
		if i == 0 && (arg == "" || filepath.Base(arg) != filepath.Base(executable)) {
			return nil
		}
		argv = append(argv, arg)
		data = data[end+1:]
	}
	return argv
}
