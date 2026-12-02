"""
Cross-sections and structural members.

Units: SI throughout (m, m², m⁴, kg/m³).

Axis convention for every cross-section:
- y-axis : horizontal, bending about y is the "strong axis" bending (Iyy)
- z-axis : vertical
- Positions (CoG_*, CoS_*) are measured from the bottom-left corner of the
  section's bounding box: *_y is the vertical position, *_z the horizontal one.
- ``outline()`` returns the shape as polygons in the same (horizontal, vertical) coordinates.
"""

from __future__ import annotations

import math
from abc import ABC, abstractmethod
from dataclasses import dataclass

from engtoolkit.core.results import Result, rfield
from engtoolkit.materials import Material, get_material

Point = tuple[float, float]


def _rect(z0: float, y0: float, w: float, h: float) -> list[Point]:
    return [(z0, y0), (z0 + w, y0), (z0 + w, y0 + h), (z0, y0 + h)]


def _circle(zc: float, yc: float, r: float, n: int = 72) -> list[Point]:
    return [(zc + r * math.cos(2 * math.pi * i / n), yc + r * math.sin(2 * math.pi * i / n)) for i in range(n)]


def rect_torsion_eta(ratio: float, n_terms: int = 50) -> tuple[float, float]:
    """
    Saint-Venant factors of a solid rectangle B x H (B short side, ``ratio`` = H/B ≥ 1), formulary §3.1:
    J_T = η1 B³ H / 3, W_T = η2 B² H / 3 (τ_max at the middle of the long side).

    Exact series (Timoshenko & Goodier, Theory of Elasticity §109), sums over odd n:
        η1 = 1 − (192/π⁵)(B/H) Σ tanh(nπH/2B)/n⁵
        η2 = η1 / [1 − (8/π²) Σ 1/(n² cosh(nπH/2B))]
    """
    if ratio < 1:
        ratio = 1 / ratio
    s1 = s2 = 0.0
    for k in range(n_terms):
        n = 2 * k + 1
        z = n * math.pi * ratio / 2
        s1 += math.tanh(z) / n**5
        s2 += 2 * math.exp(-z) / (1 + math.exp(-2 * z)) / n**2  # 1/cosh without overflow
    eta1 = 1 - 192 / math.pi**5 / ratio * s1
    return eta1, eta1 / (1 - 8 / math.pi**2 * s2)


@dataclass
class SectionProperties(Result):
    shape: str = rfield("", "Shape")
    area: float = rfield("m^2", "Area A")
    Iyy: float = rfield("m^4", "Second moment Iyy (strong axis)")
    Izz: float = rfield("m^4", "Second moment Izz (weak axis)")
    Iyz: float = rfield("m^4", "Product of inertia Iyz")
    Ip: float = rfield("m^4", "Polar moment Ip")
    W_el_y: float = rfield("m^3", "Elastic section modulus Wy")
    r_y: float = rfield("m", "Radius of gyration ry")
    J_torsion: float = rfield("m^4", "Torsion constant J")
    W_torsion: float = rfield("m^3", "Torsional section modulus Wt")
    C_warping: float = rfield("m^6", "Warping constant Cw")
    height: float = rfield("m", "Height")
    width: float = rfield("m", "Width")
    CoG_y: float = rfield("m", "Centroid height from bottom")
    CoG_z: float = rfield("m", "Centroid from left edge")
    CoS_y: float = rfield("m", "Shear centre height from bottom")
    CoS_z: float = rfield("m", "Shear centre from left edge")
    mass_per_m: float = rfield("kg/m", "Mass per metre")
    designation: str = rfield("", "Section", default="")


# =========================================================
# 1. CROSS-SECTION BASE CLASS
# =========================================================

