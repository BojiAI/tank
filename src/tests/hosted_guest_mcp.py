# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp==1.30.0", "websockets>=13,<16"]
# ///
"""Play a complete server-hosted match after the inviting Agent closes its MCP client."""
import asyncio
from contextlib import asynccontextmanager
import json
import os
import re
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from websockets.asyncio.client import connect

from agent_onboarding_mcp import FUNCTION_SOURCE, authorize_remote_agent, call, host_packet, host_room, request, room_invitation


@asynccontextmanager
async def remote_session(endpoint, key=None):
    headers = {"Authorization": "Bearer " + key} if key else {}
    async with httpx.AsyncClient(headers=headers) as http:
        async with streamable_http_client(endpoint, http_client=http) as (reader, writer, _):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                yield session


async def configure_one_wave_match(host):
    rules = (await host_packet(host, "room"))["rules"]
    # A one-wave match ends on either a cleared field or the server clock.
    rules.update(mode="survival", teamMode="teams", mapSize="compact", scoreTarget=1, timeLimit=30)
    await host.send(json.dumps({"type": "rules", "rules": rules}))
    await host_packet(host, "room", rules=rules)
    await host.send(json.dumps({"type": "set_auto_start", "enabled": False}))
    await host_packet(host, "room", autoStart=False)


async def watch_hosted_pilot_finish(host, tank_id):
    async def watch_match():
        fired = False
        while True:
            state = await host_packet(host, "state")
            fired |= any(t["id"] == tank_id and t.get("shotSerial", 0) > 0 for t in state["tanks"])
            if state["phase"] == "matchOver":
                assert fired, "Hosted strategy never fired after the remote client closed"
                return

    await asyncio.wait_for(watch_match(), 60)


async def main():
    origin = os.environ["LEQRA_NATIVE_FIXTURE_URL"]
    assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", origin), "Use ci/with-native-fixture.sh"
    email = {"email": "hosted@example.test"}
    request(origin, "/api/platform/code/request", email)
    code = request(origin, "/_fixture/mailbox", email)["code"]
    owner = request(origin, "/api/platform/code/verify", dict(email, code=code))
    request(origin, "/api/platform/callsign", {"callsign": "Hosted Pilot"}, owner["session"])
    manifest = request(origin, "/agent/setup.json")
    remote = manifest["remote_agent"]
    assert remote["mcp_path"] == manifest["hosted_guest"]["mcp_path"] == "/mcp"
    endpoint = origin + remote["mcp_path"]
    async with connect("ws://" + urlsplit(origin).netloc + "/ws", origin=origin) as host:
        room = await host_room(host, origin, owner["session"])
        await configure_one_wave_match(host)
        payload = await room_invitation(host, origin, room)
        # Every supported invitation route must recover the same seat after a lost response.
        payload.update(nickname="苍鹭", request_id=str(uuid4()))
        async with remote_session(endpoint) as session:
            tools = {tool.name for tool in (await session.list_tools()).tools}
            assert {"join_room", "join_guest_room", "observe", "set_ready", "upload_cel_script", "control", "leave_room"} <= tools
            assert "update_agent_profile" not in tools
            joined = (await call(session, "join_room", **payload)).structuredContent
            token = joined["seat_token"]
            assert joined["ready"] is False and joined["guest_agent"] is True
            retried = (await call(session, "join_guest_room", **payload)).structuredContent
            via_http = request(origin, "/api/guest/join", payload)
            for retry in (retried, via_http):
                assert retry["seat_token"] == token and retry["member"] == joined["member"]
            guide = (await call(session, "get_cel_script_guide")).structuredContent
            assert "CEL" in guide["guide"]
            await host.send(json.dumps({"type": "start"}))
            await host_packet(host, "error", code="not_ready")
            result = (await call(session, "upload_cel_script", seat_token=token,
                                 source=FUNCTION_SOURCE, model="test-model", harness="test-harness", ready=True)).structuredContent
            assert result["ready"] and result["script_status"] == "active"
            script_id = result["script_participant_id"]
            assert script_id.startswith("rule-")

        # No guest requests from here until the host sees the natural end of the match.
        await host_packet(host, "room", canStart=True)
        await host.send(json.dumps({"type": "guest_invite", "enabled": False}))
        await host_packet(host, "guest_invite", enabled=False)
        await host.send(json.dumps({"type": "start"}))
        await host_packet(host, "state", phase="playing")
        # Binding during guest play affects future admissions. It conveys no right to the existing seat.
        key, bound = authorize_remote_agent(origin, owner["session"], remote)
        async with remote_session(endpoint, key) as session:
            profile = (await call(session, "get_agent_profile")).structuredContent
            assert profile["agent_id"] == bound["agent_id"]
            assert (await session.call_tool("observe", {})).isError
        await watch_hosted_pilot_finish(host, joined["tank_id"])
        view = request(origin, "/api/guest/observe", token=token)
        assert view["phase"] == "matchOver" and view["guest_agent"] and view["member"] == joined["member"]
        # Journal application may follow the published match result.
        for _ in range(50):
            entries = request(origin, "/api/rounds/leaderboard?mode=survival")["entries"]
            if len(entries) >= 2:
                break
            await asyncio.sleep(0.1)
        assert {(row["participantId"], row["kind"], row["rounds"]) for row in entries} == {
            (owner["account_id"], "human", 1), (script_id, "script", 1),
        }
        assert {tuple(row[key] for key in ("wins", "losses", "draws")) for row in entries} in (
            {(1, 0, 0)}, {(0, 1, 0)},
        )
        async with remote_session(endpoint) as session:
            await call(session, "leave_room", seat_token=token)
            assert (await session.call_tool("observe", {"seat_token": token})).isError
        await host.send(json.dumps({"type": "lobby"}))
        await host_packet(host, "room", phase="lobby")
        async with remote_session(endpoint, key) as session:
            formal = (await call(session, "join_room", room_code=room)).structuredContent
            assert formal["agent_id"] == bound["agent_id"] and not formal["guest_agent"] and not formal["ready"]
            await call(session, "leave_room")
    print("Guest and bound admissions shared /mcp. Binding during guest play preserved the seat and leaderboard attribution.")


if __name__ == "__main__":
    asyncio.run(main())
