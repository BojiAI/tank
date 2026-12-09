# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp==1.30.0", "websockets>=13,<16"]
# ///
"""Exercise the packaged stdio MCP with a new harness against a disposable Go server."""
import asyncio
import base64
import hashlib
import json
import os
from datetime import timedelta
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from zipfile import ZipFile

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.types import ResourceUpdatedNotification, ServerNotification
from websockets.asyncio.client import connect


FUNCTION_SOURCE = """func square(x float64) float64 {
    return x * x
}
func fourthPower(x float64) float64 {
    return square(square(x))
}
---
{"fire": arena.fourthPower(3.0) == 81.0}"""


def request(origin, path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(origin + path, data=data, headers=headers), timeout=10) as response:
        return json.load(response)


def install_harness(origin, directory):
    manifest = request(origin, "/agent/setup.json")
    wheel = manifest["wheel"]
    relative = urlsplit(wheel["path"])
    assert not relative.scheme and not relative.netloc and not relative.query and not relative.fragment
    assert relative.path.endswith(".whl")
    assert relative.path == f"/agent/packages/{wheel['sha256']}/{Path(relative.path).name}"
    assert re.fullmatch(r"[a-f0-9]{64}", wheel["sha256"])
    setup = manifest["setup"]
    assert setup["command"] == "uvx"
    args = [arg.replace("{{BOJI_ORIGIN}}", origin) for arg in setup["args"]]
    pinned_url = origin + relative.path + "#sha256=" + wheel["sha256"]
    assert args == ["--python", "3.12", "--from", pinned_url, "boji-mcp-setup", "--server", origin, "--sha256", wheel["sha256"]]
    data_home = directory / "data"
    env = dict(os.environ, XDG_DATA_HOME=str(data_home))
    result = subprocess.run(
        [setup["command"], *args], cwd=directory, env=env,
        stdout=subprocess.PIPE, text=True, check=True, timeout=180,
    )
    servers = json.loads(result.stdout)["mcpServers"]
    assert len(servers) == 1 and next(iter(servers)).startswith("boji-")
    config = next(iter(servers.values()))
    assert Path(config["command"]).is_absolute() and Path(config["command"]).name == "uvx"
    client = manifest["client"]
    assert client["command"] == "uvx"
    assert client["args"] == ["--python", "3.12", "--from", "{{BOJI_WHEEL}}", "boji-mcp", "--server", "{{BOJI_ORIGIN}}"]
    target = Path(config["args"][client["args"].index("{{BOJI_WHEEL}}")])
    assert target.is_absolute() and target.resolve().is_relative_to(data_home.resolve())
    assert target.name == Path(relative.path).name
    assert hashlib.sha256(target.read_bytes()).hexdigest() == wheel["sha256"]
    with ZipFile(target) as package, urlopen(origin + "/agent/strategy-guide", timeout=10) as reference:
        assert "example.py" not in package.namelist()
        assert package.read("boji_mcp_resources/BOT_SCRIPTS.md") == reference.read()
    replacements = {"{{BOJI_WHEEL}}": str(target), "{{BOJI_ORIGIN}}": origin}
    assert config["args"] == [replacements.get(arg, arg) for arg in client["args"]]
    # Exercise the packaged Codex adapter against an empty, disposable host.
    fake_bin = directory / "commands"
    fake_bin.mkdir()
    fake_codex = fake_bin / "codex"
    fake_codex.write_text(
        "#!/bin/sh\nset -eu\n"
        'case "$1 $2" in\n'
        "  'mcp list') echo '[]' ;;\n"
        "  'mcp add') printf '%s\\n' \"$@\" > \"$BOJI_TEST_ARGS\" ;;\n"
        "  *) exit 1 ;;\nesac\n"
    )
    fake_codex.chmod(0o700)
    arguments_file = directory / "codex-arguments"
    codex_env = dict(env, PATH=str(fake_bin) + os.pathsep + env["PATH"], BOJI_TEST_ARGS=str(arguments_file))
    registered = subprocess.run(
        [config["command"], *args, "--client", "codex"], cwd=directory, env=codex_env,
        stdout=subprocess.PIPE, text=True, check=True, timeout=180,
    )
    assert json.loads(registered.stdout)["mcpServers"] == servers
    assert arguments_file.read_text().splitlines() == [
        "mcp", "add", next(iter(servers)), "--", config["command"], *config["args"],
    ]
    return config


