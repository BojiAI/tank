"""Join a BOJI guest seat and keep its game tools available on a persistent terminal."""

import argparse
import asyncio
import json
import os
import sys

from anyio import to_thread
from mcp.server.fastmcp.exceptions import ToolError

from leqra_identity import setup_origin
from leqra_mcp import join_guest_room, leave_room, mcp, pilot


GAME_TOOLS = frozenset((
    "observe", "sense", "act", "control", "set_ready", "get_game_rules",
    "get_cel_script_guide", "get_local_referee", "preview_elimination_strategy", "train_elimination_strategy", "upload_cel_script", "remove_cel_script", "resume_room", "leave_room",
))


def emit(data):
    print(json.dumps(data, ensure_ascii=False, separators=(",", ":")), flush=True)


async def run_guest(room, invite, nickname):
    joined = await join_guest_room(room, invite, nickname)
    try:
        emit(joined)
        while True:
            line = await to_thread.run_sync(sys.stdin.readline, abandon_on_cancel=True)
            if not line:
                return
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("Send a JSON object with tool and optional arguments")
                tool = request.get("tool")
                arguments = request.get("arguments", {})
                if tool == "set_autopilot":
                    raise ValueError("set_autopilot was removed. Use sense and control, or upload your own CEL source with upload_cel_script.")
                if tool not in GAME_TOOLS or not isinstance(arguments, dict):
                    raise ValueError("Use a guest gameplay tool with an arguments object")
                result = await mcp.call_tool(tool, arguments)
                # FastMCP returns content blocks or a pair with the structured result.
                if isinstance(result, tuple):
                    result = result[1]
                elif not isinstance(result, dict):
                    result = [block.model_dump(mode="json", exclude_none=True) for block in result]
                emit(result)
                if tool == "leave_room":
                    return
            except (ValueError, TypeError, ToolError) as error:
                emit({"error": str(error)})
    finally:
        try:
            if pilot.task and not pilot.task.done():
                await leave_room()
        finally:
            await pilot.disconnect()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True, type=setup_origin)
    parser.add_argument("--room", required=True)
    parser.add_argument("--nickname", default="")
    args = parser.parse_args()
    os.environ["LEQRA_SERVER"] = args.server
    print("Enter the guest invitation token, then keep this session open for game tools.", file=sys.stderr)
    try:
        invite = input().strip()
        asyncio.run(run_guest(args.room, invite, args.nickname))
    except KeyboardInterrupt:
        pass
    except (EOFError, OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"BOJI guest: {error}\n")


if __name__ == "__main__":
    main()