class CrossSection(ABC):
    designation: str = ""  # catalog name (e.g. "IPE 200") when built from a profile

    @property
    def name(self) -> str:
        """Catalog designation if any, otherwise the class name."""
        return self.designation or type(self).__name__

    @property
    @abstractmethod
    def area(self) -> float: ...

    @property
    @abstractmethod
    def Iyy(self) -> float: ...

    @property
    @abstractmethod
    def Izz(self) -> float: ...

    @property
    @abstractmethod
    def height(self) -> float: ...

    @property
    @abstractmethod
    def width(self) -> float: ...

    @abstractmethod
    def outline(self) -> dict[str, list]:
        """{'outer': [points], 'holes': [[points], ...]} in (horizontal, vertical) metres."""

    # Aliases kept so existing notebooks (shape.Iy / shape.Iz) keep working
    @property
    def Iy(self) -> float:
        return self.Iyy

    @property
    def Iz(self) -> float:
        return self.Izz

    @property
    def Iyz(self) -> float:  # Product of inertia, zero for sections with a symmetry axis
        return 0.0

    @property
    def Ip(self) -> float:  # Polar moment of area about the centroid
        return self.Iyy + self.Izz

    @property
    def Rg(self) -> float:  # Radius of gyration about the y-axis
        return (self.Iyy / self.area) ** 0.5

    @property
    def CoG_y(self) -> float:
        return self.height / 2

    @property
    def CoG_z(self) -> float:
        return self.width / 2

    # Shear centre defaults to the centroid (doubly symmetric sections)
    @property
    def CoS_y(self) -> float:
        return self.CoG_y

    @property
    def CoS_z(self) -> float:
        return self.CoG_z

    @property
    def c_top(self) -> float:
        """Distance from the centroid to the top fibre [m]."""
        return self.height - self.CoG_y

    @property
    def c_bottom(self) -> float:
        return self.CoG_y

    @property
    def W_el_y(self) -> float:
        """Elastic section modulus about y (governing, i.e. smallest) [m³]."""
        return self.Iyy / max(self.c_top, self.c_bottom)

    @property
    def C_torsion(self) -> float:  # warping constant; ~0 for closed and solid sections
        return 0.0

    def midline(self) -> tuple[list, list] | None:
        """Thin-walled mid-line model (nodes [(x2, x3)], walls [(i, j, h)], x3 down) of open shapes, else None."""
        return None

    @property
    def omega_max(self) -> float:
        """Max |ω| of the principal sectorial coordinate [m²] (open shapes, from the mid-line model), else NaN."""
        model = self.midline()
        if model is None:
            return math.nan
        from .thin_walled import sectorial
        return sectorial(*model).omega_max

    # Old spelling aliases for torsion properties
    @property
    def J_Torsion(self) -> float:
        return self.J_torsion

    @property
    def W_Torsion(self) -> float:
        return self.W_torsion

    def properties(self, rho: float = 7850.0) -> SectionProperties:
        return SectionProperties(
            shape=type(self).__name__, area=self.area, Iyy=self.Iyy, Izz=self.Izz, Iyz=self.Iyz, Ip=self.Ip,
            W_el_y=self.W_el_y, r_y=self.Rg, J_torsion=self.J_torsion, W_torsion=self.W_torsion,
            C_warping=self.C_torsion, height=self.height, width=self.width, CoG_y=self.CoG_y, CoG_z=self.CoG_z,
            CoS_y=self.CoS_y, CoS_z=self.CoS_z, mass_per_m=self.area * rho, designation=self.name,
        )


# =========================================================
# 2. CROSS-SECTION IMPLEMENTATIONS
# =========================================================

#---------- SOLID AND CLOSED PROFILES -------------------

class Rectangle(CrossSection):
    def __init__(self, width: float, height: float):
        self._w = width
        self._h = height

    width = property(lambda self: self._w)
    height = property(lambda self: self._h)

    @property
    def area(self):
        return self.width * self.height

    @property
    def Iyy(self):
        return self.width * self.height**3 / 12

    @property
    def Izz(self):
        return self.height * self.width**3 / 12

    @property
    def J_torsion(self):
        # Formulary §3.1: J_T = η1 B³ H / 3, B short side, H long side (exact Saint-Venant series)
        H, B = max(self.width, self.height), min(self.width, self.height)
        return rect_torsion_eta(H / B)[0] * B**3 * H / 3

    @property
    def W_torsion(self):
        # Formulary §3.1: W_T = η2 B² H / 3, tau_max = T / W_T
        H, B = max(self.width, self.height), min(self.width, self.height)
        return rect_torsion_eta(H / B)[1] * B**2 * H / 3

    def outline(self):
        return {"outer": _rect(0, 0, self.width, self.height), "holes": []}


class Circle(CrossSection):
    def __init__(self, radius: float):
        self.radius = radius

    height = property(lambda self: 2 * self.radius)
    width = property(lambda self: 2 * self.radius)

    @property
    def area(self):
        return math.pi * self.radius**2

    @property
    def Iyy(self):
        return math.pi * self.radius**4 / 4

    @property
    def Izz(self):
        return math.pi * self.radius**4 / 4

    @property
    def J_torsion(self):
        return math.pi * self.radius**4 / 2  # Torsional constant for circular section

    @property
    def W_torsion(self):
        return self.J_torsion / self.radius  # Torsional section modulus for circular section

    def outline(self):
        return {"outer": _circle(self.radius, self.radius, self.radius), "holes": []}


class Ellipse(CrossSection):
    """Solid ellipse, semi-axis ``a`` horizontal and ``b`` vertical."""

    def __init__(self, a: float, b: float):
        self.a = a
        self.b = b

    height = property(lambda self: 2 * self.b)
    width = property(lambda self: 2 * self.a)

    @property
    def area(self):
        return math.pi * self.a * self.b

    @property
    def Iyy(self):
        return math.pi * self.a * self.b**3 / 4

    @property
    def Izz(self):
        return math.pi * self.a**3 * self.b / 4

    @property
    def J_torsion(self):
        return math.pi * self.a**3 * self.b**3 / (self.a**2 + self.b**2)  # formulary §3.1

    @property
    def W_torsion(self):
        # formulary §3.1: W_T = π a b² / 2 with b the smaller semi-axis (τ_max at the ends of the minor axis)
        a, b = max(self.a, self.b), min(self.a, self.b)
        return math.pi * a * b**2 / 2

    def outline(self):
        n = 72
        return {"outer": [(self.a * (1 + math.cos(2 * math.pi * i / n)), self.b * (1 + math.sin(2 * math.pi * i / n)))
                          for i in range(n)], "holes": []}