def owner_and_code(origin):
    email = {"email": "onboarding@example.test"}
    request(origin, "/api/platform/code/request", email)
    code = request(origin, "/_fixture/mailbox", email)["code"]
    owner = request(origin, "/api/platform/code/verify", dict(email, code=code))["session"]
    request(origin, "/api/platform/callsign", {"callsign": "MCP Pilot"}, owner)
    registration = request(origin, "/api/platform/agent/code", {}, owner)
    assert registration["registration_code"] in registration["onboarding_prompt"]
    return owner, registration["registration_code"]


def authorize_remote_agent(origin, owner, remote):
    grant = request(origin, "/api/platform/agent/remote/authorize", {}, owner)
    prompt = grant["onboarding_prompt"].replace("{{BOJI_ORIGIN}}", origin)
    assert origin + remote["guide_path"] in prompt
    key = secrets.token_urlsafe(32)
    payload = {"code": grant["authorization_code"], "key_digest": hashlib.sha256(key.encode("ascii")).hexdigest()}
    bound = request(origin, remote["exchange_path"], payload)
    assert request(origin, remote["exchange_path"], payload) == bound  # lost exchange response
    return key, bound


async def call(session, name, **arguments):
    result = await session.call_tool(name, arguments)
    assert not result.isError, f"{name} was rejected"
    return result


async def host_packet(ws, kind, **expected):
    async def receive():
        while True:
            packet = json.loads(await ws.recv())
            if packet["type"] == kind and all(packet.get(k) == v for k, v in expected.items()):
                return packet
            assert packet["type"] != "error", packet.get("message")
    return await asyncio.wait_for(receive(), 8)


async def return_to_lobby(ws):
    # The room can finish a round between two harness sessions. Wait for the
    # durable result before issuing the host's lobby action again.
    async def restore():
        await ws.send(json.dumps({"type": "lobby"}))
        while True:
            packet = json.loads(await ws.recv())
            if packet["type"] == "room" and packet.get("phase") == "lobby":
                return
            if packet["type"] == "error":
                assert (packet.get("action"), packet.get("code")) == ("lobby", "settling_round"), packet
                await asyncio.sleep(0.25)
                await ws.send(json.dumps({"type": "lobby"}))
    await asyncio.wait_for(restore(), 8)


async def host_room(ws, origin, owner):
    token = request(origin, "/api/platform/game-session", {"game_id": "leqra"}, owner)["game_session"]
    hello = await host_packet(ws, "server_hello")
    await ws.send(json.dumps({"type": "client_hello", "protocol": hello["protocol"], "version": hello["version"]}))
    await host_packet(ws, "client_ready")
    await ws.send(json.dumps({"type": "create", "game_session": token}))
    return (await host_packet(ws, "welcome"))["room"]


async def room_invitation(ws, origin, room):
    await ws.send(json.dumps({"type": "guest_invite", "enabled": True}))
    invitation = await host_packet(ws, "guest_invite", room=room, enabled=True)
    prompt = invitation["prompt"].replace("{{BOJI_ORIGIN}}", origin)
    instructions, separator, arguments = prompt.partition("参数：")
    assert separator and origin + "/agent/guest" in instructions
    assert "/mcp" in instructions and "join_room" in instructions and "CEL" in instructions
    payload = json.loads(arguments)
    assert payload == {"room_code": room, "invite_token": invitation["invite"]}
    return payload


async def observe_roster(session, agent_name, can_start, phase=None):
    for _ in range(30):
        view = (await call(session, "observe")).structuredContent
        players = {p["name"]: p for p in view["players"]}
        if (players.keys() == {"MCP Pilot", agent_name} and view["can_start"] == can_start
                and (phase is None or view["phase"] == phase)):
            return view, players[agent_name]
        await asyncio.sleep(.1)
    raise AssertionError("Room roster or start state did not reflect the Agent's profile and readiness")


