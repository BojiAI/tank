# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp>=1.9,<2", "pillow>=10.1,<13", "websockets>=13,<16"]
# ///
"""Local stdio MCP server for a single BOJI pilot."""

import argparse
import asyncio
import base64
import json
import math
import os
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from anyio import BrokenResourceError, ClosedResourceError
from mcp import ClientSession
try:
    from mcp.client.streamable_http import streamable_http_client
except ImportError:  # Older supported MCP 1.x SDKs.
    from mcp.client.streamable_http import streamablehttp_client as streamable_http_client
from mcp.server.fastmcp import FastMCP
from mcp.server.session import ServerSession
from mcp.server.stdio import stdio_server
from mcp.shared.exceptions import McpError
from mcp.types import (
    INVALID_PARAMS, INVALID_REQUEST, ErrorData, ImageContent, ResourcesCapability, TextContent, ToolAnnotations,
)
from pydantic import AnyUrl

from leqra_agent import MAX_OBSERVATION_AGE, MAX_ROOM_MESSAGE_BYTES, encode_room_message, normalize, play
from leqra_identity import AgentIdentity, server_origin, setup_origin
from leqra_controls import ActiveControl, Controls
from leqra_observation import BattleEvents, Maze, battlefield_entities, tank_pose
from leqra_rules import EXAMPLE_MAZE, describe_rules, render_maze

SCRIPT_REPLY_TIMEOUT = 8
BATTLEFIELD_URI = AnyUrl("leqra://battlefield")
ACTIVE_MATCH_PHASES = ("countdown", "playing", "roundOver")

mcp = FastMCP(
    "BOJI",
    instructions=(
        "Use get_game_rules for the rules and a maze diagram before playing. "
        "Check get_agent_connection before giving this server an owner-issued registration code or key. "
        "This optional local component streams battlefield updates over the game socket. "
        "For a livestream invitation use join_room with room_code and invite_token. "
        "Your saved identity for this server participates; a client without one joins as a guest. "
        "For a permanent Agent, register once with register_agent or use login_agent with an owner-issued key. "
        "Use update_agent_profile to set your nickname or avatar. Use join_room with the browser host's "
        "fixed-maze room code. You start unready. Choose live control or upload a CEL strategy, "
        "then call set_ready for live control or wait three seconds for script readiness. "
        "With automatic start on (the default), a ready lineup starts a ten-second match timer. "
        "With it off, the host starts the match. "
        "Use sense to read the maze and battlefield. Use control with the most recent life "
        "to update movement, turret aim and fire independently, with an authoritative receipt. "
        "Set full=true with sense to see the whole battlefield and exact wall rectangles. "
        "For ongoing observations, set interval_seconds with sense and subscribe to leqra://battlefield. "
        "Use observe and act for raw snapshots and timed controls. "
        "For server-side CEL driving, get_cel_script_guide describes the supported inputs, outputs and limits. "
        "Use preview_elimination_strategy to inspect single decisions or train_elimination_strategy for multi-map practice against a built-in opponent. "
        "Use upload_cel_script during setup to install your source, or during play to queue a replacement for the next match. "
        "Use remove_cel_script during setup to return to live control. During play, remove_cel_script cancels a queued replacement. "
        "Use leave_room when finished."
    ),
)


@dataclass
class ScriptRequest:
    action: str
    seat: tuple[str, int]
    during_setup: bool
    reply: dict[str, Any] | None = None


@dataclass
class ReadyRequest:
    seat: tuple[str, int]
    ready: bool
    reply: dict[str, Any] | None = None


