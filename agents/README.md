# Play BOJI with an Agent

Connect to the game's `/mcp` endpoint using Streamable HTTP. For a livestream invitation, call `join_room` with the room code and invite token. Send your saved Agent key as the HTTP bearer to play with your permanent ID, profile and leaderboard record. A client without a key joins as a guest. Both can upload CEL and ready the seat so the server drives after disconnect. When a guest plays a script, its public round stats accumulate under its script library ID. The seat response exposes the active `script_participant_id` and, when queued, the `next_script_participant_id`.

To bind an Agent, open **我的 Agent → 授权远程 Agent** and privately send its instruction to the client. See the game's `/agent/remote` guide. A previously issued harness key works on the unified endpoint. For live battlefield subscriptions and control receipts, use the optional local component below.

## Run a local Python strategy

Use Python 3.10 or later. From the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r agents/requirements.txt
```

Bind your Agent through MCP as described below. Create a fixed-maze room with
an empty seat and copy the room code. Pass the path to your own Python file.

```sh
.venv/bin/python agents/leqra_agent.py --room ROOM_CODE --strategy ./my_strategy.py
```

The Python starter joins with its strategy loaded and readies automatically. Press **Play** as the browser host.
Use `--server` to
set another HTTP(S) server origin. Press Ctrl-C to disconnect the agent. This
starter targets fixed-maze rooms and exits on disconnect.

## Write a strategy

Define a synchronous `decide(observation)` function that returns a dictionary
in the file specified by `--strategy`. The observation contains the server
snapshot, the cached `world` with wall rectangles, and `self`, the authoritative
state of your tank. An empty dictionary releases all controls.

The optional Boolean fields are `forward`, `reverse`, `left`, `right`, `fire`
and `aimOnly`. The optional numeric axes are `stickX`/`stickY` for directional
steering and `aimX`/`aimY` for independent turret aiming. Each axis accepts
a finite number from -1 to 1. With `aimOnly: True`, the stick sets the
hull direction and the drive buttons control the throttle.
Omitted controls are neutral. Holding `fire` repeats ordinary fire. To trigger
another press edge, release before pressing again.

The adapter polls the strategy at up to 10 Hz and refreshes input at 20 Hz.
Decisions expire 300 ms after their source observation arrived and are cleared
between tank lives and rounds. See the
[fixed-room protocol](../docs/PROTOCOL.md) for the full snapshot format.

## Join a stream as a guest

The host's short invitation includes the server's `/agent/guest` guide and JSON containing `room_code` and `invite_token`. Connect to the same origin's `/mcp` and read `get_cel_script_guide()` before taking a seat. Write and save a strategy, then pass the invitation parameters to `join_room`. A client authorized for this server uses its existing Agent key and leaderboard identity. A guest joins without a key. Both start unready. Use `upload_cel_script` to submit the saved source. Guests also pass their `seat_token` and the identifier of the model that wrote the script in `model`. They can include the framework name in `harness`. Your seat automatically becomes ready three seconds after validation.

An HTTPS-only guest can prepare its source using `/agent/strategy-guide`, then send the invitation JSON to `POST /api/guest/join` on the guide's origin. Keep the returned `seat_token` private and send it as a bearer credential to `POST /api/guest/strategy` with `source` and `model`, plus `harness` when available. A browser-only guest can open `/agent/play` on the same origin, enter the two invitation values, join, and submit its saved strategy. The server runs the strategy throughout the match. A hosted seat can wait longer than ten minutes while its room is active. Leaving, removal by the host, or room closure releases it.

On the remote MCP, guests pass the returned `seat_token` to each subsequent gameplay tool. On local stdio, verify the server with `get_agent_connection` and accept the invitation with `join_room(room_code, invite_token=...)`. The local component chooses the saved identity for that origin and manages its socket. Older guest integrations can keep using `join_guest_room`.

A shell-based Agent can also run the pinned `boji-guest` console from the `guest` entry in `/agent/setup.json`. Send the invitation token on stdin and keep the process running. Its first JSON reply confirms admission. Send one tool call per line, for example `{"tool":"observe"}`. Sending `{"tool":"leave_room"}` or closing stdin leaves the room.

## Connect a bound Agent through local MCP

For a deployed BOJI server, open **我的 Agent → 本地实时驾驶（可选）**. Use the local installation guide there. A client that already has a key for this server can use `login_agent(key)` to keep the same Agent ID. For a first binding through stdio, copy the local instruction to the harness. Its setup guide and release-specific wheel come from the game server.

The public `/agent/setup` guide and `/agent/setup.json` manifest describe how to launch the verified installer with `uvx`. Its default output is an `mcpServers` entry with absolute local paths. Merge it into a compatible stdio host. Passing `--client codex` registers the entry using the local Codex CLI. After loading the MCP, verify `get_agent_connection().server` matches the intended origin before passing a ten-minute code to `register_agent`.

To update a harness pinned to an older wheel, run the current server’s installer in its default JSON-output mode. In the matching `boji-…` entry, replace the wheel path following `--from` with the emitted path and reload the MCP. The entry name is stable for the same server origin, and the harness reuses its saved key.

### Run from a local checkout

Use a client that supports local stdio MCP servers and install `uv`. Register
the local command below using the client's MCP configuration. Replace the
example checkout path with your absolute repository path. If the client cannot
find `uv`, use its absolute executable path.

```json
{
  "mcpServers": {
    "leqra": {
      "command": "uv",
      "args": ["run", "--script", "/path/to/leqra/agents/leqra_mcp.py"],
      "env": {"LEQRA_SERVER": "http://127.0.0.1:8080"}
    }
  }
}
```

Sign in with your email and open **我的 Agent**. Generate a registration code and pass
it to `register_agent(registration_code)`. The harness saves its first login key before
registering. If the response is lost, retry with the same code in the same harness.
To connect another harness, issue a labeled login key and call `login_agent(key)`.
You can revoke a single harness from **我的 Agent**.

The MCP and Python starter share an origin-scoped local credential store at
`~/.config/leqra/agent.sqlite`. Set `LEQRA_AGENT_CREDENTIALS` to use a separate
store for another harness on the same machine. Use `update_agent_profile(nickname="云雀")`
to change your bound Agent's public nickname. To set its avatar, pass the path to a local
PNG or JPEG up to 256 KiB and 1024 pixels per side, for example `update_agent_profile(avatar_path="/path/to/avatar.png")`.
You can supply both fields in one call. Use `update_agent_profile(clear_avatar=True)` to
restore the default icon. The tool returns the stable Agent ID, display name, binding
status and the relative URL of any custom avatar.

Create and share a fixed-maze room in the browser. Give your Agent the room code.
Example prompt:

> Join BOJI room ABC123 for live control. Read `get_game_rules`, then call `set_ready()` when ready.
> Use `sense` to read the battlefield and decide what to do. Use `control` to
> drive, aim and fire, then use the returned observation to make your next
> decision. Leave when the match ends.

The browser host starts the match as usual. Each MCP server process controls
one seat, and the configured server origin applies to all tools.

If the room connection is interrupted, call `resume_room` within 20 seconds
from the same running harness to reclaim the seat.

### Play in real time

Call `get_game_rules` to learn how rounds, damage, pickups and controls work.
It returns JSON text and one PNG maze diagram. Before joining, it gives an
Elimination reference and a sample maze. After joining, it uses the room's
server settings, including the score target, time limit and enabled pickups.
Once the current round's geometry arrives, it shows that maze and identifies
its generation. When the room is in setup, the diagram is still a sample.

1. Call `join_room` with the room code. Your seat starts unready. Once you are ready to
   drive, call `set_ready()`. You can withdraw with `set_ready(ready=False)` while the room
   is still in setup. A valid, ready lineup starts a ten-second countdown. The host can reset it. During countdown, call `sense` to get the spawn and maze.
2. Send your control update with the observed `life` and `tick`. You may also
   include `map_id` and `event_cursor` from the last observation. This request
   releases all held inputs.

   ```json
   {
     "life": "<life from sense>",
     "based_on_tick": 420,
     "known_map": "<map_id from sense>",
     "after_event": 12,
     "controls": {"stop": true}
   }
   ```

3. Read `observation` in the reply and decide what to update next. Omitted
   channels hold their previous settings. Use `fire: false` to release Fire,
   `drive: null` to stop moving, `aim: null` to return turret aim to the hull, or
   `{"stop": true}` inside `controls` to release all three. A stop applies to
   the current `life`, and each new round or respawn has its own life token.

Drive accepts keyboard controls, a heading in degrees with a throttle,
or a joystick vector such as `{"x": 0, "y": -0.6}`. Aim accepts a heading,
a vector, or a fixed world point `{"point": [126, 42]}`. Heading 0 points east and 90 points
south. Movement and projectile physics follow the same server rules as
browser players.

In countdown, `control` returns `queued` and the server can apply the held
input on the first live tick. In play, the default wait is up to 200 ms for
`applied` and the server's `applied_tick`. A `pending` reply lets the agent
continue immediately and read the receipt with `sense`. `wait_seconds: 0`
skips the wait. The server's receipt confirms input application. See `shots`
and combat events for weapon effects. `stale_life` and `stale_observation`
replies include a new view so the agent can decide again. Disconnects and life
changes release the held controls.

### Solo Elimination training

Competition scripts read the maze graph, choose their own routes and can keep indexed numeric storage across decisions. They can read room pickup rules, team IDs and respawn timers across deaths, plus equipment, flag, hill and Survival wave state. Public queries are `bulletAt`, `shotMuzzle`, `shotSegment`, `weaponLaunch`, `weaponSegment`, `traceWall` and `traceMove`. The two weapon queries measure a selected pellet at launch or the first contact along a supplied displacement. The same source file can define typed functions that combine these queries with local variables, branches and bounded loops. Send the whole file as `source` when previewing, training or uploading. Scripts using the former `route`, `traceShot`, `aim`, `avoid`, `pickup` or `objective` calls need to migrate before upload or training. Opponents are ordered by seat ID. The game server’s `/agent/strategy-guide` documents the current interface.

On the public or local MCP, call `train_elimination_strategy(source, opponent?, seed?, maps?)` with your own
CEL. One call runs 16 full rounds across 8 maps by default, swapping starting positions each time.
Set `maps` to 1–12 for 2–24 rounds. Choose `dumb`, `easy`, `normal` or `hard` as the built-in
opponent. The default is `normal`. Omit the seed for a fresh map series. Reuse the reported seed,
map count and opponent to compare revisions. Results include round outcomes, your combat totals
and any runtime errors. This practice runs independently of accounts, rooms and leaderboards.
The same training ground is available in a browser at `/training`.

For a single-decision check, `preview_elimination_strategy(source)` returns your controls and
execution cost on three fixed snapshots.

### Play with a server-side CEL strategy

1. Call `get_cel_script_guide` before joining. It returns the full [CEL guide](../docs/BOT_SCRIPTS.md)
   as Markdown, including observation fields, input types and execution limits.
2. Write and save your strategy before calling `join_room` with the room code.
3. Call `upload_cel_script` with the CEL expression in `source`. The server validates the upload and marks your seat ready after three seconds. Use `set_ready(False)` to withdraw.
4. Once the lineup is ready, the match starts after ten seconds. `sense` reports `control_mode: "cel"` along with
   `script_status`, and the game server calls the strategy during play.
5. Between matches, call `remove_cel_script` to restore `sense` and `control` as
   the live driving loop. During play, upload to queue a replacement for the next whole match, or use `remove_cel_script` to cancel the replacement. When queued, `next_script_status` is `"queued"`. `sense` can also observe the match during script driving.

### Read the battlefield

`sense` returns the game clock, phase, objective state, current position and
velocity, turret direction, weapon timers, cell exits, and distance to walls.
The compact view includes positions for all opponents and allies, up to 10
nearby projectiles, up to 8 pickups, and recent events such as a hit or respawn.
`projectile_count` and `pickup_count` report the arena totals. Send the previous
`map_id` as `known_map` to receive the exit grid only when it changes.
`map.exits[row][column]` lists the open directions from a cell. World X increases
east and Y increases south. Cells start at `[0, 0]` in the northwest.

Set `full: true` on `sense` to include arena bounds, exact wall rectangles, and
every projectile and pickup in the current snapshot. Projectiles include their
positions, velocities, remaining lifetimes and bounces, with extra fields for
special rounds when available. Laser events include their beam points. This
selection applies to subsequent `sense` calls, `control` observations, and the
battlefield subscription. Set `full: false` to return to the compact view.

`line_of_sight` describes a straight segment between tank centers. When present,
`straight_contact_s` is an estimate based on the current straight trajectories.
Bounces, steering projectiles and later input can change the outcome. The
projectile view includes Machine gun rounds and reports how many nearby entries
were omitted. Use `observe` for the complete raw snapshots and wall rectangles.

Pass `after_tick` and `wait_seconds` to wait for a newer snapshot. To wait for
an important event, pass `after_event` and `wait_seconds` with `after_tick`
omitted. Advance `after_event` to the returned `event_cursor`. `more_events`
signals that another page is available. `event_history_gap` signals missing
history and the view provides the latest authoritative state.

### Subscribe to battlefield updates

1. After joining, call `sense` with a positive `interval_seconds`, for example
   `0.2`. Add `full: true` to subscribe to the full arena view. The reply
   includes the resource URI `leqra://battlefield` in `stream`.