class HollowCircle(CrossSection):
    def __init__(self, outer_radius: float, inner_radius: float):
        if inner_radius >= outer_radius:
            raise ValueError("Inner radius must be smaller than outer radius")
        self.outer_radius = outer_radius
        self.inner_radius = inner_radius

    height = property(lambda self: 2 * self.outer_radius)
    width = property(lambda self: 2 * self.outer_radius)

    @property
    def area(self):
        return math.pi * (self.outer_radius**2 - self.inner_radius**2)

    @property
    def A_enclosed(self):  # Area enclosed by the wall mid-line (Bredt)
        return math.pi * ((self.inner_radius + self.outer_radius) / 2)**2

    @property
    def Iyy(self):
        return math.pi / 4 * (self.outer_radius**4 - self.inner_radius**4)

    @property
    def Izz(self):
        return self.Iyy

    @property
    def J_torsion(self):
        return math.pi / 2 * (self.outer_radius**4 - self.inner_radius**4)  # Torsional constant for hollow circular section

    @property
    def W_torsion(self):
        return self.J_torsion / self.outer_radius  # Torsional section modulus for hollow circular section

    def outline(self):
        r = self.outer_radius
        return {"outer": _circle(r, r, r), "holes": [_circle(r, r, self.inner_radius)]}


class RectangularTube(CrossSection):
    def __init__(self, outer_width, outer_height, wall_thickness):
        if 2 * wall_thickness >= min(outer_width, outer_height):
            raise ValueError("Wall thickness too large for the outer dimensions")
        self.outer_width = outer_width
        self.outer_height = outer_height
        self.wall_thickness = wall_thickness

    width = property(lambda self: self.outer_width)
    height = property(lambda self: self.outer_height)

    @property
    def A_enclosed(self):  # Area enclosed by the wall mid-line (Bredt)
        t = self.wall_thickness
        return (self.outer_width - t) * (self.outer_height - t)

    @property
    def area(self):
        iw = self.outer_width - 2 * self.wall_thickness
        ih = self.outer_height - 2 * self.wall_thickness
        return self.outer_width * self.outer_height - iw * ih

    @property
    def Iyy(self):
        iw = self.outer_width - 2 * self.wall_thickness
        ih = self.outer_height - 2 * self.wall_thickness
        return (self.outer_width * self.outer_height**3 - iw * ih**3) / 12

    @property
    def Izz(self):
        iw = self.outer_width - 2 * self.wall_thickness
        ih = self.outer_height - 2 * self.wall_thickness
        return (self.outer_height * self.outer_width**3 - ih * iw**3) / 12

    def warping_free(self):
        # Constant wall thickness and material: warping-free only when square
        return self.outer_width == self.outer_height

    def thick_wall_torsion(self) -> dict:
        """
        Thick-walled hollow rectangle (formulary §3.1): common ϑ', J_T = J_TB + Σ J_Ti with J_TB Bredt on the
        mid-line box and J_Ti each wall as a solid rectangle (h_i x l_i, l_i mid-line length, η1).
        Torque split T_B = T J_TB/J_T, T_i = T J_Ti/J_T; τ_i,max = 3 T_i/(η2 h_i² l_i),
        τ_Bi = T_B/(2 H B h_i) (H, B mid-line); τ_max = max_i(τ_Bi + τ_i,max), so W_T = T/τ_max.
        """
        t = self.wall_thickness
        Bm, Hm = self.outer_width - t, self.outer_height - t
        J_TB = 4 * (Bm * Hm)**2 * t / (2 * (Bm + Hm))
        walls = []
        for length in (Bm, Hm, Bm, Hm):
            lo, hi = min(length, t), max(length, t)
            eta1, eta2 = rect_torsion_eta(hi / lo)
            walls.append({"l": length, "h": t, "eta1": eta1, "eta2": eta2,
                          "J": eta1 * lo**3 * hi / 3, "W": eta2 * lo**2 * hi / 3})
        J = J_TB + sum(w["J"] for w in walls)
        tau = max(J_TB / J / (2 * Hm * Bm * w["h"]) + w["J"] / J / w["W"] for w in walls)  # per unit torque
        return {"J_TB": J_TB, "J_walls": [w["J"] for w in walls], "J": J, "share_B": J_TB / J, "W": 1 / tau,
                "walls": walls}

    @property
    def J_torsion(self):
        # Thick-walled hollow rectangle: Bredt on the mid-line box + the walls as solid rectangles
        return self.thick_wall_torsion()["J"]

    @property
    def W_torsion(self):
        # tau_max = T / W_T: Bredt shear plus each wall's own Saint-Venant shear (→ 2 A_m t for thin walls)
        return self.thick_wall_torsion()["W"]

    def outline(self):
        t = self.wall_thickness
        return {"outer": _rect(0, 0, self.outer_width, self.outer_height),
                "holes": [_rect(t, t, self.outer_width - 2 * t, self.outer_height - 2 * t)]}


def SquareTube(outer_width: float, wall_thickness: float) -> RectangularTube:
    return RectangularTube(outer_width, outer_width, wall_thickness)


# ----------- OPEN PROFILES ---------------------------
# fw = flange width, ft = flange thickness, wh = clear web height between
# flanges, wt = web thickness.

class _FlangedSection(CrossSection):
    def __init__(self, flange_width, flange_thickness, web_height, web_thickness):
        self.fw = flange_width
        self.ft = flange_thickness
        self.wh = web_height
        self.wt = web_thickness

    @property
    def A_flange(self):
        return self.fw * self.ft

    @property
    def A_web(self):
        return self.wh * self.wt