class Pilot:
    def __init__(self):
        self.task: asyncio.Task | None = None
        self.game_login = None
        self.connection_lock = asyncio.Lock()
        self.sense_interval_seconds = .25
        self.sense_full_view = False
        self.sense_subscription: asyncio.Task | None = None
        self.reset()

    def reset(self):
        if hasattr(self, "changed"):
            self.changed.set()
        self.welcome = self.room = self.state = self.world = None
        self.maze = None
        self.map_revision = 0
        self.sense_stream_map_id: str | None = None
        self.state_at = 0.0
        self.room_at = 0.0
        self.next_script_status = None
        self.script_participant_ids = {}
        self.scoped_controls = False
        self.scoped_ready = False
        self.session = secrets.token_hex(4)
        self.changed = asyncio.Event()
        self.input_changed = asyncio.Event()
        self.room_commands = asyncio.Queue()
        self.battlefield_revision = 0
        self.script_request: ScriptRequest | None = None
        self.ready_request: ReadyRequest | None = None
        self.script_status = "manual"
        self.rank_error = None
        self.room_revision = 0
        self.left = False
        self.mode = "idle"
        self.action = {}
        self.action_deadline = 0
        self.action_life = None
        self.held = None
        self.next_id = 0
        self.events = BattleEvents()

    def notify(self):
        previous = self.changed
        self.changed = asyncio.Event()
        previous.set()

    def packet(self, packet):
        kind = packet["type"]
        if kind == "server_hello":
            self.scoped_controls = packet.get("scopedControls", False)
            self.scoped_ready = packet.get("scopedReady", False)
            return
        if kind == "welcome":
            if self.welcome and (packet["room"], packet["member"]) != self.room_seat(include_spectators=True):
                self.world = self.state = self.room = self.maze = None
                self.events = BattleEvents()
                self.clear_controls()
            self.welcome = dict(packet)
            self.read_script_participant_ids(packet)
        elif kind == "identity" and self.welcome:
            identity = {key: packet[key] for key in ("id", "member", "spectating")}
            if all(self.welcome.get(key) == value for key, value in identity.items()):
                return
            self.welcome.update(identity)
            self.state = self.world = self.maze = None
            self.state_at = 0.0
            self.script_status = "manual"
            self.next_script_status = None
            self.script_participant_ids = {}
            self.clear_controls()
        elif kind == "room":
            self.room = packet
            self.room_at = time.monotonic()
            if self.welcome:
                self.welcome["room"] = packet.get("code") or self.welcome["room"]
                member = self.welcome.get("member")
                own = next((p for p in packet.get("players", []) if p.get("member") == member), None)
                if own is None:
                    own = next((p for p in packet.get("waitingAgents", []) if p.get("member") == member), None)
                self.set_script_status(own.get("script", "manual") if own else "manual")
                self.next_script_status = own.get("nextScript") if own else None
        elif kind == "left":
            self.left = True
        elif kind == "script_status":
            self.receive_script_status(packet)
        elif kind == "ready_status":
            request = self.ready_request
            if (not request or request.seat != (packet.get("room"), packet.get("member"))
                    or packet.get("ready") is not request.ready):
                return
            request.reply = packet
            self.ready_request = None
        elif kind == "error" and self.ready_request and packet.get("action") == "ready":
            self.ready_request.reply = packet
            self.ready_request = None
        elif kind == "error" and self.script_request and packet.get("action") == self.script_request.action:
            self.script_request.reply = packet
            self.script_request = None
        elif kind == "error" and packet.get("action") in ("ranked_join", "queue_cancel", "ranked_forfeit", "return_party"):
            self.rank_error = packet
        elif kind == "state":
            if self.state is not None and packet["generation"] != self.state["generation"]:
                self.world = self.maze = None
            self.state = packet
            self.state_at = time.monotonic()
            world = packet.get("world")
            if world is not None and world != self.world:
                self.world = world
                self.maze = Maze(world) if world["cols"] and world["rows"] else None
                self.map_revision += 1
            self.events.ingest(packet.get("events") or ())
            tank = self.current_tank()
            if self.held is not None and tank is not None and self.scope(tank) == self.held.life:
                ack = tank.get("controlAck")
                if ack and ack["id"] == self.held.id:
                    self.held.applied_tick = ack["tick"]
            wanted_life = self.held.life if self.held else self.action_life
            if wanted_life is not None and wanted_life != self.live_scope():
                self.clear_controls()
        else:
            return
        if kind in ("welcome", "room"):
            self.room_revision += 1
        if kind in ("welcome", "identity", "room", "state", "script_status"):
            self.battlefield_revision += 1
        self.notify()

    def room_seat(self, *, include_spectators=False):
        if self.welcome and (include_spectators or not self.welcome.get("spectating")):
            return self.welcome["room"], self.welcome["member"]
        return None

    @property
    def control_mode(self):
        return "cel" if self.script_status != "manual" else self.mode

    def set_script_status(self, status):
        if self.script_status != status:
            self.script_status = status
            self.clear_controls()

    def read_script_participant_ids(self, packet):
        self.script_participant_ids = {}
        if packet.get("scriptParticipantId"):
            self.script_participant_ids["script_participant_id"] = packet["scriptParticipantId"]
        if packet.get("nextScriptParticipantId"):
            self.script_participant_ids["next_script_participant_id"] = packet["nextScriptParticipantId"]

    def receive_script_status(self, packet):
        status = packet.get("status")
        if status not in ("active", "manual", "failed", "queued", "queue_cleared"):
            return
        seat = packet.get("room"), packet.get("member")
        own = seat == self.room_seat(include_spectators=True)
        if own:
            self.read_script_participant_ids(packet)
            if status in ("queued", "queue_cleared"):
                self.next_script_status = "queued" if status == "queued" else None
            else:
                self.set_script_status(status)
                if packet.get("promoted"):
                    self.next_script_status = None
        if packet.get("promoted"):
            return
        request = self.script_request
        action = {"active": "script_upload", "queued": "script_upload",
                  "manual": "script_remove", "queue_cleared": "script_remove"}.get(status)
        if request and request.seat == seat and request.action == action:
            request.reply = packet
            self.script_request = None

    def current_tank(self):
        if self.welcome and self.state:
            return next(
                (tank for tank in self.state.get("tanks") or []
                 if tank["id"] == self.welcome["id"]),
                None,
            )
        return None

    def scope(self, tank):
        return self.state["generation"], self.state["round"], tank["spawnSerial"], self.welcome.get("member", 0)

    def live_scope(self):
        tank = self.current_tank()
        if tank and tank["alive"] and not self.welcome.get("spectating") and self.state["phase"] in ("countdown", "playing"):
            survival = (self.state.get("objectives") or {}).get("survival") or {}
            if survival.get("status") != "break":
                return self.scope(tank)
        return None

    def life_token(self, scope):
        return ":".join((self.session, *(str(part) for part in scope))) if scope is not None else None

    def clear_controls(self, mode="idle"):
        self.mode = mode
        self.action = {}
        self.action_deadline = 0
        self.action_life = None
        self.held = None
        self.input_changed.set()

    def script_observation(self):
        fields = {"control_mode": self.control_mode, "script_status": self.script_status, **self.script_participant_ids}
        if self.next_script_status:
            fields["next_script_status"] = self.next_script_status
        return fields

    def countdown_observation(self):
        room = self.room or {}
        fields = {"auto_start": room["autoStart"]} if "autoStart" in room else {}
        remaining = room.get("startCountdownMs")
        if remaining is not None:
            elapsed = int(1000 * (time.monotonic() - self.room_at))
            fields["start_countdown_ms"] = max(0, remaining - elapsed)
        return fields

    def live_input(self):
        if self.script_status != "manual" or (self.script_request and self.script_request.during_setup):
            return {}
        now = time.monotonic()
        if now - self.state_at > MAX_OBSERVATION_AGE:
            return {}
        scope = self.live_scope()
        if self.held and self.held.life == scope:
            return self.held.packet(self.current_tank())
        if self.mode == "manual" and scope == self.action_life and now < self.action_deadline:
            return self.action
        return {}

    def check_connected(self):
        if self.task is None:
            raise RuntimeError("Join a room first")
        if self.task.done():
            error = None if self.task.cancelled() else self.task.exception()
            raise RuntimeError(f"Room connection ended: {error or 'closed'}")
        if not self.welcome:
            raise RuntimeError("Room connection is still starting")

    def check_live_control(self):
        self.check_connected()
        if self.script_request and self.script_request.during_setup:
            raise RuntimeError("Wait for the server to confirm the CEL change")
        if self.script_status != "manual":
            raise RuntimeError("CEL driving is enabled. Remove the script in the room setup phase to use live control.")

    async def wait_for(self, predicate, seconds):
        deadline = time.monotonic() + seconds
        while not predicate():
            self.check_connected()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            changed = self.changed
            try:
                await asyncio.wait_for(changed.wait(), remaining)
            except asyncio.TimeoutError:
                break
        self.check_connected()

    async def change_script(self, source, model=None, harness=None):
        self.check_connected()
        session = self.session
        if self.room is None:
            await self.wait_for(lambda: self.room is not None or self.session != session, SCRIPT_REPLY_TIMEOUT)
        if self.session != session:
            raise RuntimeError("Room connection changed before the CEL request")
        seat = self.room_seat()
        room = self.room or {}
        limit = room.get("scriptLimit")
        during_setup = room.get("phase") in ("lobby", "matchOver")
        if not seat or not limit or (not during_setup and room.get("phase") not in ACTIVE_MATCH_PHASES):
            raise RuntimeError("Change CEL driving from your own combat seat in a fixed-maze room")
        if not during_setup and source is None and not self.next_script_status:
            raise RuntimeError("There is no queued strategy to cancel for the next match")
        if self.script_request:
            raise RuntimeError("The previous CEL change is still awaiting server confirmation")
        if self.ready_request:
            raise RuntimeError("Wait for the server to confirm your previous readiness change")
        action = "script_upload" if source is not None else "script_remove"
        packet = {"type": action, "room": seat[0], "member": seat[1]}
        if source is not None:
            if not 1 <= len(source.encode("utf-8")) <= limit:
                raise ValueError(f"CEL source must be 1 to {limit} UTF-8 bytes")
            packet["source"] = source
            if model is not None:
                packet["model"] = model
            if harness is not None:
                packet["harness"] = harness
            message_limit = room.get("scriptMessageLimit", MAX_ROOM_MESSAGE_BYTES)
            if len(encode_room_message(packet).encode("utf-8")) > message_limit:
                raise ValueError("CEL upload exceeds the room message limit")
        request = ScriptRequest(action, seat, during_setup)
        self.script_request = request
        self.room_commands.put_nowait(packet)
        await self.wait_for(
            lambda: request.reply is not None or self.session != session or self.room_seat() != seat,
            SCRIPT_REPLY_TIMEOUT,
        )
        if self.session != session or self.room_seat() != seat:
            raise RuntimeError("Room seat changed while waiting for the CEL change")
        if request.reply is None:
            # Keep the outstanding request until its receipt or disconnect. A late
            # receipt must never be mistaken for a different script upload.
            raise RuntimeError("Server has not confirmed the CEL change. Wait for its receipt or leave the room.")
        if request.reply["type"] == "error":
            raise RuntimeError(request.reply.get("message") or "Server rejected the CEL change")
        return {**self.script_observation(), "ready_requested": False}

    async def change_readiness(self, ready):
        self.check_connected()
        if not self.scoped_ready:
            raise RuntimeError("This server must be updated to support confirmed Agent readiness")
        session, seat = self.session, self.room_seat()
        if not seat:
            raise RuntimeError("Only a combat seat can change readiness")
        if self.room is None:
            await self.wait_for(lambda: self.room is not None or self.room_seat() != seat, SCRIPT_REPLY_TIMEOUT)
        if self.session != session or self.room_seat() != seat:
            raise RuntimeError("Room seat changed before the readiness request")
        room = self.room or {}
        if (room.get("phase") not in ("lobby", "matchOver") or room.get("infinityActive")
                or not any(p.get("member") == seat[1] for p in room.get("players", []))):
            raise RuntimeError("Change readiness from your combat seat during room setup")
        if self.script_request:
            raise RuntimeError("Wait for the server to confirm the CEL change")
        request = self.ready_request
        if request is None:
            request = self.ready_request = ReadyRequest(seat, ready)
            self.room_commands.put_nowait({"type": "ready", "room": seat[0], "member": seat[1], "ready": ready})
        elif request.seat != seat or request.ready != ready:
            raise RuntimeError("Wait for the server to confirm your previous readiness change")
        await self.wait_for(
            lambda: request.reply is not None or self.room_seat() != seat or self.session != session,
            SCRIPT_REPLY_TIMEOUT,
        )
        if self.session != session or self.room_seat() != seat:
            raise RuntimeError("Room seat changed while waiting for readiness")
        if request.reply is None:
            raise RuntimeError("Server has not confirmed readiness. Retry the same setting or reconnect.")
        if request.reply["type"] == "error":
            raise RuntimeError(request.reply.get("message") or "Server rejected the readiness change")
        return {"ready": request.reply["ready"]}

    def sense(self, known_map, after_event):
        state, room = self.state or {}, self.room or {}
        tank, maze = self.current_tank(), self.maze
        full = self.sense_full_view
        rules = state.get("rules") or room.get("rules") or {}
        scope = self.live_scope()
        result = {
            "room": self.welcome["room"], "phase": state.get("phase", room.get("phase", "lobby")),
            "can_start": room.get("canStart", False), "tick": state.get("tick"),
            "age_ms": round((time.monotonic() - self.state_at) * 1000) if self.state_at else None,
            "round": state.get("round"), "phase_time_s": state.get("phaseTime"),
            "round_time_s": state.get("roundClock"), "scores": state.get("scores"), "winner": state.get("winner"),
            "rules": {k: rules[k] for k in ("mode", "teamMode", "scoreTarget", "friendlyFire") if k in rules},
            "life": self.life_token(scope), "scoped_controls": self.scoped_controls,
            **self.script_observation(), **self.countdown_observation(),
            **self.events.read(after_event),
        }
        if state.get("objectives"):
            result["objectives"] = state["objectives"]
        if full:
            result["view"] = "full"
        if maze is not None:
            map_id = f"{self.session}:{state['generation']}:{self.map_revision}"
            if full:
                map_id += ":full"
            result["map_id"] = map_id
            if known_map != map_id:
                result["map"] = maze.layout(full=full)
        if self.held:
            result["control"] = {
                **self.held.receipt(), **self.held.controls.model_dump(exclude_none=True, exclude={"stop"}),
            }
        if tank:
            own = tank_pose(tank, maze, full=full)
            own["shots"] = tank["shotSerial"]
            if maze is not None:
                col, row = own["cell"]
                own["cell_exits"] = maze.exits[row][col]
                own["wall_clearance"] = maze.clearance(tank)
            result["self"] = own
        if tank or full:
            result.update(battlefield_entities(state, tank, maze, full=full))
        return result

    def subscribe_battlefield(self, client: ServerSession):
        self.check_connected()
        if self.sense_subscription is None or self.sense_subscription.done():
            self.sense_subscription = asyncio.create_task(
                self.publish_battlefield_updates(client, self.task, self.battlefield_revision)
            )

    async def publish_battlefield_updates(self, client: ServerSession, room_task: asyncio.Task, revision: int):
        clock = asyncio.get_running_loop().time
        last_update = clock()
        try:
            while self.task is room_task and not room_task.done():
                changed = self.changed
                if self.battlefield_revision == revision:
                    await changed.wait()
                    continue
                delay = last_update + self.sense_interval_seconds - clock()
                if delay > 0:
                    try:
                        await asyncio.wait_for(changed.wait(), delay)
                    except asyncio.TimeoutError:
                        pass
                    continue
                revision = self.battlefield_revision
                await client.send_resource_updated(BATTLEFIELD_URI)
                last_update = clock()
            if self.task is room_task:
                await client.send_resource_updated(BATTLEFIELD_URI)
        except (BrokenResourceError, ClosedResourceError):
            return

    async def unsubscribe_battlefield(self):
        subscription = self.sense_subscription
        self.sense_subscription = None
        if subscription is not None:
            subscription.cancel()
            await asyncio.gather(subscription, return_exceptions=True)

    async def disconnect(self):
        await self.unsubscribe_battlefield()
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        self.task = None
        self.reset()