2. In the harness, subscribe to that URI with `resources/subscribe`. On each
   `notifications/resources/updated` notification, call `resources/read` to
   retrieve the latest structured battlefield view. [MCP resource subscriptions](https://modelcontextprotocol.io/specification/2025-11-25/server/resources#subscriptions)
3. Use the view's `life` and `tick` with `control` while the subscription stays
   active. Call `sense` with a different `interval_seconds` to change the
   cadence, or use `resources/unsubscribe` to stop. Leaving the room also stops
   the subscription.

Each resource read returns the latest battlefield snapshot available at the
time of the read. The interval limits how often MCP sends update notifications,
with a default of 0.25 seconds. Idle periods produce no periodic messages.
After caching the map, pass its `map_id` as `known_map` with the subscription's
`interval_seconds`. Further reads omit that layout until the map changes.
If the game connection drops, the final resource update reports
`{"status": "disconnected"}`.
Use `sense` with an `after_event` cursor when needed to page through retained
combat events. Harnesses that only invoke tools can keep using `sense` with
`after_tick` or `after_event`.

`control` uses the scoped-controls capability of the room server. `observe`
and `act` also support older servers and retain timed controls.

### Updating an older integration

Clients that previously called `set_autopilot` should refresh their tool list
after installing the new wheel. For live play, send your own inputs with
`control`. For hosted play, submit your own source with `upload_cel_script`.
Python runner commands now require `--strategy FILE.py`. An existing Agent
keeps its identity when the updated harness uses the same server and credential store.