class IBeam(_FlangedSection):
    height = property(lambda self: self.wh + 2 * self.ft)
    width = property(lambda self: self.fw)

    @classmethod
    def from_profile(cls, designation: str) -> "IBeam":
        """Build from a catalog profile, e.g. IBeam.from_profile('IPE 200') (root radii ignored)."""
        from engtoolkit.catalogs import get_profile
        p = get_profile(designation)
        section = cls(p.b, p.tf, p.web_height, p.tw)
        section.designation = p.designation
        return section

    @property
    def area(self):
        return 2 * self.A_flange + self.A_web

    @property
    def Iyy(self):
        return (2 * self.fw * self.ft**3 + self.wt * self.wh**3) / 12 + 2 * self.A_flange * (self.wh/2 + self.ft/2)**2

    @property
    def Izz(self):
        return (2 * self.ft * self.fw**3 + self.wh * self.wt**3) / 12

    @property
    def J_torsion(self):
        # Thin-walled open section sum(b t^3 / 3) with 1.3 correction for fillets
        return (2 * self.ft**3 * self.fw + self.wh * self.wt**3) * 1.3 / 3

    @property
    def W_torsion(self):
        return self.J_torsion / max(self.ft, self.wt)  # Torsional section modulus for I-beam

    @property
    def Iy_flange(self):  # One flange about the web axis
        return (self.ft * self.fw**3) / 12

    @property
    def C_torsion(self):  # Warping constant: I_flange * h^2 / 2, h = distance between flange centroids
        h = self.wh + self.ft
        return self.Iy_flange * h**2 / 2

    def midline(self):
        b, h = self.fw / 2, self.wh + self.ft
        nodes = [(-b, 0.0), (0.0, 0.0), (b, 0.0), (-b, h), (0.0, h), (b, h)]
        return nodes, [(0, 1, self.ft), (1, 2, self.ft), (1, 4, self.wt), (3, 4, self.ft), (4, 5, self.ft)]

    def outline(self):
        fw, ft, wh, wt = self.fw, self.ft, self.wh, self.wt
        zw = (fw - wt) / 2
        H = self.height
        return {"outer": [(0, 0), (fw, 0), (fw, ft), (zw + wt, ft), (zw + wt, ft + wh), (fw, ft + wh),
                          (fw, H), (0, H), (0, ft + wh), (zw, ft + wh), (zw, ft), (0, ft)], "holes": []}


class HBeam(IBeam):
    pass


class TBeam(_FlangedSection):
    """Flange on top, web below."""

    height = property(lambda self: self.wh + self.ft)
    width = property(lambda self: self.fw)

    @property
    def area(self):
        return self.A_flange + self.A_web

    @property
    def CoG_y(self):
        y_flange = self.wh + self.ft / 2
        y_web = self.wh / 2
        return (self.A_flange * y_flange + self.A_web * y_web) / self.area

    @property
    def Iyy(self):
        y = self.CoG_y
        return (self.fw * self.ft**3 / 12 + self.A_flange * (self.wh + self.ft/2 - y)**2
                + self.wt * self.wh**3 / 12 + self.A_web * (self.wh/2 - y)**2)

    @property
    def Izz(self):
        return (self.ft * self.fw**3 + self.wh * self.wt**3) / 12

    @property
    def CoS_y(self):  # Shear centre at the flange/web intersection
        return self.wh + self.ft / 2

    @property
    def J_torsion(self):
        return (self.fw * self.ft**3 + self.wh * self.wt**3) * 1.12 / 3

    def midline(self):  # flange on top (x3 = 0, x3 down)
        b = self.fw / 2
        nodes = [(-b, 0.0), (0.0, 0.0), (b, 0.0), (0.0, self.wh + self.ft / 2)]
        return nodes, [(0, 1, self.ft), (1, 2, self.ft), (1, 3, self.wt)]

    @property
    def W_torsion(self):
        return self.J_torsion / max(self.ft, self.wt)  # Torsional section modulus for T-beam

    def outline(self):
        zw = (self.fw - self.wt) / 2
        return {"outer": [(zw, 0), (zw + self.wt, 0), (zw + self.wt, self.wh), (self.fw, self.wh),
                          (self.fw, self.height), (0, self.height), (0, self.wh), (zw, self.wh)], "holes": []}