async def expect_unready(session, ws):
    await ws.send(json.dumps({"type": "start"}))
    await host_packet(ws, "error", code="not_ready")
    view, seat = await observe_roster(session, "云雀", can_start=False)
    assert view["phase"] == "lobby" and seat["ready"] is False


async def exercise_live_controls(session, room, battlefield_update):
    view = (await call(session, "sense", interval_seconds=.1)).structuredContent
    uri = view["stream"]["uri"]
    await session.subscribe_resource(uri)
    try:
        await asyncio.wait_for(battlefield_update.wait(), 5)
        field = await session.read_resource(uri)
        frame = json.loads(field.contents[0].text)
        assert frame["room"] == room and frame["tick"] > view["tick"] and frame["scoped_controls"]
        applied = (await call(session, "control", life=frame["life"], based_on_tick=frame["tick"],
                              controls={"fire": True}, wait_seconds=2)).structuredContent
        assert applied["status"] == "applied" and applied["receipt"]["applied_tick"] is not None
    finally:
        await session.unsubscribe_resource(uri)


async def exercise_harness(parameters, origin, room, ws, code=None):
    battlefield_update = asyncio.Event()

    async def on_message(message):
        if isinstance(message, ServerNotification) and isinstance(message.root, ResourceUpdatedNotification):
            if str(message.root.params.uri) == "leqra://battlefield":
                battlefield_update.set()

    async with stdio_client(parameters) as (reader, writer):
        async with ClientSession(reader, writer, read_timeout_seconds=timedelta(minutes=3),
                                 message_handler=on_message) as session:
            await session.initialize()
            tools = {tool.name for tool in (await session.list_tools()).tools}
            assert {"get_agent_connection", "register_agent", "join_room", "set_ready", "update_agent_profile",
                    "sense", "control", "preview_elimination_strategy", "train_elimination_strategy", "upload_cel_script"} <= tools
            assert "set_autopilot" not in tools
            assert not any("ranked" in tool for tool in tools)
            connection = await call(session, "get_agent_connection")
            assert connection.structuredContent["server"] == origin
            preview = (await call(session, "preview_elimination_strategy", source=FUNCTION_SOURCE)).structuredContent
            assert len(preview["scenarios"]) == 3 and all(row["controls"]["fire"] for row in preview["scenarios"])
            if code:
                training = (await call(session, "train_elimination_strategy", source=FUNCTION_SOURCE, opponent="easy", seed=89, maps=1)).structuredContent
                assert training["seed"] == 89 and training["opponent"] == "easy" and training["status"] == "complete"
                assert [r["start"] for r in training["rounds"]] == [1, 2]
                resources = await session.list_resources()
                assert any(str(item.uri) == "leqra://battlefield" for item in resources.resources)
                field = await session.read_resource("leqra://battlefield")
                assert json.loads(field.contents[0].text)["status"] == "disconnected"
                guide = await call(session, "get_cel_script_guide")
                assert any("CEL" in item.text for item in guide.content if item.type == "text")
                rules = await call(session, "get_game_rules")
                assert any(item.type == "image" and item.mimeType == "image/png" for item in rules.content)
                registration = await call(session, "register_agent", registration_code=code)
                assert registration.structuredContent["bound"] is True
                profile = await call(session, "update_agent_profile", nickname="云雀")
                assert profile.structuredContent == {
                    "agent_id": registration.structuredContent["agent_id"], "display_name": "云雀", "bound": True,
                }
                avatar = await call(session, "update_agent_profile", avatar_path=str(parameters.cwd / "avatar.png"))
                avatar_url = avatar.structuredContent["avatar_url"]
                assert avatar_url.startswith("/api/platform/agent/avatar/")
                assert avatar.structuredContent == profile.structuredContent | {"avatar_url": avatar_url}
                with urlopen(origin + avatar_url, timeout=5) as response:
                    assert response.headers.get_content_type() in ("image/png", "image/jpeg") and response.read()
            join_args = {"room_code": room}
            if not code:
                join_args = await room_invitation(ws, origin, room)
                join_args["nickname"] = "临时昵称"
            joined = await call(session, "join_room", **join_args)
            assert joined.structuredContent["room"] == room and joined.structuredContent["ready_requested"] is False
            assert not joined.structuredContent.get("guest_agent")
            view, seat = await observe_roster(session, "云雀", can_start=False)
            assert view["script_status"] == "manual" and seat["ready"] is False
            assert seat["avatarUrl"].startswith("/api/platform/agent/avatar/")
            await expect_unready(session, ws)
            if code:
                bad_script = await session.call_tool("upload_cel_script", {"source": "!("})
                assert bad_script.isError
                await expect_unready(session, ws)
                uploaded = await call(session, "upload_cel_script",
                                      source='{"work": work.put(0, int(arena.shotMuzzle(1.0, 0.0).tankId))}')
                assert uploaded.structuredContent["script_status"] == "active" and not uploaded.structuredContent["ready_requested"]
                await expect_unready(session, ws)
            else:
                assert (await call(session, "set_ready")).structuredContent["ready"] is True
                assert (await call(session, "set_ready", ready=False)).structuredContent["ready"] is False
                await expect_unready(session, ws)
            assert (await call(session, "set_ready")).structuredContent["ready"] is True
            view, seat = await observe_roster(session, "云雀", can_start=True)
            assert seat["ready"] is True and view["script_status"] == ("active" if code else "manual")
            await ws.send(json.dumps({"type": "start"}))
            await host_packet(ws, "state", phase="playing")
            if code:
                await return_to_lobby(ws)
                await observe_roster(session, "云雀", can_start=False, phase="lobby")
                await call(session, "set_ready")
                removed = await call(session, "remove_cel_script")
                assert removed.structuredContent["script_status"] == "manual" and not removed.structuredContent["ready_requested"]
                await expect_unready(session, ws)
            else:
                await exercise_live_controls(session, room, battlefield_update)
                profile = await call(session, "update_agent_profile", nickname="星河", clear_avatar=True)
                assert profile.structuredContent["display_name"] == "星河" and not profile.structuredContent.get("avatar_url")
                _, seat = await observe_roster(session, "星河", can_start=False)
                assert not seat.get("avatarUrl")
            await call(session, "leave_room")


