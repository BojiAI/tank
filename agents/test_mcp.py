import asyncio
import base64
import json
import os
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from PIL import Image

import boji_guest
import leqra_mcp
from leqra_controls import Controls
from leqra_observation import BattleEvents, Maze, nearby_projectiles


def make_tank(identifier, x=42, y=42):
    return {"id": identifier, "name": f"Pilot {identifier}", "team": 0, "alive": True, "spawnSerial": 0,
            "x": x, "y": y, "vx": 0, "vy": 0, "r": 17, "angle": 0, "power": "", "cooldown": 0, "shotSerial": 0}


def make_world(walls=()):
    return {"cols": 2, "rows": 1, "width": 168, "height": 84, "walls": list(walls)}


def state(tick=20, round_number=1, spawn=0, phase="playing", ack=None, events=()):
    tank = make_tank(0)
    tank["spawnSerial"] = spawn
    if ack:
        tank["controlAck"] = ack
    return {
        "type": "state", "phase": phase, "generation": round_number, "round": round_number, "tick": tick,
        "world": make_world(), "tanks": [tank, make_tank(1, 126)], "events": list(events),
    }


def full_battlefield_state():
    points = [{"x": 42, "y": 42}, {"x": 332, "y": 42}, {"x": 140, "y": 58}]
    frame = state(events=[{"type": "laser", "id": 1, "tick": 20, "points": points}])
    frame["world"] = {"cols": 9, "rows": 1, "width": 756, "height": 84,
                      "walls": [{"x": 332, "y": 0, "w": 8, "h": 84, "axis": "v", "line": 336}]}
    frame["tanks"][1]["x"] = 710
    frame["bullets"] = [
        {"id": i, "owner": 1, "x": 110 + i, "y": 65, "vx": 0, "vy": 0, "r": 3, "life": 1, "bounces": 0}
        for i in range(1, 12)
    ]
    frame["machineBullets"] = [[99, 1, 6, 0, 660, 30, -846, 0, .2, .85, 1, 0]]
    frame["boostedBulletIds"] = [99]
    frame["pickups"] = [
        {"id": i, "type": "shield", "x": 84 * i + 30, "y": 42, "life": 10}
        for i in range(9)
    ]
    return frame


class MCPControlTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pilot = leqra_mcp.Pilot()
        mock = patch.object(leqra_mcp, "pilot", self.pilot)
        mock.start()
        self.addCleanup(mock.stop)
        self.pilot.task = asyncio.create_task(asyncio.Event().wait())
        self.addAsyncCleanup(self.pilot.disconnect)
        self.pilot.packet({"type": "server_hello", "scopedControls": True, "scopedReady": True})
        self.pilot.packet({"type": "welcome", "room": "test", "id": 0, "member": 3, "spectating": False})

    async def test_game_rules_fall_back_to_an_example_after_disconnect(self):
        self.pilot.packet(state() | {"rules": {"mode": "koth"}})
        self.pilot.task.cancel()
        await asyncio.gather(self.pilot.task, return_exceptions=True)

        rules, diagram = await leqra_mcp.get_game_rules()
        report = json.loads(rules.text)
        self.assertEqual(report["scope"], "reference")
        self.assertIsNone(report["room"])
        self.assertIsNone(report["rules"])
        self.assertEqual(report["mode"], "elimination")
        self.assertEqual(report["map"]["source"], "example")
        self.assertEqual((report["map"]["cols"], report["map"]["rows"]), (7, 7))
        self.assertEqual(diagram.mimeType, "image/png")
        with Image.open(BytesIO(base64.b64decode(diagram.data))) as image:
            self.assertEqual(image.format, "PNG")
            self.assertEqual(image.width, image.height)
            image.verify()

    async def test_ranked_retry_waits_for_confirmation_and_returns_after_settlement(self):
        ended = {"category": "realtime", "matchId": "played", "result": {"status": "settled"}}
        self.pilot.packet({"type": "room", "code": "test", "matchmaking": ended})
        request = asyncio.create_task(leqra_mcp.join_ranked("realtime"))
        self.assertEqual(await self.pilot.room_commands.get(), {"type": "return_party"})
        self.pilot.packet({"type": "welcome", "room": "home", "id": 0, "member": 1})
        self.assertEqual(await self.pilot.room_commands.get(), {"type": "ranked_join", "category": "realtime"})
        ticket = {"category": "realtime", "id": 9}
        self.pilot.packet({"type": "room", "code": "home", "queue": ticket})
        self.assertEqual((await request)["queue"], ticket)
        retry = asyncio.create_task(leqra_mcp.join_ranked("realtime"))
        await self.pilot.room_commands.get()
        self.assertFalse(retry.done())
        self.pilot.packet({"type": "error", "action": "ranked_join", "message": "session expired"})
        with self.assertRaisesRegex(RuntimeError, "session expired"):
            await retry

    async def test_mcp_accepts_json_shaped_cel_as_source_text(self):
        self.script_room()
        source = '{"left": true}'
        task = asyncio.create_task(leqra_mcp.mcp.call_tool("upload_cel_script", {"source": source}))
        packet = await asyncio.wait_for(self.pilot.room_commands.get(), 1)
        self.assertEqual(packet, {"type": "script_upload", "room": "test", "member": 3, "source": source})
        self.script_status("active")
        await task

    async def test_game_rules_use_updated_lobby_settings_with_an_example_map(self):
        self.pilot.packet(state() | {"rules": {"mode": "elimination", "scoreTarget": 3}})
        settings = {"mode": "ctf", "scoreTarget": 6, "pickupRate": "off", "weapons": ["rapid"]}
        self.pilot.packet({"type": "room", "phase": "lobby", "rules": settings})

        rules, _ = await leqra_mcp.get_game_rules()
        report = json.loads(rules.text)
        self.assertEqual(report["scope"], "room")
        self.assertEqual(report["room"], "test")
        self.assertEqual(report["phase"], "lobby")
        self.assertEqual(report["rules"], settings)
        self.assertIn("flag", report["objectives"][0])
        self.assertEqual(report["pickup_effects"], {})
        self.assertEqual(report["map"]["source"], "example")

    async def test_room_observations_follow_auto_start_and_countdown(self):
        for tool in (leqra_mcp.observe, leqra_mcp.sense):
            self.pilot.packet({"type": "room", "phase": "lobby", "autoStart": True, "startCountdownMs": 10000})
            view = await tool()
            self.assertIs(view["auto_start"], True)
            self.assertGreater(view["start_countdown_ms"], 0)
            self.pilot.packet({"type": "room", "phase": "lobby", "autoStart": False})
            view = await tool()
            self.assertIs(view["auto_start"], False)
            self.assertNotIn("start_countdown_ms", view)

    async def test_game_rules_draw_the_observed_round_with_server_rules(self):
        self.pilot.packet({"type": "room", "phase": "countdown",
                           "rules": {"mode": "elimination", "scoreTarget": 3}})
        settings = {"mode": "elimination", "scoreTarget": 9, "timeLimit": 120, "weapons": ["laser"]}
        frame = state(phase="countdown", round_number=2) | {"rules": settings}
        frame["world"] = make_world([{"x": 80, "y": 0, "w": 8, "h": 84, "axis": "v", "line": 84}])
        self.pilot.packet(frame)

        rules, diagram = await leqra_mcp.get_game_rules()
        report = json.loads(rules.text)
        self.assertEqual(report["rules"], settings)
        self.assertEqual(list(report["pickup_effects"]), ["laser"])
        self.assertEqual(report["map"]["source"], "current_round")
        self.assertEqual(report["map"]["generation"], 2)
        self.assertEqual((report["map"]["cols"], report["map"]["rows"]), (2, 1))
        with Image.open(BytesIO(base64.b64decode(diagram.data))) as image:
            self.assertGreater(image.width, image.height)
            wall = image.getpixel((image.width // 2 - 3, image.height // 2))
            floor = image.getpixel((image.width // 4, image.height // 2))
            self.assertNotEqual(wall, floor)

    async def test_control_channels_hold_through_partial_updates(self):
        self.pilot.packet(state(phase="countdown"))
        view = await leqra_mcp.sense()
        queued = await leqra_mcp.control(view["life"], Controls.model_validate({
            "drive": {"heading_deg": 0, "throttle": .4}, "aim": {"point": [42, 80]}, "fire": True,
        }))
        self.assertEqual(queued["status"], "queued")
        self.assertEqual(self.pilot.live_input()["aimY"], 1)
        self.assertEqual(self.pilot.live_input()["stickX"], .4)

        self.pilot.packet(state(tick=22, ack={"id": queued["receipt"]["id"], "tick": 21}))
        view = await leqra_mcp.sense(known_map=view["map_id"])
        self.assertEqual(view["control"]["applied_tick"], 21)
        self.assertNotIn("map", view)
        stopped_drive = await leqra_mcp.control(view["life"], Controls(drive=None), wait_seconds=0)
        self.assertEqual(stopped_drive["status"], "pending")
        self.assertTrue(self.pilot.live_input()["fire"])
        self.assertEqual(self.pilot.live_input()["aimY"], 1)
        self.assertNotIn("stickX", self.pilot.live_input())

        stopped = await leqra_mcp.control(view["life"], Controls(stop=True), wait_seconds=0)
        self.assertFalse(self.pilot.live_input()["fire"])
        self.assertNotIn("aimY", self.pilot.live_input())
        self.assertEqual(stopped["receipt"]["id"], self.pilot.live_input()["control"]["id"])

    async def test_role_notification_for_other_player_keeps_held_input(self):
        self.pilot.packet(state())
        view = await leqra_mcp.sense()
        await leqra_mcp.control(view["life"], Controls(fire=True), wait_seconds=0)
        self.pilot.packet({"type": "identity", "id": 0, "member": 3, "spectating": False})
        self.assertTrue(self.pilot.live_input()["fire"])
        self.pilot.packet({"type": "identity", "id": 8, "member": 3, "spectating": True})
        self.assertEqual(self.pilot.live_input(), {})
        self.assertIsNone((await leqra_mcp.sense())["life"])

    async def test_stale_observation_or_life_cannot_replace_controls(self):
        self.pilot.packet(state())
        view = await leqra_mcp.sense()
        active = await leqra_mcp.control(view["life"], Controls(fire=True), based_on_tick=20, wait_seconds=0)
        stale = await leqra_mcp.control(view["life"], Controls(fire=False), based_on_tick=19, wait_seconds=0)
        self.assertEqual(stale["status"], "stale_observation")
        self.assertTrue(self.pilot.live_input()["fire"])
        self.assertEqual(self.pilot.live_input()["control"]["id"], active["receipt"]["id"])

        self.pilot.packet(state(tick=21, spawn=1))
        stale = await leqra_mcp.control(view["life"], Controls(fire=True), wait_seconds=0)
        self.assertEqual(stale["status"], "stale_life")
        self.assertEqual(self.pilot.live_input(), {})
        self.pilot.packet(state(tick=22, round_number=2, phase="countdown"))
        view = await leqra_mcp.sense(known_map=view["map_id"])
        self.assertIn("map", view)
        self.assertEqual(view["self"]["cell_exits"], "E")

    async def test_receipt_and_event_waiters_can_share_the_same_snapshot(self):
        self.pilot.packet(state())
        view = await leqra_mcp.sense()
        event = asyncio.create_task(leqra_mcp.sense(after_event=0, wait_seconds=1))
        control = asyncio.create_task(leqra_mcp.control(view["life"], Controls(fire=True), wait_seconds=1))
        await asyncio.sleep(0)
        receipt_id = self.pilot.held.id
        self.pilot.packet(state(tick=22, ack={"id": receipt_id, "tick": 21}, events=[
            {"type": "hit", "id": 1, "tick": 22, "player": 1, "owner": 0},
        ]))
        observed, applied = await asyncio.gather(event, control)
        self.assertEqual(applied["status"], "applied")
        self.assertEqual(applied["receipt"]["applied_tick"], 21)
        self.assertEqual(observed["events"][0]["type"], "hit")
        self.assertEqual(observed["event_cursor"], 1)

    async def test_battlefield_subscription_updates_cadence_and_allows_live_control(self):
        updates = asyncio.Queue()
        clock = asyncio.get_running_loop().time

        async def receive(uri):
            updates.put_nowait((str(uri), clock(), json.loads(leqra_mcp.read_battlefield())))

        configuration = await leqra_mcp.sense(interval_seconds=10)
        self.assertEqual(configuration["stream"], {"uri": "leqra://battlefield", "interval_seconds": 10})
        self.pilot.subscribe_battlefield(SimpleNamespace(send_resource_updated=receive))
        subscription = self.pilot.sense_subscription
        self.pilot.packet(state(tick=21))
        await asyncio.sleep(0)
        self.assertTrue(updates.empty())

        await leqra_mcp.sense(interval_seconds=.05)
        uri, first_at, view = await asyncio.wait_for(updates.get(), 1)
        self.assertEqual(uri, "leqra://battlefield")
        self.assertEqual(view["tick"], 21)
        command = asyncio.create_task(leqra_mcp.control(view["life"], Controls(fire=True), wait_seconds=1))
        await asyncio.sleep(0)
        self.pilot.packet(state(tick=22, ack={"id": self.pilot.held.id, "tick": 22}))
        self.pilot.packet(state(tick=23))
        self.assertEqual((await asyncio.wait_for(command, 1))["status"], "applied")
        _, second_at, view = await asyncio.wait_for(updates.get(), 1)
        self.assertEqual(view["tick"], 23)
        self.assertGreaterEqual(second_at - first_at, .045)

        await self.pilot.unsubscribe_battlefield()
        self.pilot.packet(state(tick=24))
        self.assertTrue(subscription.done())
        self.assertTrue(updates.empty())

    async def test_disconnected_battlefield_publishes_one_terminal_update(self):
        updates = asyncio.Queue()

        async def receive(uri):
            updates.put_nowait(json.loads(leqra_mcp.read_battlefield()))

        self.pilot.subscribe_battlefield(SimpleNamespace(send_resource_updated=receive))
        self.pilot.task.cancel()
        await asyncio.gather(self.pilot.task, return_exceptions=True)
        self.pilot.notify()
        self.assertEqual(await asyncio.wait_for(updates.get(), 1), {"status": "disconnected"})
        await asyncio.wait_for(self.pilot.sense_subscription, 1)
        self.assertTrue(updates.empty())

    async def test_battlefield_interval_requires_a_positive_finite_value(self):
        for interval in (0, -1, float("inf"), float("nan")):
            with self.subTest(interval=interval), self.assertRaisesRegex(ValueError, "interval_seconds"):
                await leqra_mcp.sense(interval_seconds=interval)
        self.assertNotIn("stream", await leqra_mcp.sense())

    async def test_full_sense_includes_the_whole_map_and_every_projectile_and_pickup(self):
        frame = full_battlefield_state()
        self.pilot.packet(frame)
        compact = await leqra_mcp.sense()
        self.assertNotIn("walls", compact["map"])
        self.assertEqual(len(compact["projectiles"]), 10)
        self.assertEqual(len(compact["pickups"]), 8)
        self.assertEqual(compact["projectile_count"], 12)
        self.assertEqual(compact["pickup_count"], 9)

        full = await leqra_mcp.sense(full=True, known_map=compact["map_id"])
        self.assertEqual(full["view"], "full")
        self.assertNotEqual(full["map_id"], compact["map_id"])
        self.assertEqual(full["map"]["width"], 756)
        self.assertEqual(full["map"]["walls"], frame["world"]["walls"])
        self.assertEqual(full["opponents"][0]["position"], [710, 42])
        self.assertFalse(full["opponents"][0]["line_of_sight"])
        self.assertEqual(full["self"]["radius"], 17)
        self.assertEqual(len(full["pickups"]), 9)
        self.assertEqual(len(full["projectiles"]), 12)
        self.assertEqual(full["more_projectiles"], 0)
        distant = next(shot for shot in full["projectiles"] if shot["id"] == 99)
        self.assertEqual(distant["kind"], "rapid")
        self.assertTrue(distant["boosted"])
        self.assertEqual(distant["age_s"], .2)
        self.assertEqual(full["events"][0]["points"], frame["events"][0]["points"])

        cached = await leqra_mcp.control(full["life"], Controls(fire=True), known_map=full["map_id"], wait_seconds=0)
        self.assertEqual(cached["observation"]["view"], "full")
        self.assertNotIn("map", cached["observation"])

    async def test_full_subscription_honors_cached_geometry_and_refreshes_when_it_changes(self):
        self.pilot.packet(full_battlefield_state())
        full = await leqra_mcp.sense(full=True, interval_seconds=.2)
        self.assertEqual(json.loads(leqra_mcp.read_battlefield())["map_id"], full["map_id"])
        await leqra_mcp.sense(interval_seconds=.2, known_map=full["map_id"])
        resource = json.loads(leqra_mcp.read_battlefield())
        self.assertNotIn("map", resource)
        self.assertEqual(len(resource["projectiles"]), 12)

        changed = full_battlefield_state()
        changed["world"]["walls"] = []
        self.pilot.packet(changed)
        resource = json.loads(leqra_mcp.read_battlefield())
        self.assertNotEqual(resource["map_id"], full["map_id"])
        self.assertEqual(resource["map"]["walls"], [])
        await leqra_mcp.sense(full=False)
        resource = json.loads(leqra_mcp.read_battlefield())
        self.assertNotIn("walls", resource["map"])
        self.assertEqual(len(resource["projectiles"]), 10)

    async def test_full_sense_is_available_to_a_spectator_without_a_tank(self):
        self.pilot.packet({"type": "identity", "id": 8, "member": 3, "spectating": True})
        self.pilot.packet(full_battlefield_state())
        full = await leqra_mcp.sense(full=True)
        self.assertNotIn("self", full)
        self.assertEqual([tank["id"] for tank in full["tanks"]], [0, 1])
        self.assertEqual(len(full["projectiles"]), 12)
        self.assertEqual(len(full["pickups"]), 9)

    def script_room(self, phase="lobby", script="manual", limit=4096, message_limit=None, ready=False):
        packet = {
            "type": "room", "code": "test", "phase": phase, "host": 1, "scriptLimit": limit,
            "players": [{"id": 0, "member": 3, "script": script, "ready": ready, "connected": True}],
        }
        if message_limit is not None:
            packet["scriptMessageLimit"] = message_limit
        self.pilot.packet(packet)

    def script_status(self, status, member=3, **fields):
        self.pilot.packet({"type": "script_status", "room": "test", "member": member, "status": status, **fields})

    async def next_room_command(self):
        return await asyncio.wait_for(self.pilot.room_commands.get(), 1)

    async def test_join_starts_unready_unless_an_existing_caller_opts_in(self):
        with patch.object(leqra_mcp, "connect_pilot", new_callable=AsyncMock) as connect:
            await leqra_mcp.join_room(" room ")
            connect.assert_awaited_with("room", False)
            await leqra_mcp.join_room("room", ready=True)
            connect.assert_awaited_with("room", True)

    async def test_ready_waits_for_own_seat_confirmation_and_can_be_withdrawn(self):
        # join_room may return as soon as welcome arrives, before the first roster.
        prepare = asyncio.create_task(leqra_mcp.set_ready())
        await asyncio.sleep(0)
        self.assertFalse(prepare.done())
        self.script_room()
        self.assertEqual(await self.next_room_command(), {"type": "ready", "room": "test", "member": 3, "ready": True})
        self.script_room(ready=True)
        self.pilot.packet({"type": "ready_status", "room": "test", "member": 4, "ready": True})
        self.pilot.packet({"type": "ready_status", "room": "another", "member": 3, "ready": True})
        self.pilot.packet({"type": "ready_status", "room": "test", "member": 3, "ready": False})
        await asyncio.sleep(0)
        self.assertFalse(prepare.done())
        self.pilot.packet({"type": "ready_status", "room": "test", "member": 3, "ready": True})
        # The host can start as soon as the server publishes our ready seat.
        self.script_room(phase="countdown", ready=False)
        self.assertIs((await asyncio.wait_for(prepare, 1))["ready"], True)

        self.script_room(phase="matchOver", ready=True)
        withdraw = asyncio.create_task(leqra_mcp.set_ready(False))
        self.assertEqual(await self.next_room_command(), {"type": "ready", "room": "test", "member": 3, "ready": False})
        self.pilot.packet({"type": "ready_status", "room": "test", "member": 3, "ready": False})
        self.script_room(phase="matchOver", ready=False)
        self.assertIs((await asyncio.wait_for(withdraw, 1))["ready"], False)

    async def test_ready_rejection_preserves_connection_and_current_seat(self):
        self.script_room()
        prepare = asyncio.create_task(leqra_mcp.set_ready())
        await self.next_room_command()
        self.pilot.packet({"type": "error", "action": "ready", "message": "Room is busy"})
        with self.assertRaisesRegex(RuntimeError, "Room is busy"):
            await asyncio.wait_for(prepare, 1)
        self.pilot.check_connected()

        prepare = asyncio.create_task(leqra_mcp.set_ready())
        await self.next_room_command()
        self.pilot.packet({"type": "identity", "id": 8, "member": 3, "spectating": True})
        with self.assertRaises(RuntimeError):
            await asyncio.wait_for(prepare, 1)
        with self.assertRaises(RuntimeError):
            await asyncio.wait_for(leqra_mcp.set_ready(), 1)
        self.assertTrue(self.pilot.room_commands.empty())

    async def test_ready_requires_server_support_and_room_setup(self):
        self.script_room(phase="playing")
        with self.assertRaises(RuntimeError):
            await asyncio.wait_for(leqra_mcp.set_ready(), 1)
        self.pilot.packet({"type": "server_hello", "scopedControls": True})
        self.script_room()
        with self.assertRaises(RuntimeError):
            await asyncio.wait_for(leqra_mcp.set_ready(), 1)
        self.assertTrue(self.pilot.room_commands.empty())

    async def test_ready_timeout_can_wait_again_without_sending_a_duplicate(self):
        self.script_room()
        with patch.object(leqra_mcp, "SCRIPT_REPLY_TIMEOUT", 0):
            with self.assertRaisesRegex(RuntimeError, "has not confirmed"):
                await leqra_mcp.set_ready()
        self.assertTrue((await self.next_room_command())["ready"])
        with self.assertRaises(RuntimeError):
            await leqra_mcp.set_ready(False)
        retry = asyncio.create_task(leqra_mcp.set_ready())
        await asyncio.sleep(0)
        self.assertTrue(self.pilot.room_commands.empty())
        self.pilot.packet({"type": "ready_status", "room": "test", "member": 3, "ready": True})
        self.assertIs((await asyncio.wait_for(retry, 1))["ready"], True)

    async def test_cel_upload_and_remove_wait_for_server_confirmation(self):
        self.script_room()
        source = '{"fire": true}'
        upload = asyncio.create_task(leqra_mcp.upload_cel_script(source))
        self.assertEqual(await self.next_room_command(), {
            "type": "script_upload", "room": "test", "member": 3, "source": source,
        })
        self.script_status("active", member=4)
        self.assertEqual(self.pilot.control_mode, "idle")
        self.assertFalse(upload.done())
        self.assertTrue(self.pilot.room_commands.empty())
        self.script_status("active")
        self.assertEqual(await upload, {"control_mode": "cel", "script_status": "active", "ready_requested": False})
        self.assertTrue(self.pilot.room_commands.empty())
        self.pilot.packet(state())
        view = await leqra_mcp.sense()
        self.assertEqual(view["control_mode"], "cel")
        with self.assertRaisesRegex(RuntimeError, "CEL driving is enabled"):
            await leqra_mcp.control(view["life"], Controls(fire=True))
        self.assertEqual(self.pilot.live_input(), {})

        self.script_room(phase="matchOver", script="active")
        remove = asyncio.create_task(leqra_mcp.remove_cel_script())
        self.assertEqual(await self.next_room_command(), {"type": "script_remove", "room": "test", "member": 3})
        self.script_status("manual")
        self.assertEqual((await remove)["script_status"], "manual")
        self.assertTrue(self.pilot.room_commands.empty())
        self.pilot.packet(state(round_number=2, phase="countdown"))
        view = await leqra_mcp.sense()
        result = await leqra_mcp.control(view["life"], Controls(fire=True))
        self.assertEqual(result["status"], "queued")
        self.assertTrue(self.pilot.live_input()["fire"])

    async def test_cel_rejection_preserves_driver_and_allows_retry(self):
        self.script_room(script="active")
        upload = asyncio.create_task(leqra_mcp.upload_cel_script("invalid"))
        await self.next_room_command()
        self.pilot.packet({"type": "error", "action": "script_upload", "code": "bad_script", "message": "Bad CEL"})
        with self.assertRaisesRegex(RuntimeError, "Bad CEL"):
            await upload
        self.assertEqual(self.pilot.control_mode, "cel")
        self.assertTrue(self.pilot.room_commands.empty())

        retry = asyncio.create_task(leqra_mcp.upload_cel_script('{"fire": false}'))
        self.assertEqual((await self.next_room_command())["type"], "script_upload")
        self.script_status("active")
        self.assertEqual((await retry)["script_status"], "active")

    async def test_cel_editability_and_size_checks_keep_the_connection(self):
        self.script_room(phase="playing")
        with self.assertRaisesRegex(RuntimeError, "no queued strategy"):
            await leqra_mcp.remove_cel_script()
        self.script_room(limit=5)
        with self.assertRaisesRegex(ValueError, "1 to 5 UTF-8 bytes"):
            await leqra_mcp.upload_cel_script("坦克")
        self.assertTrue(self.pilot.room_commands.empty())
        self.pilot.check_connected()

    async def test_guest_script_records_follow_the_confirmed_seat(self):
        welcome = {**self.pilot.welcome, "type": "welcome", "guestAgent": True,
                   "scriptParticipantId": "rule-existing"}
        self.pilot.packet(welcome)
        self.assertEqual((await leqra_mcp.observe())["script_participant_id"], "rule-existing")
        self.script_room(phase="playing", script="active")
        upload = asyncio.create_task(leqra_mcp.upload_cel_script("{}", model="Fixture Model"))
        self.assertEqual((await self.next_room_command())["model"], "Fixture Model")
        self.script_status("queued", scriptParticipantId="rule-existing", nextScriptParticipantId="rule-next")
        result = await upload
        self.assertEqual(result["script_participant_id"], "rule-existing")
        self.assertEqual(result["next_script_participant_id"], "rule-next")
        self.script_status("manual", member=99)
        self.assertEqual((await leqra_mcp.observe())["next_script_participant_id"], "rule-next")
        self.script_status("active", promoted=True, scriptParticipantId="rule-next")
        after = await leqra_mcp.observe()
        self.assertEqual(after["script_participant_id"], "rule-next")
        self.assertNotIn("next_script_participant_id", after)
        self.script_status("manual")
        self.assertNotIn("script_participant_id", await leqra_mcp.observe())

    async def test_waiting_guest_can_observe_archived_identity_after_reconnect(self):
        self.pilot.packet({**self.pilot.welcome, "type": "welcome", "guestAgent": True, "spectating": True,
                           "id": 8, "resumed": True, "nextScriptParticipantId": "rule-queued"})
        self.pilot.packet({"type": "room", "code": "test", "phase": "playing", "scriptLimit": 100,
                           "waitingAgents": [{"member": 3, "waitingAgent": True, "nextScript": "queued"}]})
        view = await leqra_mcp.observe()
        self.assertEqual((view["next_script_status"], view["next_script_participant_id"]), ("queued", "rule-queued"))
        self.script_status("queue_cleared", member=4)
        self.assertEqual((await leqra_mcp.observe())["next_script_participant_id"], "rule-queued")
        self.script_status("queue_cleared")
        self.assertNotIn("next_script_participant_id", await leqra_mcp.observe())
        with self.assertRaisesRegex(RuntimeError, "own combat seat"):
            await leqra_mcp.upload_cel_script("{}", model="Fixture Model")
        self.assertTrue(self.pilot.room_commands.empty())

    async def test_next_match_script_preserves_live_controls_until_promotion(self):
        self.script_room(phase="playing")
        self.pilot.packet(state())
        view = await leqra_mcp.sense()
        await leqra_mcp.control(view["life"], Controls(fire=True))
        upload = asyncio.create_task(leqra_mcp.upload_cel_script("{}"))
        self.assertEqual((await self.next_room_command())["type"], "script_upload")
        self.assertTrue(self.pilot.live_input()["fire"])
        self.script_status("queued")
        result = await upload
        self.assertEqual((result["script_status"], result["next_script_status"]), ("manual", "queued"))
        self.assertTrue(self.pilot.live_input()["fire"])
        remove = asyncio.create_task(leqra_mcp.remove_cel_script())
        self.assertEqual((await self.next_room_command())["type"], "script_remove")
        self.script_status("queue_cleared")
        self.assertNotIn("next_script_status", await remove)
        self.script_status("queued")
        self.pilot.packet({"type": "script_status", "room": "test", "member": 3,
                           "status": "active", "promoted": True})
        self.assertEqual(self.pilot.control_mode, "cel")
        self.assertNotIn("next_script_status", await leqra_mcp.sense())

    async def test_cel_upload_respects_the_advertised_message_limit(self):
        source = '//' + '"' * 6000 + '\n{"fire": false}'
        self.script_room(limit=8192)
        with self.assertRaisesRegex(ValueError, "room message limit"):
            await leqra_mcp.upload_cel_script(source)
        self.assertTrue(self.pilot.room_commands.empty())

        self.script_room(limit=8192, message_limit=51200)
        upload = asyncio.create_task(leqra_mcp.upload_cel_script(source))
        packet = await self.next_room_command()
        self.assertEqual(packet["source"], source)
        self.script_status("active")
        self.assertEqual((await upload)["script_status"], "active")

    async def test_cel_timeout_does_not_let_a_late_reply_confirm_the_next_upload(self):
        self.script_room()
        with patch.object(leqra_mcp, "SCRIPT_REPLY_TIMEOUT", 0):
            with self.assertRaisesRegex(RuntimeError, "has not confirmed"):
                await leqra_mcp.upload_cel_script('{"fire": true}')
        await self.next_room_command()
        with self.assertRaisesRegex(RuntimeError, "previous CEL change"):
            await leqra_mcp.upload_cel_script('{"fire": false}')
        self.assertTrue(self.pilot.room_commands.empty())
        self.script_status("active")
        self.assertTrue(self.pilot.room_commands.empty())
        self.assertIsNone(self.pilot.script_request)


class MCPGuideTests(unittest.IsolatedAsyncioTestCase):
    async def test_console_keeps_one_guest_connected_across_commands_and_leaves_on_eof(self):
        pilot = leqra_mcp.Pilot()
        lines, responses, sent = asyncio.Queue(), asyncio.Queue(), []

        async def read_line(*args, **kwargs):
            return await lines.get()

        async def play(server, room, name, decide, **options):
            packet = options["on_packet"]
            packet({"type": "server_hello", "scopedReady": True})
            packet({"type": "welcome", "room": room, "member": 2, "id": 1,
                    "token": "private", "name": "Guest #2", "guestAgent": True})
            packet({"type": "room", "code": room, "phase": "lobby", "players": [{"member": 2}]})
            while True:
                command = await options["room_commands"].get()
                sent.append(command)
                if command["type"] == "ready":
                    packet({**command, "type": "ready_status"})
                if command["type"] == "leave":
                    packet({"type": "left"})

        with patch.object(leqra_mcp, "play", play), patch.object(leqra_mcp, "pilot", pilot), \
                patch.object(boji_guest, "pilot", pilot), patch.object(boji_guest.to_thread, "run_sync", read_line), \
                patch.object(boji_guest, "emit", responses.put_nowait):
            console = asyncio.create_task(boji_guest.run_guest("room", "shared", ""))
            try:
                self.assertEqual((await asyncio.wait_for(responses.get(), 2))["display_name"], "Guest #2")
                self.assertFalse(console.done())
                lines.put_nowait('{"tool":"set_autopilot","arguments":{"enabled":true}}')
                self.assertIn("upload_cel_script", (await asyncio.wait_for(responses.get(), 2))["error"])
                self.assertEqual(pilot.mode, "idle")
                lines.put_nowait('{"tool":"set_ready"}')
                self.assertTrue((await asyncio.wait_for(responses.get(), 2))["ready"])
                lines.put_nowait('{"tool":"register_agent"}')
                self.assertIn("error", await asyncio.wait_for(responses.get(), 2))
                self.assertFalse(console.done())
                lines.put_nowait("")
                await asyncio.wait_for(console, 2)
                self.assertEqual([command["type"] for command in sent], ["ready", "leave"])
                self.assertIsNone(pilot.task)
            finally:
                console.cancel()
                await asyncio.gather(console, return_exceptions=True)

    async def test_guest_seat_uses_public_invite_then_private_resume_without_loading_credentials(self):
        pilot = leqra_mcp.Pilot()
        connections = []
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)

        async def play(server, room, name, decide, **options):
            connections.append(options)
            options["on_packet"]({"type": "welcome", "room": room, "member": 5, "id": 1,
                                  "token": "private-seat", "name": "Sky-5", "guestAgent": True})
            await asyncio.Event().wait()

        with patch.object(leqra_mcp, "pilot", pilot), patch.object(leqra_mcp, "play", play), \
                patch.object(leqra_mcp.AgentIdentity, "store", side_effect=AssertionError), \
                patch.dict(os.environ, {"LEQRA_SERVER": "https://boji.test",
                                        "LEQRA_AGENT_CREDENTIALS": str(Path(directory.name) / "missing")}):
            self.addAsyncCleanup(pilot.disconnect)
            with self.assertRaisesRegex(ValueError, "set_ready"):
                await leqra_mcp.join_room("room", ready=True, invite_token="shared")
            with self.assertRaisesRegex(ValueError, "invitation"):
                await leqra_mcp.join_room("room", invite_token="")
            first = await leqra_mcp.join_room("room", invite_token="shared", nickname="Sky")
            self.assertEqual(first, {"room": "room", "tank_id": 1, "display_name": "Sky-5",
                                     "guest_agent": True, "ready_requested": False})
            self.assertTrue((await leqra_mcp.join_guest_room("room", "shared"))["already_joined"])
            self.assertEqual(len(connections), 1)
            self.assertEqual(connections[0]["guest_invite"], "shared")
            self.assertIsNone(connections[0]["game_session"])
            self.assertIsNone(connections[0]["resume_token"])
            with self.assertRaisesRegex(RuntimeError, "Leave"):
                await leqra_mcp.join_room("room")
            with self.assertRaisesRegex(RuntimeError, "Leave"):
                await leqra_mcp.update_agent_profile(nickname="Changed")
            pilot.task.cancel()
            await asyncio.gather(pilot.task, return_exceptions=True)
            self.assertEqual(await leqra_mcp.resume_room(), first)
            self.assertEqual(connections[1]["resume_token"], "private-seat")
            self.assertEqual(connections[1]["guest_invite"], "")
            self.assertIsNone(connections[1]["game_session"])

    async def test_invited_bound_pilot_does_not_fall_back_when_login_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {
                "LEQRA_SERVER": "https://boji.test", "LEQRA_AGENT_CREDENTIALS": str(Path(directory) / "agent.db")
        }), patch.object(leqra_mcp, "pilot", leqra_mcp.Pilot()), patch.object(leqra_mcp, "play") as play:
            leqra_mcp.credentials().save_key("old-key")
            with patch.object(leqra_mcp.AgentIdentity, "login", side_effect=RuntimeError("revoked")):
                with self.assertRaisesRegex(RuntimeError, "revoked"):
                    await leqra_mcp.join_room("room", invite_token="invite", nickname="guest-name")
            play.assert_not_called()

    def test_connection_check_only_reports_the_configured_origin(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "credentials"
            env = {"LEQRA_SERVER": "https://Example.test:9443", "LEQRA_AGENT_CREDENTIALS": str(path)}
            with patch.dict(os.environ, env), patch.object(leqra_mcp.AgentIdentity, "request", side_effect=AssertionError):
                self.assertEqual(leqra_mcp.get_agent_connection(), {"server": "https://example.test:9443"})
            self.assertFalse(path.exists())

    async def test_elimination_preview_uses_public_mcp_without_credentials_or_room(self):
        self.assertIn("preview_elimination_strategy", boji_guest.GAME_TOOLS)
        with patch.dict(os.environ, {"LEQRA_SERVER": "https://example.test:9443"}), \
                patch.object(leqra_mcp, "streamable_http_client") as transport, \
                patch.object(leqra_mcp, "ClientSession") as client, \
                patch.object(leqra_mcp.AgentIdentity, "store", side_effect=AssertionError):
            transport.return_value.__aenter__.return_value = ("reader", "writer", None)
            session = client.return_value.__aenter__.return_value
            expected = {"mode": "elimination", "scenarios": []}
            session.call_tool.return_value = SimpleNamespace(content=[], isError=False, structuredContent=expected)
            self.assertEqual(await leqra_mcp.preview_elimination_strategy("{}"), expected)
            transport.assert_called_once_with("https://example.test:9443/mcp")
            client.assert_called_once_with("reader", "writer")
            session.initialize.assert_awaited_once()
            session.call_tool.assert_awaited_once_with("preview_elimination_strategy", {"source": "{}"})
            message = leqra_mcp.TextContent(type="text", text="bad_script: invalid CEL")
            session.call_tool.return_value = SimpleNamespace(content=[message], isError=True)
            with self.assertRaisesRegex(ValueError, "bad_script"):
                await leqra_mcp.preview_elimination_strategy("{")

    async def test_local_referee_downloads_use_the_configured_origin(self):
        self.assertIn("get_local_referee", boji_guest.GAME_TOOLS)
        with patch.dict(os.environ, {"LEQRA_SERVER": "https://example.test:9443"}), \
                patch.object(leqra_mcp, "public_strategy_tool", new_callable=AsyncMock) as remote:
            path = "/agent/referees/hash/boji-referee-linux-amd64"
            remote.return_value = {"downloads": [{"path": path, "sha256": "hash"}]}
            result = await leqra_mcp.get_local_referee()
            self.assertEqual(result["downloads"][0]["url"], "https://example.test:9443" + path)
            remote.assert_awaited_once_with("get_local_referee", {})

    async def test_solo_training_forwards_only_the_authored_source_and_map_options(self):
        self.assertIn("train_elimination_strategy", boji_guest.GAME_TOOLS)
        with patch.object(leqra_mcp, "public_strategy_tool", new_callable=AsyncMock) as remote:
            expected = {"seed": 71, "opponent": "normal", "status": "complete"}
            remote.return_value = expected
            self.assertIs(await leqra_mcp.train_elimination_strategy("{}"), expected)
            remote.assert_awaited_once_with("train_elimination_strategy", {"source": "{}", "opponent": "normal"})
            await leqra_mcp.train_elimination_strategy("{}", "hard", 71)
            remote.assert_awaited_with("train_elimination_strategy", {"source": "{}", "opponent": "hard", "seed": 71})
            await leqra_mcp.train_elimination_strategy("{}", "hard", 71, 12)
            remote.assert_awaited_with("train_elimination_strategy", {"source": "{}", "opponent": "hard", "seed": 71, "maps": 12})

    async def test_cel_guide_returns_the_canonical_markdown_without_joining(self):
        path = Path(__file__).resolve().parents[1] / "docs" / "BOT_SCRIPTS.md"
        with patch.object(leqra_mcp, "pilot", leqra_mcp.Pilot()):
            contents = await leqra_mcp.mcp.call_tool("get_cel_script_guide", {})
        (document,) = contents
        self.assertEqual(document.type, "text")
        self.assertEqual(document.text, path.read_text(encoding="utf-8"))


class MCPObservationTests(unittest.TestCase):
    def test_clearance_accounts_for_a_wall_in_an_adjacent_cell(self):
        wall = {"x": 86, "y": 20, "w": 8, "h": 44, "axis": "v", "line": 90}
        maze = Maze(make_world([wall]))
        self.assertTrue(maze.clear((80, 0), (80, 80)))
        self.assertFalse(maze.clear((80, 0), (80, 80), padding=7))

    def test_wall_blocks_projected_contact_and_maze_exit(self):
        wall = {"x": 80, "y": -4, "w": 8, "h": 92, "axis": "v", "line": 84}
        self.assertEqual(Maze(make_world([wall])).exits, [["", ""]])
        frame = state()
        frame["machineBullets"] = [[1, 1, 1, 0, 126, 42, -846, 0, 0, 1, 0, 0]]
        tank = frame["tanks"][0]
        clear = nearby_projectiles(frame, tank, Maze(make_world()), (42, 42))["projectiles"][0]
        blocked = nearby_projectiles(frame, tank, Maze(make_world([wall])), (42, 42))["projectiles"][0]
        self.assertEqual(clear["kind"], "rapid")
        self.assertAlmostEqual(clear["straight_contact_s"], .078)
        self.assertNotIn("straight_contact_s", blocked)

    def test_returning_own_shot_is_a_contact_threat_with_friendly_fire_off(self):
        frame = state()
        frame["rules"] = {"friendlyFire": False}
        for tank in frame["tanks"]:
            tank["team"] = 1
        frame["machineBullets"] = [
            [1, 0, 1, 0, 126, 42, -846, 0, 0, 1, 1, 0],
            [2, 1, 1, 0, 126, 42, -846, 0, 0, 1, 0, 0],
            [3, 0, 1, 0, 70, 42, 846, 0, 0, 1, 0, 0],
        ]
        tank = frame["tanks"][0]
        shots = nearby_projectiles(frame, tank, Maze(make_world()), (42, 42))["projectiles"]
        self.assertEqual(shots[0]["id"], 1)
        self.assertAlmostEqual(shots[0]["straight_contact_s"], .078)
        self.assertTrue(all("straight_contact_s" not in shot for shot in shots[1:]))

    def test_event_cursor_pages_and_reports_a_gap(self):
        feed = BattleEvents()
        feed.ingest([{"id": i, "type": "hit"} for i in range(1, 20)])
        feed.ingest([{"id": 19, "type": "hit"}, {"id": 22, "type": "roundEnd"}])
        first = feed.read(0)
        second = feed.read(first["event_cursor"])
        self.assertEqual([e["id"] for e in first["events"]], list(range(1, 17)))
        self.assertEqual([e["id"] for e in second["events"]], [17, 18, 19, 22])
        self.assertTrue(second["event_history_gap"])
        self.assertFalse(second["more_events"])
        self.assertEqual(feed.read(second["event_cursor"])["events"], [])
