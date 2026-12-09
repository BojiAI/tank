"""Structured observations of the authoritative fixed-maze snapshots."""

from collections import deque
import math

from maze_geometry import clear_path, wall_entry

CARDINALS = {"N": (0, -1), "E": (1, 0), "S": (0, 1), "W": (-1, 0)}
BATTLE_EVENTS = {
    "roundStart", "roundEnd", "matchEnd", "suddenDeath", "respawn", "hit",
    "shield", "pickup", "objective", "blast", "laser",
}
PROJECTILE_LIMIT = 10
PICKUP_LIMIT = 8


class BattleEvents:
    """Keep important transitions even when the next tool call takes several seconds."""

    def __init__(self):
        self.history = deque(maxlen=256)
        self.latest = 0
        self.lost_through = 0

    def ingest(self, events):
        for event in events:
            identifier = event["id"]
            if identifier <= self.latest:
                continue
            if identifier > self.latest + 1:
                self.lost_through = identifier - 1
            self.latest = identifier
            if event["type"] in BATTLE_EVENTS:
                if len(self.history) == self.history.maxlen:
                    self.lost_through = max(self.lost_through, self.history[0]["id"])
                fields = ("id", "tick", "generation", "type", "player", "owner", "x", "y", "endX", "endY", "radius", "points")
                item = {name: event[name] for name in fields if name in event}
                if event.get("text"):
                    item["text"] = event["text"]
                self.history.append(item)

    def changed(self, after):
        return after > self.latest or after < self.lost_through or bool(self.history and self.history[-1]["id"] > after)

    def read(self, after):
        if after is None:
            return {"events": list(self.history)[-6:], "event_cursor": self.latest}
        if after > self.latest:
            return {**self.read(None), "event_history_gap": True, "more_events": False}
        ready = [item for item in self.history if item["id"] > after]
        page = ready[:16]
        more = len(ready) > len(page)
        return {
            "events": page,
            "event_cursor": page[-1]["id"] if more else self.latest,
            "event_history_gap": after < self.lost_through,
            "more_events": more,
        }


class Maze:
    def __init__(self, world):
        self.cols, self.rows = world["cols"], world["rows"]
        self.width, self.height = world["width"], world["height"]
        self.cell_width, self.cell_height = self.width / self.cols, self.height / self.rows
        self.walls = world["walls"]
        self.wall_cells = [[] for _ in range(self.cols * self.rows)]
        blocked = set()
        for index, wall in enumerate(self.walls):
            left, top = wall["x"], wall["y"]
            for cell in self.box_cells(left, top, left + wall["w"], top + wall["h"]):
                self.wall_cells[cell].append(index)
            if wall["axis"] == "h":
                row = round(wall["line"] / self.cell_height)
                for col in range(self.cols):
                    if wall["x"] <= (col + .5) * self.cell_width <= wall["x"] + wall["w"]:
                        blocked.update(((col, row, "N"), (col, row - 1, "S")))
            else:
                col = round(wall["line"] / self.cell_width)
                for row in range(self.rows):
                    if wall["y"] <= (row + .5) * self.cell_height <= wall["y"] + wall["h"]:
                        blocked.update(((col, row, "W"), (col - 1, row, "E")))
        self.exits = [
            ["".join(direction for direction, (dx, dy) in CARDINALS.items()
                     if 0 <= col + dx < self.cols and 0 <= row + dy < self.rows
                     and (col, row, direction) not in blocked)
             for col in range(self.cols)]
            for row in range(self.rows)
        ]

    def cell(self, x, y):
        return [min(self.cols - 1, max(0, int(x / self.cell_width))),
                min(self.rows - 1, max(0, int(y / self.cell_height)))]

    def box_cells(self, left, top, right, bottom):
        c0, r0 = self.cell(left, top)
        c1, r1 = self.cell(right, bottom)
        return (row * self.cols + col for row in range(r0, r1 + 1) for col in range(c0, c1 + 1))

    def walls_along(self, start, end, padding):
        x, y = start
        u, v = end
        cells = self.box_cells(min(x, u) - padding, min(y, v) - padding,
                               max(x, u) + padding, max(y, v) + padding)
        indices = {index for cell in cells for index in self.wall_cells[cell]}
        return (self.walls[index] for index in indices)

    def clear(self, start, end, padding=0):
        return clear_path(start, end, self.walls_along(start, end, padding), padding)

    def layout(self, *, full=False):
        layout = {"cols": self.cols, "rows": self.rows, "cell_size": [self.cell_width, self.cell_height],
                  "exits": self.exits}
        if full:
            layout.update(width=self.width, height=self.height, walls=self.walls)
        return layout

    def clearance(self, tank):
        x, y = tank["x"], tank["y"]
        reach = max(self.width, self.height)
        padding = tank["r"]
        clearance = {}
        for direction, (dx, dy) in CARDINALS.items():
            end = (x + dx * reach, y + dy * reach)
            hits = (wall_entry((x, y), end, wall, padding) for wall in self.walls_along((x, y), end, padding))
            clearance[direction] = round(reach * min((t for t in hits if t is not None), default=1), 1)
        return clearance