class CBeam(_FlangedSection):
    """Channel: web on the left, both flanges pointing right."""

    height = property(lambda self: self.wh + 2 * self.ft)
    width = property(lambda self: self.fw)

    @property
    def area(self):
        return 2 * self.A_flange + self.A_web

    @property
    def CoG_z(self):
        return (2 * self.A_flange * self.fw / 2 + self.A_web * self.wt / 2) / self.area

    @property
    def Iyy(self):
        return (2 * self.fw * self.ft**3 + self.wt * self.wh**3) / 12 + 2 * self.A_flange * (self.wh/2 + self.ft/2)**2

    @property
    def Izz(self):  # About the vertical axis through the centroid
        z = self.CoG_z
        return (2 * (self.ft * self.fw**3 / 12 + self.A_flange * (self.fw/2 - z)**2)
                + self.wh * self.wt**3 / 12 + self.A_web * (z - self.wt/2)**2)

    @property
    def shear_centre_offset(self):
        # Distance of the shear centre from the web mid-line, on the side away
        # from the flanges (thin-walled): e = 3 b^2 tf / (6 b tf + h tw)
        b = self.fw - self.wt / 2
        h = self.wh + self.ft
        return 3 * b**2 * self.ft / (6 * b * self.ft + h * self.wt)

    @property
    def CoS_z(self):
        return self.wt / 2 - self.shear_centre_offset

    @property
    def J_torsion(self):
        # Approximate torsional constant for C-beam
        return (2 * self.ft**3 * self.fw + self.wh * self.wt**3) * 1.12 / 3

    @property
    def W_torsion(self):
        return self.J_torsion / max(self.ft, self.wt)  # Torsional section modulus for C-beam

    @property
    def C_torsion(self):  # Warping constant, b and h measured to wall mid-lines
        b = self.fw - self.wt / 2
        h = self.wh + self.ft
        Af, Aw = b * self.ft, h * self.wt
        return h**2 * b**2 * Af * (1/6 - Af / (8 * Af + 4/3 * Aw))

    def midline(self):  # web on the left, flanges to the right
        b, h = self.fw - self.wt / 2, self.wh + self.ft
        return [(b, 0.0), (0.0, 0.0), (0.0, h), (b, h)], [(0, 1, self.ft), (1, 2, self.wt), (2, 3, self.ft)]

    def outline(self):
        H = self.height
        return {"outer": [(0, 0), (self.fw, 0), (self.fw, self.ft), (self.wt, self.ft), (self.wt, H - self.ft),
                          (self.fw, H - self.ft), (self.fw, H), (0, H)], "holes": []}


class ZBeam(_FlangedSection):
    """Z-section: top flange to the right, bottom flange to the left (point symmetric)."""

    height = property(lambda self: self.wh + 2 * self.ft)
    width = property(lambda self: 2 * self.fw - self.wt)

    @property
    def area(self):
        return 2 * self.A_flange + self.A_web

    @property
    def _flange_offsets(self):
        d = self.wh / 2 + self.ft / 2      # vertical, flange centroid to section centroid
        e = self.fw / 2 - self.wt / 2      # horizontal, flange centroid to section centroid
        return d, e

    @property
    def Iyy(self):
        d, _ = self._flange_offsets
        return (2 * self.fw * self.ft**3 + self.wt * self.wh**3) / 12 + 2 * self.A_flange * d**2

    @property
    def Izz(self):
        _, e = self._flange_offsets
        return (2 * self.ft * self.fw**3 + self.wh * self.wt**3) / 12 + 2 * self.A_flange * e**2

    @property
    def Iyz(self):
        # Top flange at (+e, +d), bottom at (-e, -d): non-zero product of inertia
        d, e = self._flange_offsets
        return -2 * self.A_flange * d * e

    @property
    def J_torsion(self):
        # Approximate torsional constant for Z-beam
        return (2 * self.ft**3 * self.fw + self.wh * self.wt**3) * 1.12 / 3

    @property
    def W_torsion(self):
        return self.J_torsion / max(self.ft, self.wt)  # Torsional section modulus for Z-beam

    @property
    def C_torsion(self):  # Warping constant, b and h measured to wall mid-lines
        b = self.fw - self.wt / 2
        h = self.wh + self.ft
        Af, Aw = b * self.ft, h * self.wt
        return h**2 * b**2 * Af * (1/6 - Af / (8 * Af + 4 * Aw))

    def midline(self):  # top flange to the right, bottom flange to the left (x3 down)
        b, h = self.fw - self.wt / 2, self.wh + self.ft
        return [(b, 0.0), (0.0, 0.0), (0.0, h), (-b, h)], [(0, 1, self.ft), (1, 2, self.wt), (2, 3, self.ft)]

    def outline(self):
        z0 = self.fw - self.wt  # web left edge
        H = self.height
        return {"outer": [(0, 0), (self.fw, 0), (self.fw, self.ft + self.wh), (self.width, self.ft + self.wh),
                          (self.width, H), (z0, H), (z0, self.ft), (0, self.ft)], "holes": []}


class LBeam(CrossSection):
    """Equal-leg angle, corner at the bottom-left."""

    def __init__(self, leg_length, leg_thickness):
        self.leg_length = leg_length
        self.leg_thickness = leg_thickness

    height = property(lambda self: self.leg_length)
    width = property(lambda self: self.leg_length)

    @property
    def area(self):
        return 2 * self.leg_length * self.leg_thickness - self.leg_thickness**2

    @property
    def CoG_y(self):
        L, t = self.leg_length, self.leg_thickness
        return (L**2 + L * t - t**2) / (2 * (2 * L - t))

    @property
    def CoG_z(self):
        return self.CoG_y

    @property
    def Iyy(self):  # About the centroidal axis parallel to a leg
        L, t, c = self.leg_length, self.leg_thickness, self.CoG_y
        return (t * (L - c)**3 + L * c**3 - (L - t) * (c - t)**3) / 3

    @property
    def Izz(self):
        return self.Iyy

    @property
    def Iyz(self):
        # Sum of A * dy * dz for the two leg rectangles about the centroid
        L, t, c = self.leg_length, self.leg_thickness, self.CoG_y
        A_v, A_h = L * t, (L - t) * t  # vertical leg, horizontal leg without the corner
        vertical = A_v * (t/2 - c) * (L/2 - c)
        horizontal = A_h * (t + (L - t)/2 - c) * (t/2 - c)
        return vertical + horizontal

    @property
    def CoS_y(self):  # Shear centre at the intersection of the leg mid-lines
        return self.leg_thickness / 2

    @property
    def CoS_z(self):
        return self.leg_thickness / 2

    @property
    def J_torsion(self):
        # Open thin-walled η3/3 Σ h³ l with η3 = 0.99 for angles (formulary §3.1)
        return 0.99 * (2 * self.leg_length - self.leg_thickness) * self.leg_thickness**3 / 3

    def midline(self):  # corner at the leg mid-line intersection, legs along +x2 and up (−x3)
        a = self.leg_length - self.leg_thickness / 2
        t = self.leg_thickness
        return [(a, 0.0), (0.0, 0.0), (0.0, -a)], [(0, 1, t), (1, 2, t)]

    @property
    def W_torsion(self):
        return self.J_torsion / self.leg_thickness  # Torsional section modulus for L-beam

    def outline(self):
        L, t = self.leg_length, self.leg_thickness
        return {"outer": [(0, 0), (L, 0), (L, t), (t, t), (t, L), (0, L)], "holes": []}


