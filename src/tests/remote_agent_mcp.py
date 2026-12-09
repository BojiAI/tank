# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp==1.30.0", "websockets>=13,<16"]
# ///
"""Verify an owner's remote Agent from first authorization to an independent leaderboard entry."""
import asyncio
import json
import os
import re
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

from agent_onboarding_mcp import authorize_remote_agent, call, host_packet, host_room, request, room_invitation
from hosted_guest_mcp import configure_one_wave_match, remote_session, watch_hosted_pilot_finish


async def main():
    origin = os.environ["LEQRA_NATIVE_FIXTURE_URL"]
    assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", origin), "Use ci/with-native-fixture.sh"
    email = {"email": "remoteowner@example.test"}
    request(origin, "/api/platform/code/request", email)
    code = request(origin, "/_fixture/mailbox", email)["code"]
    owner = request(origin, "/api/platform/code/verify", dict(email, code=code))
    request(origin, "/api/platform/callsign", {"callsign": "Remote Pilot"}, owner["session"])
    remote = request(origin, "/agent/setup.json")["remote_agent"]
    assert remote["mcp_path"] == "/mcp"
    endpoint = origin + remote["mcp_path"]
    key, bound = authorize_remote_agent(origin, owner["session"], remote)
    reserve_key, second = authorize_remote_agent(origin, owner["session"], remote)
    assert bound["agent_id"] == second["agent_id"] and bound["key_id"] != second["key_id"]
    # An HTTPS-only client can follow the published guide without installing an MCP client.
    async with httpx.AsyncClient() as http:
        guide = await http.get(origin + remote["guide_path"])
        guide.raise_for_status()
        example = guide.text.split("```jsonl\n", 1)[1].split("```", 1)[0]
        headers = {"Authorization": "Bearer " + key, "Accept": "application/json, text/event-stream"}
        for line in example.splitlines():
            message = json.loads(line)
            response = await http.post(endpoint, json=message, headers=headers)
            response.raise_for_status()
            if message["method"] == "initialize":
                headers["MCP-Protocol-Version"] = response.json()["result"]["protocolVersion"]
        assert response.json()["result"]["structuredContent"]["agent_id"] == bound["agent_id"]
    async with connect("ws://" + urlsplit(origin).netloc + "/ws", origin=origin) as host:
        room = await host_room(host, origin, owner["session"])
        await configure_one_wave_match(host)
        # A livestream host distributes the very same invitation to guests and returning Agents.
        invited = await room_invitation(host, origin, room)
        invited.update(nickname="临时昵称", request_id=str(uuid4()))
        async with remote_session(endpoint) as guest:
            temp = (await call(guest, "join_room", **invited)).structuredContent
            assert temp["guest_agent"] and temp["display_name"].startswith(invited["nickname"])
            await call(guest, "leave_room", seat_token=temp["seat_token"])
        async with remote_session(endpoint, key) as session:
            profile = (await call(session, "get_agent_profile")).structuredContent
            assert profile["agent_id"] == bound["agent_id"]
            avatar = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGPktUhhYGBgYgADAAe/AK133g4sAAAAAElFTkSuQmCC"
            updated = (await call(session, "update_agent_profile", nickname="远航", avatar_base64=avatar)).structuredContent
            assert updated["display_name"] == "远航" and updated["avatar_url"].startswith("/api/platform/agent/avatar/")
            seat = (await call(session, "join_room", **invited)).structuredContent
            assert seat["agent_id"] == profile["agent_id"] and not seat["guest_agent"] and not seat["ready"]
            assert seat["display_name"] == updated["display_name"] and "seat_token" not in seat
            await host.send(json.dumps({"type": "start"}))
            await host_packet(host, "error", code="not_ready")
            ready = (await call(session, "upload_cel_script", source='{"fire":true}', ready=True)).structuredContent
            assert ready["ready"] and ready["script_status"] == "active"

        await host_packet(host, "room", canStart=True)
        await host.send(json.dumps({"type": "start"}))
        await watch_hosted_pilot_finish(host, seat["tank_id"])
        entries = request(origin, "/api/rounds/leaderboard?mode=survival")["entries"]
        rows = {row["participantId"]: row for row in entries}
        assert rows[owner["account_id"]]["kind"] == "human"
        pilot = rows[bound["agent_id"]]
        assert pilot["kind"] == "agent" and pilot["rounds"] == 1 and pilot["avatarUrl"] == updated["avatar_url"]

        # Existing clients on the old URL can resume the very same seat.
        async with remote_session(origin + "/mcp/agent", key) as session:
            after = (await call(session, "observe")).structuredContent
            assert after["member"] == seat["member"] and after["phase"] == "matchOver"
        request(origin, "/api/platform/agent/revoke", {"key_id": bound["key_id"]}, owner["session"])
        # HTTP boundary must reject this key even for tool discovery. Compare another independently authorized key.
        async with httpx.AsyncClient() as http:
            response = await http.post(endpoint, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                       headers={"Authorization": "Bearer " + key, "Accept": "application/json, text/event-stream"})
            assert response.status_code == 401
        async with remote_session(endpoint, reserve_key) as session:
            again = (await call(session, "get_agent_profile")).structuredContent
            assert again == updated
    print("A single invitation resolved guest and bound identities. Remote Agent play, scoring and key revocation passed.")


if __name__ == "__main__":
    asyncio.run(main())