def bearing(dx, dy):
    return round(math.degrees(math.atan2(dy, dx)), 1)


def tank_pose(tank, maze, *, full=False):
    pose = {
        "id": tank["id"], "name": tank["name"], "team": tank["team"], "alive": tank["alive"],
        "position": [tank["x"], tank["y"]], "velocity": [tank["vx"], tank["vy"]],
        "turret_deg": round(math.degrees(tank["angle"]), 1),
        "hull_deg": round(math.degrees(tank.get("bodyAngle", 0) if tank.get("independentAim") else tank["angle"]), 1),
        "weapon": tank["power"] or "standard", "cooldown_s": tank["cooldown"],
    }
    if maze is not None:
        pose["cell"] = maze.cell(tank["x"], tank["y"])
    for source, target in (
        ("invulnerable", "invulnerable_s"), ("shield", "shield_s"), ("shieldCharges", "shield_charges"),
        ("ghostTime", "ghost_s"), ("speedStacks", "speed_stacks"), ("speedTime", "speed_s"),
        ("starmanTime", "starman_s"), ("powerTime", "weapon_s"), ("spawnProtected", "spawn_protected"),
        ("respawnTime", "respawn_s"),
    ):
        if tank.get(source):
            pose[target] = tank[source]
    if pose["weapon"] != "standard":
        pose["ammo"] = tank.get("machineRounds" if pose["weapon"] == "rapid" else "charges", 0)
    if full:
        pose.update(radius=tank["r"], shots=tank.get("shotSerial", 0))
    return pose


def shot_stream(state):
    yield from state.get("bullets") or ()
    for identifier, owner, _, _, x, y, vx, vy, age, life, bounces, _ in state.get("machineBullets") or ():
        yield {"id": int(identifier), "owner": int(owner), "x": x, "y": y, "vx": vx, "vy": vy,
               "kind": "rapid", "age": age, "life": life, "r": 3.5 / 3, "bounces": int(bounces)}


def projectile_pose(shot, boosted_ids=None):
    pose = {
        "id": shot["id"], "owner": shot["owner"], "kind": shot.get("kind") or "standard",
        "position": [shot["x"], shot["y"]], "velocity": [shot["vx"], shot["vy"]],
        "life_s": shot["life"], "bounces": shot["bounces"], "radius": shot["r"],
    }
    if shot.get("target", -1) >= 0:
        pose["locked_target"] = shot["target"]
    if boosted_ids is not None:
        pose["boosted"] = shot["id"] in boosted_ids
        for source, target in (("age", "age_s"), ("rangeLeft", "range_left"), ("seekDelay", "seek_delay_s")):
            if source in shot:
                pose[target] = shot[source]
    return pose


def pickup_pose(pickup, maze):
    pose = {"id": pickup["id"], "type": pickup["type"], "position": [pickup["x"], pickup["y"]],
            "life_s": pickup["life"]}
    if maze is not None:
        pose["cell"] = maze.cell(pickup["x"], pickup["y"])
    return pose


