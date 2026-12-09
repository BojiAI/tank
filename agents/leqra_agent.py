"""Connect a Python decision function to a fixed-maze Leqra room."""

import argparse
import asyncio
import importlib.util
import inspect
import json
import math
from pathlib import Path
from urllib.parse import urlsplit

from leqra_identity import AgentIdentity, server_origin

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

GAME_PROTOCOL = 2
BUTTONS = ("forward", "reverse", "left", "right", "fire", "aimOnly")
AXES = ("stickX", "stickY", "aimX", "aimY")
INPUT_INTERVAL = 0.05
MIN_INPUT_INTERVAL = 1 / 60
MAX_OBSERVATION_AGE = 0.30
MAX_ROOM_MESSAGE_BYTES = 8192
SCRIPT_ACTIONS = ("script_upload", "script_remove")


def encode_room_message(packet):
    return json.dumps(packet, allow_nan=False, ensure_ascii=False, separators=(",", ":"))


def normalize(action):
    if not isinstance(action, dict):
        raise ValueError("decide() must return a dictionary")
    unknown = action.keys() - set(BUTTONS + AXES)
    if unknown:
        raise ValueError(f"Unknown action fields: {', '.join(sorted(unknown))}")
    result = {}
    for field, value in action.items():
        if field in BUTTONS:
            if not isinstance(value, bool):
                raise ValueError(f"{field} must be a boolean")
        elif type(value) not in (int, float) or not -1 <= value <= 1 or not math.isfinite(value):
            raise ValueError(f"{field} must be a finite number from -1 to 1")
        result[field] = value
    return result