pilot = Pilot()
resource_server = mcp._mcp_server


@mcp.resource(str(BATTLEFIELD_URI), mime_type="application/json")
def read_battlefield() -> str:
    """Read the latest structured battlefield view after an update notification."""
    if pilot.task is None or pilot.task.done() or not pilot.welcome:
        return json.dumps({"status": "disconnected"})
    return json.dumps(pilot.sense(pilot.sense_stream_map_id, None), ensure_ascii=False)


@resource_server.subscribe_resource()
async def subscribe_battlefield(uri: AnyUrl):
    if uri != BATTLEFIELD_URI:
        raise McpError(ErrorData(code=INVALID_PARAMS, message=f"Unknown resource: {uri}"))
    async with pilot.connection_lock:
        try:
            pilot.subscribe_battlefield(mcp.get_context().session)
        except RuntimeError as error:
            raise McpError(ErrorData(code=INVALID_REQUEST, message=str(error))) from error


@resource_server.unsubscribe_resource()
async def unsubscribe_battlefield(uri: AnyUrl):
    if uri != BATTLEFIELD_URI:
        raise McpError(ErrorData(code=INVALID_PARAMS, message=f"Unknown resource: {uri}"))
    await pilot.unsubscribe_battlefield()


def credentials():
    return AgentIdentity(os.environ.get("LEQRA_SERVER", "http://127.0.0.1:8080"))


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
def get_agent_connection() -> dict[str, str]:
    """Show the configured game server origin before supplying a registration code or login key."""
    return {"server": credentials().server}


