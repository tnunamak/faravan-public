//go:build darwin

package processidentity

import (
	"encoding/binary"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func procArgFixture(executable string, args []string) []byte {
	data := make([]byte, 4)
	binary.LittleEndian.PutUint32(data, uint32(len(args)))
	return append(data, []byte(executable+"\x00\x00\x00"+strings.Join(args, "\x00")+"\x00FIXTURE_ENV=not-an-argument\x00")...)
}

func TestDecodeProcArgsPreservesExactArgumentBoundaries(t *testing.T) {
	executable := "/Applications/Synthetic Old.app/Contents/MacOS/node"
	args := []string{executable, "/Applications/Synthetic Old.app/sparekin-coordinator", "--host-config", "/tmp/Synthetic Folder/config.json"}
	for _, want := range [][]string{args, append(append([]string{}, args...), "--extra"), append(append([]string{}, args...), "")} {
		if got := decodeProcArgs(procArgFixture(executable, want)); !reflect.DeepEqual(got, want) {
			t.Fatalf("argv = %q; want %q", got, want)
		}
	}
}

func TestDecodeProcArgsRefusesMalformedOrTruncatedData(t *testing.T) {
	good := procArgFixture("/synthetic/node", []string{"node", "an argument"})
	last := strings.Index(string(good), "FIXTURE_ENV")
	wrongCount := append([]byte{}, good[:last]...)
	binary.LittleEndian.PutUint32(wrongCount, 3)
	for _, data := range [][]byte{nil, good[:3], good[:9], good[:last-1], wrongCount,
		procArgFixture("/synthetic/node", []string{"", "not-node", "one more"}), []byte{0xff, 0xff, 0xff, 0xff, 'x', 0}} {
		if got := decodeProcArgs(data); got != nil {
			t.Fatalf("malformed data decoded as %q", got)
		}
	}
}

func TestReadArgvPermissionErrorLeavesOptionalJSONFieldAbsent(t *testing.T) {
	argv := readArgv(42, func(pid int) ([]byte, error) {
		if pid != 42 {
			t.Fatalf("pid = %d", pid)
		}
		return nil, unix.EPERM
	})
	if argv != nil {
		t.Fatalf("unavailable argv = %#v", argv)
	}
	body, err := json.Marshal(Identity{Boot: "darwin:synthetic", Start: "123", State: "live", Argv: argv})
	if err != nil || string(body) != `{"boot":"darwin:synthetic","start":"123","state":"live"}` {
		t.Fatalf("identity JSON = %s, error = %v", body, err)
	}
}