async def play(
    server, room, name, decide, decision_interval=0.1, *, on_packet=None,
    announce=True, live_input=None, input_changed=None, room_commands=None, ready=True,
    game_session=None, resume_token=None, watch_ranked=False, guest_invite=None, room_invite=None,
):
    """Run a caller's strategy or forward live controls until disconnection."""
    if decide is None and live_input is None:
        raise ValueError("Supply a decide(observation) function or a live input callback")
    origin = urlsplit(server_origin(server))
    guest = guest_invite is not None
    if guest and (not room or game_session or watch_ranked or not (guest_invite or resume_token)):
        raise ValueError("Guests need a room invitation or a reserved seat")
    if not guest and game_session is None:
        identity = await asyncio.to_thread(AgentIdentity(server).login)
        game_session, name = identity["game_session"], identity["display_name"]
    scheme = "wss" if origin.scheme == "https" else "ws"
    async with connect(f"{scheme}://{origin.netloc}/ws", origin=f"{origin.scheme}://{origin.netloc}") as ws:
        async def send(packet):
            await ws.send(encode_room_message(packet))

        async def receive(*, observing=False):
            packet = json.loads(await ws.recv())
            if (observing and room_commands is not None and packet["type"] == "error"
                    and packet.get("action") in (*SCRIPT_ACTIONS, "ready", "ranked_join", "queue_cancel", "ranked_forfeit")):
                return packet
            if packet["type"] in ("error", "room_offline", "kicked"):
                raise RuntimeError(packet.get("message") or packet["type"])
            return packet

        async def expect(kind):
            while True:
                packet = await asyncio.wait_for(receive(), timeout=10)
                if packet["type"] == kind:
                    return packet

        hello = await expect("server_hello")
        if hello["protocol"] != GAME_PROTOCOL:
            raise RuntimeError(f"Unsupported Leqra protocol {hello['protocol']}")
        if live_input is not None and on_packet:
            on_packet(hello)
        await send({"type": "client_hello", "protocol": GAME_PROTOCOL, "version": hello["version"]})
        await expect("client_ready")
        if watch_ranked:
            await send({"type": "ranked_watch", "game_session": game_session})
            active = await expect("ranked_active")
            room = active.get("room")
            if not room:
                raise RuntimeError("No active CEL match")
        if guest:
            admission = {"token": resume_token} if resume_token else {"invite": guest_invite, "name": name}
            await send({"type": "join_guest", "code": room, **admission})
        else:
            admission = {"type": "join" if room else "create", "code": room, "name": name,
                         "game_session": game_session, "token": resume_token or "", "spectating": watch_ranked}
            if room_invite is not None:
                admission["invite"] = room_invite
            await send(admission)
        welcome = await expect("welcome")
        if guest and not (welcome.get("guestAgent") and welcome.get("name")):
            raise RuntimeError("Server did not confirm a guest Agent seat")
        if ready:
            await send({"type": "ready", "ready": True})
        if announce:
            ready_note = " Ready." if ready else ""
            print(f"Joined {welcome['room']} as {name} (tank {welcome['id']}).{ready_note}", flush=True)
        if on_packet:
            on_packet(welcome)

        clock = asyncio.get_running_loop().time
        observation, world, action = None, None, {}
        snapshot_at = action_at = 0
        life = action_life = None

        async def observe():
            nonlocal observation, world, snapshot_at, life
            while True:
                packet = await receive(observing=True)
                if on_packet:
                    on_packet(packet)
                if packet["type"] == "infinity_start":
                    raise RuntimeError("Select a fixed-maze room for this adapter")
                if packet["type"] == "room" and packet.get("infinityActive"):
                    raise RuntimeError("Select a fixed-maze room for this adapter")
                if packet["type"] == "room" and packet.get("code"):
                    welcome["room"] = packet["code"]
                if packet["type"] == "welcome":
                    welcome.update(packet)
                    world = observation = life = None
                if packet["type"] == "identity":
                    identity = {key: packet[key] for key in ("id", "member", "spectating")}
                    if any(welcome.get(key) != value for key, value in identity.items()):
                        welcome.update(identity)
                        observation = life = None
                if decide is None or packet["type"] != "state":
                    continue
                if packet.get("world") is not None:
                    world = packet["world"]
                tank = next((t for t in packet.get("tanks") or [] if t["id"] == welcome["id"]), None)
                life = None
                observation = None
                if (
                    packet["phase"] == "playing" and world and tank and tank["alive"]
                    and ((packet.get("objectives") or {}).get("survival") or {}).get("status") != "break"
                ):
                    life = (packet["generation"], packet["round"], tank["spawnSerial"])
                    observation = {**packet, "world": world, "self": tank}
                    snapshot_at = clock()

        async def think():
            nonlocal action, action_at, action_life
            while True:
                current, received, tank_life = observation, snapshot_at, life
                if current and clock() - received <= MAX_OBSERVATION_AGE:
                    result = await asyncio.to_thread(decide, current)
                    if life == tank_life and clock() - received <= MAX_OBSERVATION_AGE:
                        action = normalize(result)
                        action_at, action_life = received, tank_life
                await asyncio.sleep(decision_interval)

        async def control():
            seq = 0
            last_sent = 0.0
            while True:
                if input_changed is not None:
                    delay = MIN_INPUT_INTERVAL - (clock() - last_sent)
                    if delay > 0:
                        await asyncio.sleep(delay)
                    input_changed.clear()
                direct = live_input() if live_input is not None else None
                if direct is None:
                    fresh = life is not None and action_life == life and clock() - action_at <= MAX_OBSERVATION_AGE
                    direct = action if fresh else {}
                seq += 1
                last_sent = clock()
                await send({"type": "input", "room": welcome["room"], "seq": seq, **direct})
                if input_changed is None:
                    await asyncio.sleep(INPUT_INTERVAL)
                else:
                    try:
                        await asyncio.wait_for(input_changed.wait(), INPUT_INTERVAL)
                    except asyncio.TimeoutError:
                        pass

        async def send_room_commands():
            while True:
                await send(await room_commands.get())

        tasks = [asyncio.create_task(observe()), asyncio.create_task(control())]
        if decide is not None:
            tasks.append(asyncio.create_task(think()))
        if room_commands is not None:
            tasks.append(asyncio.create_task(send_room_commands()))
        try:
            await asyncio.gather(*tasks)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="http://127.0.0.1:8080")
    parser.add_argument("--room", required=True, help="Room code from the browser")
    parser.add_argument("--strategy", type=Path, required=True, metavar="FILE.py",
                        help="Your Python module defining a synchronous decide(observation) function")
    args = parser.parse_args()
    try:
        spec = importlib.util.spec_from_file_location("leqra_strategy", args.strategy)
        if spec is None or spec.loader is None:
            raise ValueError("--strategy expects a Python source file")
        strategy = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(strategy)
        decide = getattr(strategy, "decide", None)
        if not callable(decide) or inspect.iscoroutinefunction(decide):
            raise ValueError("The strategy must define a synchronous decide(observation) function")
        try:
            inspect.signature(decide).bind(object())
        except (TypeError, ValueError) as error:
            raise ValueError("decide must accept the observation as one positional argument") from error
        asyncio.run(play(args.server, args.room, "", decide))
    except KeyboardInterrupt:
        pass
    except (AttributeError, ConnectionClosed, ImportError, OSError, RuntimeError, SyntaxError, ValueError, asyncio.TimeoutError) as error:
        parser.exit(1, f"Agent stopped: {error}\n")


if __name__ == "__main__":
    main()
