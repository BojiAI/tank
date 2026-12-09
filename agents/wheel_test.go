package agents

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/csv"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestWheelIncludesCanonicalSourcesAndInstallationRecords(t *testing.T) {
	guide, license := []byte("guide"), []byte("license")
	wheel, err := BuildWheel(guide, license)
	if err != nil {
		t.Fatal(err)
	}
	again, err := BuildWheel(guide, license)
	if err != nil || !bytes.Equal(wheel.Data, again.Data) || wheel.SHA256 != fmt.Sprintf("%x", sha256.Sum256(wheel.Data)) {
		t.Fatal("archive or digest is not reproducible", err)
	}
	revised, err := BuildWheel([]byte("new guide"), license)
	if err != nil || revised.Name == wheel.Name {
		t.Fatal("content change must create a new version", err)
	}
	r, err := zip.NewReader(bytes.NewReader(wheel.Data), int64(len(wheel.Data)))
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string][]byte{}
	for _, f := range r.File {
		if _, duplicate := entries[f.Name]; duplicate {
			t.Fatal("duplicate", f.Name)
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		entries[f.Name] = data
	}
	base, ok := strings.CutSuffix(wheel.Name, "-py3-none-any.whl")
	if !ok {
		t.Fatal(wheel.Name)
	}
	info := base + ".dist-info/"
	if _, bundled := entries["example.py"]; bundled {
		t.Fatal("wheel contains a participant strategy")
	}
	if !bytes.Equal(entries["boji_mcp_resources/BOT_SCRIPTS.md"], guide) || !bytes.Equal(entries[info+"licenses/LICENSE"], license) {
		t.Fatal("missing bundled documentation")
	}
	for _, cmd := range []string{"boji-mcp = leqra_mcp:main", "boji-mcp-setup = boji_setup:main", "boji-guest = boji_guest:main"} {
		if !strings.Contains(string(entries[info+"entry_points.txt"]), cmd) {
			t.Fatal("missing executable entry point", cmd)
		}
	}
	starter := string(entries["leqra_mcp.py"])
	meta := string(entries[info+"METADATA"])
	deps := regexp.MustCompile(`(?m)^Requires-Dist: (.+)$`).FindAllStringSubmatch(meta, -1)
	if len(deps) == 0 {
		t.Fatal("wheel missing dependencies")
	}
	declared := regexp.MustCompile(`(?m)^# dependencies = \[(.+)\]$`).FindStringSubmatch(starter)
	if len(declared) != 2 || len(strings.Split(declared[1], ", ")) != len(deps) {
		t.Fatal("wheel and inline dependency lists differ")
	}
	for _, dep := range deps {
		if !strings.Contains(declared[1], strconv.Quote(dep[1])) {
			t.Fatal("inline dependency mismatch:", dep[1])
		}
	}
	rows, err := csv.NewReader(bytes.NewReader(entries[info+"RECORD"])).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		data, found := entries[row[0]]
		if !found {
			t.Fatal("RECORD names missing file", row)
		}
		delete(entries, row[0])
		if row[0] == info+"RECORD" {
			if row[1] != "" || row[2] != "" {
				t.Fatal("unexpected self digest", row)
			}
			continue
		}
		hash := sha256.Sum256(data)
		if row[1] != "sha256="+base64.RawURLEncoding.EncodeToString(hash[:]) || row[2] != strconv.Itoa(len(data)) {
			t.Fatal("RECORD mismatch", row)
		}
		if strings.HasSuffix(row[0], ".py") {
			src, err := sources.ReadFile(row[0])
			if err != nil || !bytes.Equal(data, src) {
				t.Fatal("packaged Python differs from source", row[0])
			}
		}
	}
	if len(entries) > 0 {
		t.Fatal("unrecorded wheel files", len(entries))
	}
}