#---------- USER-DRAWN POLYGON ---------------------------

def _clean_ring(points) -> list[Point]:
    """Floats, without consecutive duplicates or a repeated closing point."""
    ring: list[Point] = []
    for p in points:
        q = (float(p[0]), float(p[1]))
        if not ring or q != ring[-1]:
            ring.append(q)
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    return ring


def _ring_integrals(ring: list[Point]) -> tuple[float, float, float, float, float, float]:
    """Signed ∫dA, ∫z dA, ∫y dA, ∫z² dA, ∫y² dA, ∫zy dA of a closed polygon (Green's theorem, CCW positive)."""
    A = Sz = Sy = Izz = Iyy = Izy = 0.0
    n = len(ring)
    for i in range(n):
        z0, y0 = ring[i]
        z1, y1 = ring[(i + 1) % n]
        c = z0 * y1 - z1 * y0
        A += c
        Sz += (z0 + z1) * c
        Sy += (y0 + y1) * c
        Izz += (z0 * z0 + z0 * z1 + z1 * z1) * c
        Iyy += (y0 * y0 + y0 * y1 + y1 * y1) * c
        Izy += (z0 * y1 + 2 * z0 * y0 + 2 * z1 * y1 + z1 * y0) * c
    return A / 2, Sz / 6, Sy / 6, Izz / 12, Iyy / 12, Izy / 24


def _orient(a: Point, b: Point, c: Point) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _segments_cross(p1: Point, p2: Point, q1: Point, q2: Point, tol: float) -> bool:
    """True if the segments touch or cross (collinear overlaps included)."""
    d1, d2 = _orient(q1, q2, p1), _orient(q1, q2, p2)
    d3, d4 = _orient(p1, p2, q1), _orient(p1, p2, q2)
    if ((d1 > tol and d2 < -tol) or (d1 < -tol and d2 > tol)) and \
            ((d3 > tol and d4 < -tol) or (d3 < -tol and d4 > tol)):
        return True

    def on_seg(a, b, p, d):
        return abs(d) <= tol and min(a[0], b[0]) - 1e-12 <= p[0] <= max(a[0], b[0]) + 1e-12 \
            and min(a[1], b[1]) - 1e-12 <= p[1] <= max(a[1], b[1]) + 1e-12

    return on_seg(q1, q2, p1, d1) or on_seg(q1, q2, p2, d2) or on_seg(p1, p2, q1, d3) or on_seg(p1, p2, q2, d4)


def _edges(ring: list[Point]) -> list[tuple[Point, Point]]:
    return [(ring[i], ring[(i + 1) % len(ring)]) for i in range(len(ring))]


def _self_intersects(ring: list[Point], tol: float) -> bool:
    edges, n = _edges(ring), len(ring)
    for i in range(n):
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:  # adjacent through the closing vertex
                continue
            if _segments_cross(*edges[i], *edges[j], tol):
                return True
    return False


def _rings_cross(a: list[Point], b: list[Point], tol: float) -> bool:
    return any(_segments_cross(*ea, *eb, tol) for ea in _edges(a) for eb in _edges(b))


def _point_in_ring(p: Point, ring: list[Point]) -> bool:
    """Ray casting (points on the boundary may go either way; edge crossings are checked separately)."""
    z, y = p
    inside = False
    n = len(ring)
    for i in range(n):
        z0, y0 = ring[i]
        z1, y1 = ring[(i + 1) % n]
        if (y0 > y) != (y1 > y) and z < z0 + (y - y0) * (z1 - z0) / (y1 - y0):
            inside = not inside
    return inside


