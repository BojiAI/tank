"""Model-facing controls mapped to the same inputs as a browser pilot."""

from dataclasses import dataclass
import math

from pydantic import BaseModel, ConfigDict, Field


class ControlModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Stick(ControlModel):
    x: float = Field(ge=-1, le=1)
    y: float = Field(ge=-1, le=1)


class Heading(ControlModel):
    heading_deg: float = Field(ge=-180, le=180, description="0 east, 90 south, -90 north")

    def vector(self):
        angle = math.radians(self.heading_deg)
        return math.cos(angle), math.sin(angle)


class DriveHeading(Heading):
    throttle: float = Field(default=1, ge=0, le=1)


class DriveKeys(ControlModel):
    forward: bool = False
    reverse: bool = False
    left: bool = False
    right: bool = False


class AimPoint(ControlModel):
    point: tuple[float, float] = Field(description="Fixed world position [x, y]")


class Controls(ControlModel):
    drive: DriveHeading | DriveKeys | Stick | None = None
    aim: Heading | Stick | AimPoint | None = None
    fire: bool | None = None
    stop: bool = Field(default=False, description="Release all controls")

    def patch(self, changes):
        fields = changes.model_fields_set - {"stop"}
        if changes.stop:
            if fields:
                raise ValueError("Use stop alone to release all controls")
            return Controls()
        if not fields:
            raise ValueError("Set drive, aim, fire, or stop")
        return self.model_copy(update={name: getattr(changes, name) for name in fields})

    def inputs(self, tank):
        result = {"fire": bool(self.fire)}
        if isinstance(self.drive, DriveHeading):
            x, y = self.drive.vector()
            result.update(stickX=x * self.drive.throttle, stickY=y * self.drive.throttle)
        elif isinstance(self.drive, Stick):
            result.update(stickX=self.drive.x, stickY=self.drive.y)
        elif isinstance(self.drive, DriveKeys):
            result.update(self.drive.model_dump())
        if isinstance(self.aim, AimPoint):
            dx, dy = self.aim.point[0] - tank["x"], self.aim.point[1] - tank["y"]
            distance = math.hypot(dx, dy)
            if distance:
                result.update(aimX=dx / distance, aimY=dy / distance)
        elif isinstance(self.aim, Heading):
            result["aimX"], result["aimY"] = self.aim.vector()
        elif isinstance(self.aim, Stick):
            result.update(aimX=self.aim.x, aimY=self.aim.y)
        return result


@dataclass
class ActiveControl:
    id: int
    life: tuple[int, int, int, int]
    controls: Controls
    observed_tick: int
    accepted_tick: int
    applied_tick: int | None = None

    def packet(self, tank):
        generation, round_number, spawn, member = self.life
        return {
            **self.controls.inputs(tank), "member": member,
            "control": {"id": self.id, "generation": generation, "round": round_number, "spawnSerial": spawn},
        }

    def receipt(self):
        return {"id": self.id, "observed_tick": self.observed_tick, "accepted_at_tick": self.accepted_tick,
                "applied_tick": self.applied_tick}
