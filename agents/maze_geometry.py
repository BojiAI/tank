"""Geometry for Leqra's published fixed-maze walls."""


def wall_entry(start, end, wall, padding=0):
    """Return the first intersection as a fraction along the segment."""
    entry, exit = 0.0, 1.0
    for coordinate, size, a, b in zip(("x", "y"), ("w", "h"), start, end):
        low = wall[coordinate] - padding
        high = wall[coordinate] + wall[size] + padding
        if max(a, b) < low or min(a, b) > high:
            return None
        delta = b - a
        if not delta:
            continue
        near, far = (low - a) / delta, (high - a) / delta
        if delta < 0:
            near, far = far, near
        entry, exit = max(entry, near), min(exit, far)
        if entry > exit:
            return None
    return entry


def clear_path(start, end, walls, padding=0):
    return all(wall_entry(start, end, wall, padding) is None for wall in walls)
