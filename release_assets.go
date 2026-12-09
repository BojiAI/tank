// Package releaseassets embeds shared repository documents used by the shipped MCP client.
package releaseassets

import _ "embed"

//go:embed docs/BOT_SCRIPTS.md
var BotGuide string

//go:embed LICENSE
var License string
