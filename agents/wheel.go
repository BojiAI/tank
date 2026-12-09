// Package agents builds the downloadable Python MCP from the same sources as the local starter.
package agents

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/csv"
	"fmt"
	"strconv"
)

// Keep development scripts, credentials and tests out of the distribution.
//
//go:embed boji_guest.py boji_setup.py leqra_agent.py leqra_controls.py leqra_identity.py leqra_mcp.py leqra_observation.py leqra_rules.py maze_geometry.py
var sources embed.FS

const distName = "boji_mcp"
const versionPrefix = "0.1.0+r"

const metadata = `Metadata-Version: 2.4
Name: boji-mcp
Version: %s
Summary: Local stdio MCP for BOJI tank agents
License-Expression: MIT
License-File: LICENSE
Requires-Python: >=3.10
Requires-Dist: mcp>=1.9,<2
Requires-Dist: pillow>=10.1,<13
Requires-Dist: websockets>=13,<16

`

const wheelInfo = "Wheel-Version: 1.0\nGenerator: BOJI\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
const entryPoints = "[console_scripts]\nboji-mcp = leqra_mcp:main\nboji-mcp-setup = boji_setup:main\nboji-guest = boji_guest:main\n"

// Wheel is built once for a server instance. SHA256 covers the exact archive bytes.
type Wheel struct {
	Name   string
	SHA256 string
	Data   []byte
}

type wheelFile struct {
	path string
	data []byte
}

// BuildWheel creates a platform-independent wheel with a content-derived version.
// guide and license are the repository's canonical documents embedded by the server.
func BuildWheel(guide, license []byte) (*Wheel, error) {
	if len(guide) == 0 || len(license) == 0 {
		return nil, fmt.Errorf("BOJI MCP wheel needs its CEL guide and license")
	}
	entries, err := sources.ReadDir(".")
	if err != nil {
		return nil, err
	}
	var files []wheelFile
	for _, entry := range entries {
		data, err := sources.ReadFile(entry.Name())
		if err != nil {
			return nil, err
		}
		files = append(files, wheelFile{entry.Name(), data})
	}
	files = append(files, wheelFile{"boji_mcp_resources/BOT_SCRIPTS.md", guide})
	// Embedded entries are sorted by ReadDir. Change the local package version
	// when either executable content, installation metadata or documentation changes.
	hash := sha256.New()
	fmt.Fprintf(hash, "%s%s%s", metadata, wheelInfo, entryPoints)
	hash.Write(license)
	for _, f := range files {
		fmt.Fprintf(hash, "\n%s %x", f.path, sha256.Sum256(f.data))
	}
	version := fmt.Sprintf("%s%x", versionPrefix, hash.Sum(nil)[:6])
	dist := distName + "-" + version
	info := dist + ".dist-info/"
	files = append(files,
		wheelFile{info + "METADATA", []byte(fmt.Sprintf(metadata, version))},
		wheelFile{info + "WHEEL", []byte(wheelInfo)},
		wheelFile{info + "entry_points.txt", []byte(entryPoints)},
		wheelFile{info + "licenses/LICENSE", license},
	)
	data, err := wheelArchive(files, info+"RECORD")
	if err != nil {
		return nil, err
	}
	return &Wheel{Name: dist + "-py3-none-any.whl", SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), Data: data}, nil
}

func wheelArchive(files []wheelFile, recordPath string) ([]byte, error) {
	var archive, record bytes.Buffer
	writer := zip.NewWriter(&archive)
	rows := csv.NewWriter(&record)
	for _, f := range files {
		out, err := writer.Create(f.path)
		if err != nil {
			return nil, err
		}
		if _, err = out.Write(f.data); err != nil {
			return nil, err
		}
		digest := sha256.Sum256(f.data)
		if err = rows.Write([]string{f.path, "sha256=" + base64.RawURLEncoding.EncodeToString(digest[:]), strconv.Itoa(len(f.data))}); err != nil {
			return nil, err
		}
	}
	if err := rows.Write([]string{recordPath, "", ""}); err != nil {
		return nil, err
	}
	rows.Flush()
	if err := rows.Error(); err != nil {
		return nil, err
	}
	last, err := writer.Create(recordPath)
	if err != nil {
		return nil, err
	}
	if _, err = last.Write(record.Bytes()); err != nil {
		return nil, err
	}
	if err = writer.Close(); err != nil {
		return nil, err
	}
	return archive.Bytes(), nil
}