async def exercise_python_runner(origin, room, ws, harness):
    await return_to_lobby(ws)
    strategy = harness / "user_strategy.py"
    strategy.write_text('def decide(observation):\n    return {"fire": observation["self"]["alive"]}\n',
                        encoding="utf-8")
    runner = Path(__file__).resolve().parents[2] / "agents" / "leqra_agent.py"
    process = await asyncio.create_subprocess_exec(
        sys.executable, str(runner), "--server", origin, "--room", room, "--strategy", str(strategy),
        env={**os.environ, "LEQRA_AGENT_CREDENTIALS": str(harness / "agent.sqlite")},
    )
    try:
        async def see_custom_input():
            while True:
                packet = await host_packet(ws, "room", canStart=True)
                pilot = next((p for p in packet["players"] if p["name"] == "星河"), None)
                if pilot and pilot["ready"]:
                    break
            await ws.send(json.dumps({"type": "start"}))
            while True:
                state = await host_packet(ws, "state", phase="playing")
                if any(t["id"] == pilot["id"] and t.get("shotSerial", 0) > 0 for t in state["tanks"]):
                    return
        await asyncio.wait_for(see_custom_input(), 12)
    finally:
        if process.returncode is None:
            process.terminate()
        await process.wait()


async def exercise_guest(parameters, room, ws):
    await ws.send(json.dumps({"type": "guest_invite", "enabled": True}))
    invite = await host_packet(ws, "guest_invite", room=room, enabled=True)
    async with stdio_client(parameters) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            joined = (await call(session, "join_room", room_code=room,
                                 invite_token=invite["invite"], nickname="青鸟")).structuredContent
            assert joined["room"] == room and joined["guest_agent"] and not joined["ready_requested"]
            legacy = (await call(session, "join_guest_room", room_code=room, invite_token=invite["invite"])).structuredContent
            assert legacy["already_joined"] and legacy["tank_id"] == joined["tank_id"]
            while True:
                packet = await host_packet(ws, "room")
                seats = [p for p in packet["players"] if p.get("guestAgent")]
                if seats:
                    break
            assert len(seats) == 1 and seats[0]["name"] == joined["display_name"]
            assert not seats[0]["ready"] and not packet["canStart"]
            await ws.send(json.dumps({"type": "guest_invite", "enabled": False}))
            await host_packet(ws, "guest_invite", enabled=False)
            missing_model = await session.call_tool("upload_cel_script", {"source": FUNCTION_SOURCE})
            assert missing_model.isError
            uploaded = await call(session, "upload_cel_script", source=FUNCTION_SOURCE, model="Fixture Model")
            assert uploaded.structuredContent["script_status"] == "active"
            script_id = uploaded.structuredContent["script_participant_id"]
            assert script_id.startswith("rule-")
            assert (await call(session, "observe")).structuredContent["script_participant_id"] == script_id
            assert (await call(session, "set_ready")).structuredContent["ready"]
            await host_packet(ws, "room", canStart=True)
            await call(session, "leave_room")
            rejected = await session.call_tool("join_guest_room", {
                "room_code": room, "invite_token": invite["invite"],
            })
            assert rejected.isError


