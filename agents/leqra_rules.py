"""Fixed-maze rules and top-down map diagrams for MCP pilots."""

from io import BytesIO

from PIL import Image, ImageDraw

from leqra_observation import Maze


MODE_OBJECTIVES = {
    "elimination": (
        "The last living tank or team wins the round and earns one point. "
        "If every tank is destroyed, or multiple sides survive the round timer, the round is a draw.",
        "The first side to reach scoreTarget round wins takes the match. "
        "timeLimit is measured in seconds per round. Destroyed tanks wait for the next round.",
    ),
    "ctf": (
        "A capture scores when the enemy flag reaches the carrier's home flag while their own flag is at base.",
        "Reach scoreTarget or lead when the match timer expires. A tied clock starts sudden death.",
    ),
    "koth": (
        "Uncontested hill control scores points. Reaching scoreTarget or leading at the time limit wins the match.",
        "A tied clock starts sudden death.",
    ),
    "survival": (
        "The squad wins by clearing scoreTarget waves. Each wave has a time limit.",
    ),
    "infinity": ("Choose a fixed-maze room to play with this MCP pilot.",),
}

PICKUP_EFFECTS = {
    "rapid": "Machine gun with fast ricocheting shots.",
    "scatter": "Shotgun that fires three pellets per volley.",
    "shield": "Each shield charge absorbs a hit.",
    "homing": "Missile that seeks visible enemies and can bounce off walls.",
    "grenade": "Seeks visible enemies and explodes on tank contact, at the end of its fuse, or on a new fire press. "
               "Walls block the blast.",
    "speed": "Increases movement and turning speed, with stacking boosts.",
    "laser": "Instant ricocheting beam that can hit multiple tanks.",
    "cannon": "Piercing shell that travels through inner walls and bounces off the outer boundary.",
    "ghost": "Lets the tank drive through inner walls.",
    "starman": "Grants invulnerability, wall passage, contact damage and zero firing cooldown. "
               "Powered weapons gain free shots and pause their timers. Standard shells keep their five-slot limit.",
}


def describe_rules(rules):
    settings = rules or {}
    mode = "infinity" if settings.get("infinity") else settings.get("mode", "elimination")
    allowed_pickups = [] if settings.get("pickupRate") == "off" else settings.get("weapons")
    return {
        "scope": "room" if rules else "reference",
        "mode": mode,
        "rules": rules,
        "objectives": MODE_OBJECTIVES.get(mode, ()),
        "combat": [
            "One unprotected hit destroys a tank. Spawn protection temporarily prevents firing.",
            "Standard shells ricochet off walls. Your weapons can hit you after launch, including returning shots and your own grenade blasts.",
            "Team rooms default to friendly fire off. The host can enable damage to teammates during setup.",
            "A tank life may have five standard shells in flight. Shells still in play count again after you "
            "switch back from a powered weapon. Passive pickups preserve ammunition.",
            "Drive over pickups to collect them. A new weapon replaces the active weapon. "
            "pickupRate controls spawn frequency, and weapons lists the enabled pickups.",
        ],
        "pickup_effects": {name: effect for name, effect in PICKUP_EFFECTS.items()
                           if allowed_pickups is None or name in allowed_pickups},
        "live_control": (
            "Use sense for the current battlefield and life token, then control to hold drive, aim and fire. "
            "Holding fire repeats ordinary fire when ready. Release and press again to detonate an armed grenade."
        ),
    }


def _example_maze():
    # Wall masks from one server-generated compact 7×7 maze, in row order.
    horizontal = ("1111111", "0000010", "1101010", "0000100", "0101000", "1110110", "0000000", "1111111")
    vertical = ("10000001", "10010011", "10001101", "11010011", "10000011", "11010011", "10100001")
    cell, thickness = 84, 8
    half = thickness / 2
    walls = []
    for axis, mask, width, height in (
        ("h", horizontal, cell + thickness, thickness),
        ("v", vertical, thickness, cell + thickness),
    ):
        for row, band in enumerate(mask):
            for col, present in enumerate(band):
                if present == "1":
                    x, y = col * cell, row * cell
                    walls.append({"x": x - half, "y": y - half, "w": width, "h": height,
                                  "axis": axis, "line": y if axis == "h" else x})
    return Maze({"cols": 7, "rows": 7, "width": 7 * cell, "height": 7 * cell, "walls": walls})


EXAMPLE_MAZE = _example_maze()


def render_maze(maze):
    """Render world geometry with zero-based column and row labels."""
    padding = 24
    scale = 504 / max(maze.width, maze.height)
    right = padding + round(maze.width * scale)
    bottom = padding + round(maze.height * scale)
    image = Image.new("RGB", (right + padding, bottom + padding), "#f1f5f9")
    draw = ImageDraw.Draw(image)
    draw.rectangle((padding, padding, right, bottom), fill="#ffffff")
    for col in range(maze.cols):
        x = padding + round(col * maze.cell_width * scale)
        center = padding + (col + .5) * maze.cell_width * scale
        draw.line((x, padding, x, bottom), fill="#d0dbe6")
        draw.text((center, padding / 2), str(col), fill="#30445a", anchor="mm")
    for row in range(maze.rows):
        y = padding + round(row * maze.cell_height * scale)
        center = padding + (row + .5) * maze.cell_height * scale
        draw.line((padding, y, right, y), fill="#d0dbe6")
        draw.text((padding / 2, center), str(row), fill="#30445a", anchor="mm")
    for wall in maze.walls:
        left, top = wall["x"], wall["y"]
        bounds = (left, top, left + wall["w"], top + wall["h"])
        draw.rectangle(tuple(padding + round(value * scale) for value in bounds), fill="#23364a")
    with BytesIO() as png:
        image.save(png, format="PNG")
        return png.getvalue()