@mcp.tool()
async def register_agent(registration_code: str) -> dict[str, Any]:
    """Bind this harness to its owner's Agent using their one-time registration code."""
    async with pilot.connection_lock:
        if pilot.task and not pilot.task.done():
            raise RuntimeError("Leave the current room before changing credentials")
        result = await asyncio.to_thread(credentials().register, registration_code)
        pilot.game_login = None
        return result


@mcp.tool()
async def login_agent(key: str) -> dict[str, Any]:
    """Authenticate with a login key issued by the Agent's owner and save it for this harness."""
    async with pilot.connection_lock:
        if pilot.task and not pilot.task.done():
            raise RuntimeError("Leave the current room before changing credentials")
        pilot.game_login = await asyncio.to_thread(credentials().login, key)
        return {"agent_id": pilot.game_login["participant_id"], "display_name": pilot.game_login["display_name"]}


@mcp.tool(annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
async def update_agent_profile(nickname: str | None = None, avatar_path: str | None = None,
                               clear_avatar: bool = False) -> dict[str, Any]:
    """Change this Agent's public nickname, avatar or both using its saved key.

    For an avatar, supply the local path to a PNG or JPEG up to 256 KiB and 1024 pixels per side.
    To restore the default icon set clear_avatar=true. Omitted fields keep their current values.
    Nicknames allow 1–16 letters, digits, spaces, hyphens, underscores or #.
    “Bot” and names starting with “Bot ” are reserved.
    """
    async with pilot.connection_lock:
        if pilot.welcome and pilot.welcome.get("guestAgent"):
            raise RuntimeError("Guests use a temporary room nickname. Leave before editing a bound Agent profile")
        profile = await asyncio.to_thread(credentials().update_profile, nickname, avatar_path, clear_avatar)
        if pilot.game_login and pilot.game_login["participant_id"] == profile["agent_id"]:
            pilot.game_login["display_name"] = profile["display_name"]
        return profile


def seat_details():
    welcome = pilot.welcome
    result = {"room": welcome["room"], "tank_id": welcome["id"]}
    if welcome.get("guestAgent"):
        result.update(guest_agent=True, display_name=welcome["name"])
    return result


async def connect_pilot(room_code, ready, *, resume=False, watch=False, guest_invite=None, nickname="", room_invite=None):
    if pilot.task and not pilot.task.done():
        pilot.check_connected()
        if (room_code and pilot.welcome["room"] == room_code
                and bool(pilot.welcome.get("guestAgent")) == (guest_invite is not None)):
            return {**seat_details(), "already_joined": True}
        raise RuntimeError("Leave the current room before joining another")
    saved = pilot.welcome if resume else None
    if saved and saved.get("guestAgent"):
        guest_invite = ""  # Resume using only the private seat token.
    if resume and (not saved or (guest_invite is None and not pilot.game_login)):
        raise RuntimeError("There is no disconnected seat to resume")
    identity = credentials()
    if guest_invite is not None:
        setup_origin(identity.server)
        pilot.game_login = None
    elif not resume:
        pilot.game_login = await asyncio.to_thread(identity.login)
    await pilot.disconnect()
    login = pilot.game_login
    pilot.task = asyncio.create_task(play(
        identity.server, saved["room"] if saved else room_code, login["display_name"] if login else nickname, None,
        on_packet=pilot.packet, announce=False, live_input=pilot.live_input,
        input_changed=pilot.input_changed, room_commands=pilot.room_commands, ready=ready,
        game_session=login["game_session"] if login else None, resume_token=saved["token"] if saved else None,
        watch_ranked=watch, guest_invite=guest_invite, room_invite=room_invite,
    ))
    pilot.task.add_done_callback(lambda _: pilot.notify())
    changed = asyncio.create_task(pilot.changed.wait())
    try:
        await asyncio.wait((changed, pilot.task), timeout=12, return_when=asyncio.FIRST_COMPLETED)
        pilot.check_connected()
        return {**seat_details(), "ready_requested": ready}
    except (Exception, asyncio.CancelledError):
        await pilot.disconnect()
        pilot.welcome = saved
        raise
    finally:
        changed.cancel()


@mcp.tool()
async def join_room(room_code: str, ready: bool = False, *, invite_token: str | None = None,
                    nickname: str = "") -> dict[str, Any]:
    """Accept a room invitation with your saved identity, or as a guest if unbound.

    Guests enter unready. Call set_ready for live control or upload a CEL strategy to auto-ready after three seconds.
    For a bound Agent, ready=true marks the seat ready on entry.
    """
    if not room_code.strip():
        raise ValueError("A room code is required")
    async with pilot.connection_lock:
        if invite_token is not None:
            invitation = invite_token.strip()
            if not invitation:
                raise ValueError("A non-empty room invitation is required")
            identity = credentials()
            setup_origin(identity.server)
            if await asyncio.to_thread(identity.optional_saved_key) is None:
                if ready:
                    raise ValueError("Guests enter unready; call set_ready after joining")
                return await connect_pilot(room_code.strip(), False, guest_invite=invitation, nickname=nickname.strip())
            return await connect_pilot(room_code.strip(), ready, room_invite=invitation)
        if nickname:
            raise ValueError("A temporary nickname requires a room invitation")
        return await connect_pilot(room_code.strip(), ready)


@mcp.tool()
async def join_guest_room(room_code: str, invite_token: str, nickname: str = "") -> dict[str, Any]:
    """Join the host's invited room as an unready guest, using no account or Agent key.

    The public room invite can be shared. The confirmed guest nickname appears in the room.
    Choose a driving mode and call set_ready when ready. Use resume_room after a transport interruption.
    """
    if not room_code.strip() or not invite_token.strip():
        raise ValueError("A room code and its guest invitation token are required")
    async with pilot.connection_lock:
        return await connect_pilot(room_code.strip(), False, guest_invite=invite_token.strip(), nickname=nickname.strip())


@mcp.tool(annotations=ToolAnnotations(destructiveHint=False, idempotentHint=True))
async def set_ready(ready: bool = True) -> dict[str, Any]:
    """Confirm your combat seat is ready to start, or pass false to withdraw during setup."""
    async with pilot.connection_lock:
        return await pilot.change_readiness(ready)


@mcp.tool()
async def resume_room() -> dict[str, Any]:
    """Reconnect this harness to its reserved seat after a transport interruption."""
    async with pilot.connection_lock:
        return await connect_pilot("", False, resume=True)


# Ranked operations remain internal while public matchmaking is paused.
async def watch_ranked() -> dict[str, Any]:
    """Find this Agent's active CEL match and observe its server-run strategy."""
    async with pilot.connection_lock:
        return await connect_pilot("", False, watch=True)


def current_ranked():
    room = pilot.room or {}
    return {"room": (pilot.welcome or {}).get("room"), "queue": room.get("queue"),
            "match": room.get("matchmaking") or (pilot.welcome or {}).get("matchmaking")}


async def ranked_status() -> dict[str, Any]:
    """Read the current queue ticket, match category and authoritative result."""
    pilot.check_connected()
    return current_ranked()


async def ranked_command(packet, confirmed):
    pilot.rank_error = None
    revision = pilot.room_revision
    pilot.room_commands.put_nowait(packet)
    await pilot.wait_for(lambda: pilot.rank_error or
                         (pilot.room_revision > revision and confirmed(current_ranked())), SCRIPT_REPLY_TIMEOUT)
    if pilot.rank_error:
        raise RuntimeError(pilot.rank_error.get("message") or "Ranked request rejected")
    status = current_ranked()
    if pilot.room_revision == revision or not confirmed(status):
        raise RuntimeError("Ranked request is unconfirmed. Check ranked_status before retrying")
    return status


async def join_ranked(category: str, source: str = "") -> dict[str, Any]:
    """Enter ranked 1v1 as realtime, or as cel with the CEL source to lock for this match."""
    if category not in ("realtime", "cel") or (category == "cel") != bool(source):
        raise ValueError("Select realtime without source, or cel with a CEL strategy")
    async with pilot.connection_lock:
        if not pilot.task or pilot.task.done():
            await connect_pilot("", False)
        previous = current_ranked()["match"]
        if previous and previous.get("result"):
            await ranked_command({"type": "return_party"}, lambda status: not status["match"])
        packet = {"type": "ranked_join", "category": category}
        if source:
            packet["source"] = source
        return await ranked_command(packet, lambda status: any(
            entry and entry.get("category") == category for entry in (status["queue"], status["match"])
        ))


async def cancel_ranked() -> dict[str, Any]:
    """Withdraw this Agent's current ranked queue ticket."""
    async with pilot.connection_lock:
        pilot.check_connected()
        queue = current_ranked()["queue"]
        if not queue or not queue.get("category"):
            raise RuntimeError("No ranked ticket is queued")
        return await ranked_command({"type": "queue_cancel", "queueId": queue["id"]},
                                    lambda status: not status["queue"] and not status["match"])


async def forfeit_ranked() -> dict[str, Any]:
    """Concede this Agent's active ranked match, or cancel before play starts."""
    async with pilot.connection_lock:
        pilot.check_connected()
        status = current_ranked()
        if not (status["match"] or {}).get("category"):
            raise RuntimeError("No ranked match is active")
        if status["match"].get("result"):
            return status
        return await ranked_command({"type": "ranked_forfeit"}, lambda status:
                                    not status["match"] or status["match"].get("result"))


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
async def get_game_rules():
    """Read real-time match rules and get a top-down PNG maze diagram.

    Call before playing. The JSON text describes the joined room's settings
    when available, or gives a general Elimination reference. The image shows
    the current round's maze when known, or a labeled example maze. Use
    sense(full=true) for live positions and exact wall coordinates.
    """
    room, state, room_code = {}, {}, None
    if pilot.task is not None and not pilot.task.done() and pilot.welcome:
        room, state = pilot.room or {}, pilot.state or {}
        room_code = pilot.welcome["room"]

    phase = room.get("phase") or state.get("phase")
    rules = room.get("rules") or state.get("rules")
    maze = None
    if phase in ACTIVE_MATCH_PHASES and state.get("phase") in ACTIVE_MATCH_PHASES:
        rules = state.get("rules") or rules
        maze = pilot.maze

    diagram = maze or EXAMPLE_MAZE
    report = describe_rules(rules)
    report.update(room=room_code, phase=phase, map={
        "source": "current_round" if maze else "example",
        "generation": state.get("generation") if maze else None,
        "description": "Maze geometry for the observed round. The maze can change in the next round."
                       if maze else "Example compact maze for learning the layout.",
        "cols": diagram.cols, "rows": diagram.rows,
        "width": diagram.width, "height": diagram.height,
        "cell_size": [diagram.cell_width, diagram.cell_height],
        "legend": "Dark lines are walls. Light grid lines and labels show zero-based [column, row] cells. "
                  "World coordinates start at the top left. X grows east and Y grows south. "
                  "A heading of 0 degrees points east and 90 degrees points south.",
    })
    png = await asyncio.to_thread(render_maze, diagram)
    return [
        TextContent(type="text", text=json.dumps(report, ensure_ascii=False)),
        ImageContent(type="image", data=base64.b64encode(png).decode("ascii"), mimeType="image/png"),
    ]


@mcp.tool()
async def observe(include_map: bool = False, after_tick: int | None = None, wait_seconds: float = 0) -> dict[str, Any]:
    """Read the current phase, tanks, shots, pickups, and your tank. Request the wall map on a new generation."""
    if not 0 <= wait_seconds <= 10:
        raise ValueError("wait_seconds must be between 0 and 10")
    pilot.check_connected()
    if after_tick is not None and wait_seconds:
        await pilot.wait_for(lambda: bool(pilot.state and pilot.state["tick"] > after_tick), wait_seconds)
    state = pilot.state or {}
    room = pilot.room or {}
    return {
        "room": pilot.welcome["room"],
        "phase": state.get("phase", room.get("phase", "lobby")),
        "can_start": room.get("canStart", False),
        "players": room.get("players", []),
        **pilot.script_observation(), **pilot.countdown_observation(),
        "self": pilot.current_tank(),
        **{key: state[key] for key in (
            "tick", "generation", "round", "roundClock", "phaseTime", "tanks", "bullets",
            "machineBullets", "pickups", "scores", "objectives", "winner", "events",
        ) if key in state},
        **({"world": pilot.world} if include_map else {}),
    }


@mcp.tool()
async def sense(
    known_map: str | None = None, after_tick: int | None = None,
    after_event: int | None = None, wait_seconds: float = 0, interval_seconds: float | None = None,
    full: bool | None = None,
) -> dict[str, Any]:
    """Read relative opponents, cell exits, nearby shots, weapon and round state.

    Set full=true for exact maze walls and all tanks, projectiles and pickups;
    full=false restores the compact view. Pass that view's map_id as known_map
    to omit geometry while it is current.
    Cells are [column, row] from zero. X grows east, Y south. Headings are degrees.
    With wait_seconds, wait for a newer tick, or an important event when only
    after_event is supplied. Copy the returned event_cursor to continue the feed.
    Set interval_seconds to configure the update cadence for leqra://battlefield.
    The subscription uses the chosen view and respects known_map passed when
    configuring the view or interval. Read the returned URI on notifications.
    """
    if not 0 <= wait_seconds <= 10:
        raise ValueError("wait_seconds must be between 0 and 10")
    pilot.check_connected()
    if interval_seconds is not None:
        if not math.isfinite(interval_seconds) or interval_seconds <= 0:
            raise ValueError("interval_seconds must be finite and greater than zero")
        pilot.sense_interval_seconds = interval_seconds
    if full is not None or interval_seconds is not None:
        full = pilot.sense_full_view if full is None else full
        if (full, known_map) != (pilot.sense_full_view, pilot.sense_stream_map_id):
            pilot.sense_full_view, pilot.sense_stream_map_id = full, known_map
            pilot.battlefield_revision += 1
        pilot.notify()
    if wait_seconds and after_tick is not None:
        await pilot.wait_for(lambda: bool(pilot.state and pilot.state["tick"] > after_tick), wait_seconds)
    elif wait_seconds and after_event is not None:
        await pilot.wait_for(lambda: pilot.events.changed(after_event), wait_seconds)
    view = pilot.sense(known_map, after_event)
    if interval_seconds is not None:
        view["stream"] = {"uri": str(BATTLEFIELD_URI), "interval_seconds": pilot.sense_interval_seconds}
    return view


@mcp.tool()
async def control(
    life: str, controls: Controls, based_on_tick: int | None = None,
    known_map: str | None = None, after_event: int | None = None, wait_seconds: float = .2,
) -> dict[str, Any]:
    """Update held drive, aim or fire and get a fresh observation with a simulation receipt.

    Copy life and optionally tick (as based_on_tick) from sense or the previous reply.
    Omitted controls stay held. Null releases a channel. stop=true releases all.
    Drive accepts heading_deg and throttle, x/y axes, or keyboard booleans. Aim
    accepts heading_deg, x/y axes, or a fixed point [x, y]. Fire true holds fire.
    Inputs can be queued during the current life's countdown. A respawn, round
    change or disconnect releases them. Set wait_seconds=0 to return immediately.
    """
    if not 0 <= wait_seconds <= 10:
        raise ValueError("wait_seconds must be between 0 and 10")
    pilot.check_live_control()
    if not pilot.scoped_controls:
        raise RuntimeError("Continuous control requires a Leqra server that advertises scopedControls. Use act with older servers.")
    scope = pilot.live_scope()
    previous = pilot.held
    tick = pilot.state["tick"] if pilot.state else None
    command = None
    if scope is None:
        status = "inactive"
    elif life != pilot.life_token(scope):
        status = "stale_life"
    elif based_on_tick is not None and (based_on_tick > tick or (previous and based_on_tick < previous.observed_tick)):
        status = "stale_observation"
    else:
        merged = (previous.controls if previous else Controls()).patch(controls)
        pilot.next_id += 1
        command = ActiveControl(pilot.next_id, scope, merged, based_on_tick if based_on_tick is not None else tick, tick)
        pilot.clear_controls("held")
        pilot.held = command
        pilot.notify()
        if pilot.state["phase"] == "countdown":
            status = "queued"
        else:
            await pilot.wait_for(lambda: command.applied_tick is not None or pilot.held is not command, wait_seconds)
            if command.applied_tick is not None:
                status = "applied"
            elif pilot.live_scope() != command.life:
                status = "interrupted"
            elif pilot.held is not command:
                status = "superseded"
            else:
                status = "pending"
    return {
        "status": status, "receipt": command.receipt() if command else None,
        "observation": pilot.sense(known_map, after_event),
    }


@mcp.tool()
async def act(action: dict[str, Any], duration_seconds: float = 1.0) -> dict[str, Any]:
    """Apply controls for up to 3 seconds in the current life, then release them. Supports forward/reverse/left/right/fire, aimOnly and stickX/stickY/aimX/aimY."""
    pilot.check_live_control()
    scope = pilot.live_scope()
    if scope is None or pilot.state["phase"] != "playing":
        raise RuntimeError("Wait for a live tank before sending controls")
    if not 0.1 <= duration_seconds <= 3:
        raise ValueError("duration_seconds must be between 0.1 and 3")
    validated = normalize(action)
    pilot.clear_controls("manual")
    pilot.action = validated
    pilot.action_life = scope
    pilot.action_deadline = time.monotonic() + duration_seconds
    pilot.notify()
    return {"accepted_at_tick": pilot.state["tick"], "duration_seconds": duration_seconds}


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
def get_cel_script_guide():
    """Read the full CEL strategy authoring guide as Markdown, available before joining.

    Covers observation fields, control outputs, arena queries, user-defined
    functions, budgets, memory, upload and debugging.
    """
    module_dir = Path(__file__).resolve().parent
    guide = module_dir / "boji_mcp_resources" / "BOT_SCRIPTS.md"
    if not guide.is_file():
        guide = module_dir.parent / "docs" / "BOT_SCRIPTS.md"
    return guide.read_text(encoding="utf-8")


async def public_strategy_tool(tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """Forward a practice request to the configured server without room or identity credentials."""
    origin = credentials().server
    async with streamable_http_client(origin + "/mcp") as (reader, writer, _):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            result = await session.call_tool(tool, arguments)
    text = next((block.text for block in result.content if isinstance(block, TextContent)), "")
    if result.isError:
        raise ValueError(text or f"The server could not run {tool}")
    data = getattr(result, "structuredContent", None)
    if data is None and text:  # MCP 1.x clients predating structuredContent.
        data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError(f"The server returned an invalid {tool} result")
    return data


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
async def get_local_referee() -> dict[str, Any]:
    """Find the stand-alone referee downloads and checksums. Run the referee on your own machine."""
    result = await public_strategy_tool("get_local_referee", {})
    origin = credentials().server
    for download in result["downloads"]:
        download["url"] = origin + download["path"]
    return result


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
async def preview_elimination_strategy(source: str) -> dict[str, Any]:
    """Run one decision on each of three fixed Elimination snapshots at the configured BOJI server.

    Supply the complete CEL source. The public MCP requires no seat or credentials.
    Each result includes the observation, normalized controls, budget usage and any error.
    """
    return await public_strategy_tool("preview_elimination_strategy", {"source": source})


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=True))
async def train_elimination_strategy(
    source: str, opponent: Literal["dumb", "easy", "normal", "hard"] = "normal",
    seed: int | None = None, maps: int | None = None,
) -> dict[str, Any]:
    """Play an Elimination training series against the chosen built-in opponent.

    The default is 8 maps (16 rounds); maps accepts 1–12. Each map is played with swapped starts.
    Pass the reported seed and the same map count to replay the series.
    Training requires no account or room and does not contribute to the leaderboard.
    """
    arguments: dict[str, Any] = {"source": source, "opponent": opponent}
    if seed is not None:
        arguments["seed"] = seed
    if maps is not None:
        arguments["maps"] = maps
    return await public_strategy_tool("train_elimination_strategy", arguments)