class PolygonSection(CrossSection):
    """
    Solid polygon drawn by the user, with optional polygonal holes. Points are (z horizontal, y vertical up)
    in metres, any winding order. Area, centroid and second moments are exact (Green's theorem); torsion
    and shear-centre properties are not computed (NaN).
    """

    designation = "Drawn polygon"

    def __init__(self, outer: list[Point], holes: list[list[Point]] | None = None):
        outer = _clean_ring(outer)
        holes = [_clean_ring(h) for h in (holes or [])]
        if len(outer) < 3:
            raise ValueError("The outline needs at least 3 points")
        zs, ys = [p[0] for p in outer], [p[1] for p in outer]
        self._z0, self._y0 = min(zs), min(ys)
        self._w, self._h = max(zs) - self._z0, max(ys) - self._y0
        size = max(self._w, self._h)
        if size <= 0:
            raise ValueError("The outline has zero area")
        # Work in the bounding-box frame (bottom-left at 0, 0)
        shift = lambda ring: [(z - self._z0, y - self._y0) for z, y in ring]  # noqa: E731
        outer, holes = shift(outer), [shift(h) for h in holes]
        tol = 1e-12 * size**2  # orientation tolerance (area units)
        if abs(_ring_integrals(outer)[0]) <= 1e-9 * size**2:
            raise ValueError("The outline has zero area")
        if _self_intersects(outer, tol):
            raise ValueError("The outline crosses itself; draw the points in order around the shape")
        for k, h in enumerate(holes, 1):
            if len(h) < 3:
                raise ValueError(f"Hole {k} needs at least 3 points")
            if abs(_ring_integrals(h)[0]) <= 1e-9 * size**2:
                raise ValueError(f"Hole {k} has zero area")
            if _self_intersects(h, tol):
                raise ValueError(f"Hole {k} crosses itself; draw its points in order around the hole")
            if not all(_point_in_ring(p, outer) for p in h) or _rings_cross(h, outer, tol):
                raise ValueError(f"Hole {k} must lie strictly inside the outline")
            for m, other in enumerate(holes[:k - 1], 1):
                if any(_point_in_ring(p, other) for p in h) or any(_point_in_ring(p, h) for p in other) \
                        or _rings_cross(h, other, tol):
                    raise ValueError(f"Holes {m} and {k} overlap")
        self.outer, self.holes = outer, holes

        # Sum the rings: outer counts positive, holes negative, whatever their winding
        tot = [0.0] * 6
        for ring, sign in [(outer, 1.0)] + [(h, -1.0) for h in holes]:
            vals = _ring_integrals(ring)
            s = sign * (1.0 if vals[0] > 0 else -1.0)
            tot = [t + s * v for t, v in zip(tot, vals)]
        A, Sz, Sy, Izz0, Iyy0, Izy0 = tot
        if A <= 1e-9 * size**2:
            raise ValueError("The holes leave no material (net area must be positive)")
        self._A = A
        self._zc, self._yc = Sz / A, Sy / A
        self._Iyy = Iyy0 - A * self._yc**2
        self._Izz = Izz0 - A * self._zc**2
        self._Iyz = Izy0 - A * self._zc * self._yc

    width = property(lambda self: self._w)
    height = property(lambda self: self._h)
    area = property(lambda self: self._A)
    Iyy = property(lambda self: self._Iyy)
    Izz = property(lambda self: self._Izz)
    Iyz = property(lambda self: self._Iyz)
    CoG_y = property(lambda self: self._yc)
    CoG_z = property(lambda self: self._zc)
    CoS_y = property(lambda self: math.nan)
    CoS_z = property(lambda self: math.nan)
    J_torsion = property(lambda self: math.nan)
    W_torsion = property(lambda self: math.nan)
    C_torsion = property(lambda self: math.nan)

    def outline(self):
        return {"outer": list(self.outer), "holes": [list(h) for h in self.holes]}


#---------- USER-DRAWN THIN-WALLED SECTION ---------------

