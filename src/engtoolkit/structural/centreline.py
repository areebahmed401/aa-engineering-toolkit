"""Thin-walled centreline (mid-line) model of a cross-section, for the shear-flow analysis."""
from __future__ import annotations

import math

from .sections import CrossSection, HollowCircle, RectangularTube, ThinWalledSection

N_CIRCLE_WALLS = 36  # polygon walls on the mean radius of a hollow circle


def centreline(sec: CrossSection, G: float) -> tuple[list[tuple[float, float]],
                                                     list[tuple[int, int, float, float]]] | None:
    """
    Nodes [(x2, x3)] (m, x2 right, x3 DOWN) and walls [(i, j, h, G)] along the wall mid-lines of ``sec``,
    or None for a solid section without a thin-walled model (rectangle, circle, ellipse).

    - rectangular / square tube: closed box on the mid-line, (b − t) × (h − t), wall thickness t;
    - hollow circle: closed 36-gon on the mean radius (r + ri)/2, wall thickness r − ri;
    - I, C, T, Z, L and catalog profiles: the section's own ``midline()`` (flange mid-lines at the flange
      centres, web from flange mid-line to flange mid-line, or to the web tip for a T);
    - custom cross section: its drawn nodes and walls (each wall's material gives its G).
    ``G`` is the shear modulus of every wall except those of a custom section with their own material.
    """
    if isinstance(sec, ThinWalledSection):
        Gs = [m.G if m is not None else G for m in sec.wall_materials]
        return list(sec.nodes), [(i, j, h, g) for (i, j, h), g in zip(sec.walls, Gs)]
    if isinstance(sec, RectangularTube):
        t = sec.wall_thickness
        b, h = sec.outer_width - t, sec.outer_height - t
        nodes = [(0.0, 0.0), (b, 0.0), (b, h), (0.0, h)]
        return nodes, [(k, (k + 1) % 4, t, G) for k in range(4)]
    if isinstance(sec, HollowCircle):
        rm = (sec.outer_radius + sec.inner_radius) / 2
        t = sec.outer_radius - sec.inner_radius
        n = N_CIRCLE_WALLS
        nodes = [(rm * math.cos(2 * math.pi * k / n), rm * math.sin(2 * math.pi * k / n)) for k in range(n)]
        return nodes, [(k, (k + 1) % n, t, G) for k in range(n)]
    model = sec.midline()
    if model is None:
        return None
    nodes, walls = model
    return [(float(a), float(b)) for a, b in nodes], [(i, j, h, G) for i, j, h in walls]