async def main():
    origin = os.environ["LEQRA_NATIVE_FIXTURE_URL"]
    assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", origin), "Use ci/with-native-fixture.sh"
    with tempfile.TemporaryDirectory() as tmp:
        harness = Path(tmp)
        config = install_harness(origin, harness)
        owner, code = owner_and_code(origin)
        # Use an empty working directory and an independent credential store. Both
        # processes resolve every module and bundled asset from the installed wheel.
        cwd = harness / "workspace"
        cwd.mkdir()
        (cwd / "avatar.png").write_bytes(base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGPktUhhYGBgYgADAAe/AK133g4sAAAAAElFTkSuQmCC"
        ))
        parameters = StdioServerParameters(
            command=config["command"],
            args=config["args"],
            env={"LEQRA_AGENT_CREDENTIALS": str(harness / "agent.sqlite")},
            cwd=cwd,
        )
        async with connect("ws://" + urlsplit(origin).netloc + "/ws", origin=origin) as ws:
            room = await host_room(ws, origin, owner)
            await ws.send(json.dumps({"type": "set_auto_start", "enabled": False}))
            await host_packet(ws, "room", autoStart=False)
            await exercise_guest(parameters, room, ws)
            await exercise_harness(parameters, origin, room, ws, code)
            first = request(origin, "/api/platform/agent", token=owner)
            assert first["bound"] and len(first["keys"]) == 1 and first["display_name"] == "云雀" and first["avatar_url"]
            await exercise_harness(parameters, origin, room, ws)
            await exercise_python_runner(origin, room, ws, harness)
        later = request(origin, "/api/platform/agent", token=owner)
        assert first["agent_id"] == later["agent_id"] and first["keys"] == later["keys"] and later["display_name"] == "星河"
        assert not later.get("avatar_url")
        # A fresh local bridge can reuse a credential authorized for the remote endpoint.
        remote = request(origin, "/agent/setup.json")["remote_agent"]
        key, bound = authorize_remote_agent(origin, owner, remote)
        fresh = parameters.model_copy(update={"env": {"LEQRA_AGENT_CREDENTIALS": str(harness / "fresh.sqlite")}})
        async with stdio_client(fresh) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                identity = (await call(session, "login_agent", key=key)).structuredContent
                assert identity["agent_id"] == bound["agent_id"] == first["agent_id"]
                assert identity["display_name"] == later["display_name"]
        print("Packaged MCP passed guest play, persistent identity, live control and explicit Python strategy execution.")


if __name__ == "__main__":
    asyncio.run(main())