class ThinWalledSection(CrossSection):
    """
    Thin-walled section drawn as nodes and straight walls (the Shear-flow tab's model): ``nodes`` [(x2, x3)]
    in m with x2 right and x3 DOWN, ``walls`` [(i, j, h[, G])] with h the wall thickness (G is ignored: one
    material). Each wall is a solid rectangular strip of length l and thickness h centred on its mid-line;
    area, centroid and second moments are the exact sums over the strips, so material where strips overlap
    at a joint counts twice (the usual thin-walled approximation, error of order h/l). Torsion: open
    sections J = Σ l h³/3, W_T = J/h_max, warping constant and shear centre from the sectorial coordinate;
    closed (multi-cell) sections J and W_T from the Bredt shear flow for a unit torque, C_T = 0. Positions
    follow the class convention (y up, measured from the bounding box of the strips, bottom-left at 0, 0).
    """

    designation = "Drawn walls"

    def __init__(self, nodes, walls):
        import numpy as np

        from .thin_walled import _validate, _wall_tuples, sectorial, shear_flow

        P = np.asarray(nodes, dtype=float)
        wt = [(i, j, h, 1.0) for i, j, h, _ in _wall_tuples(walls)]  # one material: G is a dummy constant
        _validate(P, wt)
        self.nodes = [(float(x2), float(x3)) for x2, x3 in P]
        self.walls = [(int(i), int(j), float(h)) for i, j, h, _ in wt]

        # Strip rectangles in (z = x2, y = −x3), counter-clockwise
        strips = []
        for i, j, h in self.walls:
            (z1, y1), (z2, y2) = (P[i, 0], -P[i, 1]), (P[j, 0], -P[j, 1])
            l = math.hypot(z2 - z1, y2 - y1)
            nz, ny = -(y2 - y1) / l * h / 2, (z2 - z1) / l * h / 2  # half-thickness normal (left of i → j)
            strips.append([(z1 - nz, y1 - ny), (z2 - nz, y2 - ny), (z2 + nz, y2 + ny), (z1 + nz, y1 + ny)])
        zs = [p[0] for s in strips for p in s]
        ys = [p[1] for s in strips for p in s]
        self._z0, self._y0 = min(zs), min(ys)
        self._w, self._h = max(zs) - self._z0, max(ys) - self._y0
        self.strips = [[(float(z - self._z0), float(y - self._y0)) for z, y in s] for s in strips]

        tot = [0.0] * 6
        for s in self.strips:
            tot = [t + v for t, v in zip(tot, _ring_integrals(s))]
        A, Sz, Sy, Izz0, Iyy0, Izy0 = tot
        self._A = A
        self._zc, self._yc = Sz / A, Sy / A
        self._Iyy = Iyy0 - A * self._yc**2
        self._Izz = Izz0 - A * self._zc**2
        self._Iyz = Izy0 - A * self._zc * self._yc

        # Torsion and shear centre from the mid-line model
        hs = np.array([w[2] for w in self.walls])
        l = np.hypot(*(P[[w[1] for w in self.walls]] - P[[w[0] for w in self.walls]]).T)
        scale = float(np.ptp(P, axis=0).max())
        d = P - P[self.walls[0][0]]
        e = (P[self.walls[0][1]] - P[self.walls[0][0]]) / l[0]
        self._open = len(self.walls) - len(P) + 1 == 0
        self._midline = None
        if float(np.max(np.abs(d[:, 0] * e[1] - d[:, 1] * e[0]))) <= 1e-9 * scale:
            # All walls on one line (e.g. a single flat strip): no warping, shear centre at the centroid
            self._J = float(np.sum(l * hs**3) / 3)
            self._W = self._J / float(hs.max())
            self._C, self._om = 0.0, 0.0
            self._sc = (self._zc, self._yc)
            return
        sf = shear_flow(self.nodes, wt, Q2=0.0, Q3=0.0, Mt=1.0)
        if sf.n_cells == 0:
            sw = sectorial(self.nodes, wt)
            self._J = float(np.sum(l * hs**3) / 3)
            self._W = self._J / float(hs.max())
            self._C, self._om = sw.C_T, sw.omega_max
            x2, x3 = sw.x2_SC, sw.x3_SC
            self._midline = (list(self.nodes), list(self.walls))
        else:
            self._J, self._W = sf.J_T, 1 / sf.tau_max
            self._C, self._om = 0.0, math.nan
            x2, x3 = sf.x2_SC, sf.x3_SC
        self._sc = (x2 - self._z0, -x3 - self._y0)

    width = property(lambda self: self._w)
    height = property(lambda self: self._h)
    area = property(lambda self: self._A)
    Iyy = property(lambda self: self._Iyy)
    Izz = property(lambda self: self._Izz)
    Iyz = property(lambda self: self._Iyz)
    CoG_y = property(lambda self: self._yc)
    CoG_z = property(lambda self: self._zc)
    CoS_y = property(lambda self: self._sc[1])
    CoS_z = property(lambda self: self._sc[0])
    J_torsion = property(lambda self: self._J)
    W_torsion = property(lambda self: self._W)
    C_torsion = property(lambda self: self._C)
    omega_max = property(lambda self: self._om)

    def midline(self):  # the drawn model itself (open, non-collinear sections only)
        return self._midline

    def outline(self):
        """Strips may overlap at joints, so the first strip is ``outer`` and the others are ``parts``."""
        return {"outer": list(self.strips[0]), "holes": [], "parts": [list(s) for s in self.strips[1:]]}


# =========================================================
# BEAM OBJECT
# =========================================================

class Beam:
    def __init__(self, material: str | Material, length: float, shape: CrossSection):
        material = get_material(material)
        self.material = material
        self.E = material.E
        self.rho = material.rho
        self.shape = shape
        self.loads = []
        self.left_end = None
        self.right_end = None
        self.length = length

        # Specific properties for performance metrics (lightweighting criteria)
        sy, su, E, rho = material.yield_strength, material.ultimate_strength, material.E, material.rho
        self.specific_axial_strength = su / rho if su and rho else None
        self.specific_bending_strength = sy**(2/3) / rho if sy and rho else None
        self.specific_bending_stiffness = E / rho if E and rho else None
        self.specific_buckling_stiffness = E**0.5 / rho if E and rho else None

    def set_end_conditions(self, left, right):
        self.left_end = left
        self.right_end = right

    def add_load(self, load):
        self.loads.append(load)

    def get_mass(self):  # kg
        return self.shape.area * self.length * self.rho


class Plate(Beam):
    def __init__(self, material, length, width, thickness):
        super().__init__(material, length, Rectangle(width, thickness))
        m = self.material
        sy, E, rho = m.yield_strength, m.E, m.rho
        self.specific_bending_strength = sy**(1/2) / rho if sy and rho else None
        self.specific_bending_stiffness = E**0.5 / rho if E and rho else None
        self.specific_buckling_stiffness = E**(1/3) / rho if E and rho else None


class Rod(Beam):
    def __init__(self, material, length, diameter):
        super().__init__(material, length, Circle(diameter/2))
        m = self.material
        sy, E, rho = m.yield_strength, m.E, m.rho
        self.specific_bending_strength = sy**(3/2) / rho if sy and rho else None
        self.specific_bending_stiffness = E**(1/3) / rho if E and rho else None


# Original names, kept so earlier notebooks keep working
cross_section = CrossSection
Hollow_Circle = HollowCircle
Rectangular_Tube = RectangularTube
I_beam = IBeam
H_beam = HBeam
T_beam = TBeam
C_beam = CBeam
Z_beam = ZBeam
L_beam = LBeam
beam = Beam
plate = Plate
rod = Rod
