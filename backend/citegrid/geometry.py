"""Coordinates are normalized against the original visible, EXIF-corrected page.

Raster boundaries are half-open. Neighbouring columns share one rounded edge.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable

Box = tuple[float, float, float, float]
FULL: Box = (0.0, 0.0, 1.0, 1.0)
TILE = 2048
OVERLAP = 128


def area(b: Box) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def center(b: Box) -> tuple[float, float]:
    return ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)


def intersect(a: Box, b: Box) -> Box:
    return max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])


def inside(box: Box, x: float, y: float) -> bool:
    return box[0] <= x < box[2] and box[1] <= y < box[3]


def bounds(boxes: Iterable[Box]) -> Box:
    l, t, r, b = zip(*boxes)
    return min(l), min(t), max(r), max(b)


def envelope(points) -> Box:
    x, y = zip(*points)
    return min(x), min(y), max(x), max(y)


def overlap(a: Box, b: Box) -> float:
    return area(intersect(a, b)) / max(1e-12, min(area(a), area(b)))


def union_area(boxes: list[Box]) -> float:
    """Sweep the x edges once per page for the image coverage estimate."""
    xs = sorted({x for b in boxes for x in (b[0], b[2])})
    total = 0.0
    for left, right in zip(xs, xs[1:]):
        cursor = 0.0
        for y, bottom in sorted((b[1], b[3]) for b in boxes if b[0] <= left < b[2]):
            total += (right - left) * max(0.0, bottom - max(cursor, y))
            cursor = max(cursor, bottom)
    return total


def pixels(box: Box, width: int, height: int) -> tuple[int, int, int, int]:
    return round(box[0] * width), round(box[1] * height), round(box[2] * width), round(box[3] * height)


def tiles(box: Box, width: int, height: int, *, overlap_px=OVERLAP, size=TILE):
    l, t, r, b = pixels(box, width, height)
    if l >= r or t >= b or size <= overlap_px:
        raise ValueError("Empty tile")
    step = size - overlap_px
    for y in range(t, b, step):
        for x in range(l, r, step):
            yield x / width, y / height, min(x + size, r) / width, min(y + size, b) / height
            if x + size >= r:
                break
        if y + size >= b:
            break


def remote_tiles(box: Box, width: int, height: int):
    """Round the outside edges inward *before* tiling. Never copy a partially selected pixel."""
    x0, y0, x1, y1 = box
    l, t = math.ceil(x0 * width - 1e-8), math.ceil(y0 * height - 1e-8)
    r, b = math.floor(x1 * width + 1e-8), math.floor(y1 * height + 1e-8)
    if r <= l or b <= t:
        raise ValueError("Empty crop")
    return list(tiles((l / width, t / height, r / width, b / height), width, height))


@dataclass(frozen=True, slots=True)
class PixelMap:
    region: Box
    width: int
    height: int
    rotation: int = 0
    pad: int = 0

    def __post_init__(self):
        if (
            self.rotation not in (0, 90, 180, 270)
            or self.width <= 0
            or self.height <= 0
            or area(self.region) <= 0
            or self.pad < 0
        ):
            raise ValueError("Invalid raster transform")

    def project(self, x: float, y: float):
        l, t, r, b = self.region
        u, v = (x - l) * self.width / (r - l), (y - t) * self.height / (b - t)
        u, v = ((u, v), (self.height - v, u), (self.width - u, self.height - v), (v, self.width - u))[
            self.rotation // 90
        ]
        return u + self.pad, v + self.pad

    def unproject(self, x: float, y: float):
        u, v = x - self.pad, y - self.pad
        u, v = ((u, v), (v, self.height - u), (self.width - u, self.height - v), (self.width - v, u))[
            self.rotation // 90
        ]
        l, t, r, b = self.region
        return l + u * (r - l) / self.width, t + v * (b - t) / self.height

    def locate(self, points):
        if len(points) != 4 or not all(math.isfinite(n) for p in points for n in p):
            raise ValueError("Invalid quadrilateral")
        l, t, r, b = self.region
        quad = [(min(r, max(l, x)), min(b, max(t, y))) for x, y in (self.unproject(*p) for p in points)]
        box = envelope(quad)
        if area(box) <= 0:
            raise ValueError("No content in image")
        return dict(quad=quad, bbox=box)