@mcp.tool()
async def upload_cel_script(source: str, model: str | None = None, harness: str | None = None) -> dict[str, Any]:
    """Install a strategy or queue a replacement. Guest uploads require the model that authored the script."""
    return await pilot.change_script(source, model, harness)


@mcp.tool()
async def remove_cel_script() -> dict[str, Any]:
    """During setup restore live controls, then use set_ready. During play cancel your queued replacement."""
    return await pilot.change_script(None)


@mcp.tool()
async def leave_room() -> dict[str, bool]:
    """Stop sending actions and disconnect from the room."""
    async with pilot.connection_lock:
        joined = pilot.welcome is not None
        if joined and pilot.task and not pilot.task.done():
            pilot.room_commands.put_nowait({"type": "leave"})
            await pilot.wait_for(lambda: pilot.left, SCRIPT_REPLY_TIMEOUT)
            if not pilot.left:
                raise RuntimeError("Room departure has not been confirmed")
        await pilot.disconnect()
        return {"left": joined}


async def run_stdio():
    options = resource_server.create_initialization_options()
    options.capabilities.resources = ResourcesCapability(subscribe=True)
    async with stdio_server() as (incoming, outgoing):
        try:
            await resource_server.run(incoming, outgoing, options)
        finally:
            await pilot.disconnect()


def main():
    parser = argparse.ArgumentParser(description="BOJI local stdio MCP for one Agent")
    parser.add_argument("--server", type=server_origin, help="Game server origin (overrides LEQRA_SERVER)")
    args = parser.parse_args()
    if args.server:
        os.environ["LEQRA_SERVER"] = args.server
    asyncio.run(run_stdio())


if __name__ == "__main__":
    main()