def straight_contact(tank, shot):
    dx, dy = shot["x"] - tank["x"], shot["y"] - tank["y"]
    vx, vy = shot["vx"] - tank["vx"], shot["vy"] - tank["vy"]
    c = dx * dx + dy * dy - (tank["r"] + shot["r"]) ** 2
    if c <= 0:
        return 0.0
    b = dx * vx + dy * vy
    if b >= 0:
        return None
    a = vx * vx + vy * vy
    d = b * b - a * c
    if d < 0:
        return None
    eta = (-b - math.sqrt(d)) / a
    return eta if 0 <= eta <= min(.85, shot["life"]) else None


def nearby_projectiles(state, tank, maze, position, *, full=False):
    candidates = []
    friendly_fire = (state.get("rules") or {}).get("friendlyFire", False)
    teams = {other["id"]: other["team"] for other in state.get("tanks") or ()}
    boosted_ids = set(state.get("boostedBulletIds") or ()) if full else None
    total = 0
    for shot in shot_stream(state):
        total += 1
        owner = shot["owner"]
        distance = math.dist(position, (shot["x"], shot["y"]))
        can_hit = owner == tank["id"] or not tank["team"] or friendly_fire or teams.get(owner) != tank["team"]
        eta = straight_contact(tank, shot) if can_hit else None
        if eta is not None and maze is not None:
            x, y, vx, vy = shot["x"], shot["y"], shot["vx"], shot["vy"]
            if not maze.clear((x, y), (x + vx * eta, y + vy * eta), shot["r"]):
                eta = None
        if full or eta is not None or distance <= 336:
            candidates.append((eta if eta is not None else math.inf, distance, shot["id"], shot))
    candidates.sort(key=lambda p: p[:3])
    observed = []
    selected = candidates if full else candidates[:PROJECTILE_LIMIT]
    for eta, distance, _, shot in selected:
        item = projectile_pose(shot, boosted_ids)
        item["distance"] = round(distance, 1)
        if math.isfinite(eta):
            item["straight_contact_s"] = round(eta, 3)
        observed.append(item)
    return {"projectiles": observed, "projectile_count": total,
            "more_projectiles": len(candidates) - len(observed)}


def battlefield_entities(state, tank, maze, *, full=False):
    tanks = state.get("tanks") or ()
    pickups = [pickup_pose(pickup, maze) for pickup in state.get("pickups") or ()]
    if tank is None:
        boosted_ids = set(state.get("boostedBulletIds") or ())
        projectiles = [projectile_pose(shot, boosted_ids) for shot in shot_stream(state)]
        return {
            "tanks": [tank_pose(other, maze, full=True) for other in tanks],
            "pickups": pickups, "pickup_count": len(pickups), "more_pickups": 0,
            "projectiles": projectiles, "projectile_count": len(projectiles), "more_projectiles": 0,
        }
    x, y = tank["x"], tank["y"]
    allies, opponents = [], []
    for other in tanks:
        if other["id"] == tank["id"]:
            continue
        dx, dy = other["x"] - x, other["y"] - y
        pose = tank_pose(other, maze, full=full)
        pose.update(distance=round(math.hypot(dx, dy), 1), bearing_deg=bearing(dx, dy),
                    line_of_sight=bool(maze and other["alive"] and maze.clear((x, y), (other["x"], other["y"]))))
        team = allies if tank["team"] and other["team"] == tank["team"] else opponents
        team.append(pose)
    for pickup in pickups:
        px, py = pickup["position"]
        pickup.update(distance=round(math.hypot(px - x, py - y), 1), bearing_deg=bearing(px - x, py - y))
    for group in (opponents, allies, pickups):
        group.sort(key=lambda item: (item["distance"], item["id"]))
    observed_pickups = pickups if full else pickups[:PICKUP_LIMIT]
    return {
        "opponents": opponents, "allies": allies, "pickups": observed_pickups, "pickup_count": len(pickups),
        "more_pickups": len(pickups) - len(observed_pickups),
        **nearby_projectiles(state, tank, maze, (x, y), full=full),
    }
