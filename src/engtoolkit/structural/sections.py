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
    # Stiffnesses with the material (composite sections: transformed-section sums over the walls)
    EI_y: float = rfield("N·m^2", "Bending stiffness E·Iyy", default=math.nan)
    EA: float = rfield("N", "Axial stiffness E·A", default=math.nan)
    GJ: float = rfield("N·m^2", "Torsional stiffness G·J", default=math.nan)
    A_geom: float = rfield("m^2", "Geometric area (composite: Σ A_i; A above is the equivalent area)",
                           default=math.nan)
    y_neutral: float = rfield("m", "Neutral axis height from bottom (modulus-weighted centroid)", default=math.nan)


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

    @property
    def A_geom(self) -> float:
        """Geometric area; differs from ``area`` (equivalent area) only for composite sections."""
        return self.area

    def mass_per_m(self, rho: float = 7850.0) -> float:
        """Mass per metre [kg/m] for density ``rho`` (composite sections sum their walls' own densities)."""
        return self.area * rho

    def stress_parts(self) -> list[dict]:
        """
        Parts of the section for bending stresses: [{name, material (None = the beam's), n (modular ratio
        E_i/E_ref), y_min, y_max (extreme fibre heights, class frame)}]. One-material sections: one part.
        """
        return [{"name": "", "material": None, "n": 1.0, "y_min": 0.0, "y_max": self.height}]

    def properties(self, rho: float = 7850.0, E: float = math.nan, G: float = math.nan) -> SectionProperties:
        """Section properties; ``E`` and ``G`` (reference material) give EI_y, EA and GJ."""
        return SectionProperties(
            shape=type(self).__name__, area=self.area, Iyy=self.Iyy, Izz=self.Izz, Iyz=self.Iyz, Ip=self.Ip,
            W_el_y=self.W_el_y, r_y=self.Rg, J_torsion=self.J_torsion, W_torsion=self.W_torsion,
            C_warping=self.C_torsion, height=self.height, width=self.width, CoG_y=self.CoG_y, CoG_z=self.CoG_z,
            CoS_y=self.CoS_y, CoS_z=self.CoS_z, mass_per_m=self.mass_per_m(rho), designation=self.name,
            EI_y=E * self.Iyy, EA=E * self.area, GJ=G * self.J_torsion, A_geom=self.A_geom, y_neutral=self.CoG_y,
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


#---------- USER-DRAWN THIN-WALLED SECTION ---------------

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


class ThinWalledSection(CrossSection):
    """
    Thin-walled section drawn as nodes and straight walls (the Shear-flow tab's model): ``nodes`` [(x2, x3)]
    in m with x2 right and x3 DOWN, ``walls`` [(i, j, h[, G])] with h the wall thickness (a G in the tuple is
    ignored: the shear moduli come from the materials). Each wall is a solid rectangular strip of length l and
    thickness h centred on its mid-line; strip integrals are exact, so material where strips overlap at a joint
    counts twice (the usual thin-walled approximation, error of order h/l). Positions follow the class
    convention (y up, measured from the bounding box of the strips, bottom-left at 0, 0).

    Composite (perfectly bonded walls of different materials): ``material`` is the reference (main) material
    and ``wall_materials`` gives each wall its own Material (None = the reference). Without ``material`` the
    section is one material (n = 1 for every wall). Transformed-section theory with modular ratios
    n_i = E_i/E_ref:
    - area, Iyy, Izz, Iyz are EQUIVALENT values in the reference material (Σ n_i A_i, Σ n_i I_i about the
      modulus-weighted centroid = neutral axis), so E_ref·I is the true bending stiffness; ``A_geom`` = Σ A_i;
    - torsion: open GJ = Σ G_i l h³/3, closed (multi-cell) GJ from the Bredt flows with ∮ t/(G_i h) ds;
      J_torsion = GJ/G_ref (equivalent in the reference material, so G_ref·J_torsion = GJ);
      W_torsion = T/τ_max: open τ_max = max(G_i h_i)·T/GJ, i.e. W_T = GJ/max(G_i h_i) (= J/h_max for one
      material); closed τ_max = max |t/h| of the Bredt flows for a unit torque;
    - shear centre and warping constant: the bending-shear part uses the transformed thickness n_i·h_i (the
      standard transformed-section approach; ∮ t/(G h) ds still uses the real G_i h_i), so C_torsion is the
      equivalent ∫ω² n h ds and E_ref·C_torsion the warping stiffness;
    - mass per metre Σ ρ_i A_i (see :meth:`properties`).
    """

    designation = "Custom cross section"

    def __init__(self, nodes, walls, material: Material | None = None,
                 wall_materials: list[Material | None] | None = None):
        import numpy as np

        from .thin_walled import _validate, _wall_tuples, sectorial, shear_flow

        P = np.asarray(nodes, dtype=float)
        wt = [(i, j, h, 1.0) for i, j, h, _ in _wall_tuples(walls)]  # geometry only: G is a dummy constant
        _validate(P, wt)
        self.nodes = [(float(x2), float(x3)) for x2, x3 in P]
        self.walls = [(int(i), int(j), float(h)) for i, j, h, _ in wt]
        W = len(self.walls)
        wall_materials = list(wall_materials or [None] * W)
        if len(wall_materials) != W:
            raise ValueError(f"wall_materials has {len(wall_materials)} entries for {W} walls")
        if material is None and any(m is not None for m in wall_materials):
            raise ValueError("Walls with their own material need the reference (main) material")
        self.material = material
        self.wall_materials = [m if m is not None else material for m in wall_materials]
        if material is None:
            n = [1.0] * W
            g = [1.0] * W  # G_i/G_ref
        else:
            n = [m.E / material.E for m in self.wall_materials]
            g = [m.G / material.G for m in self.wall_materials]
        self.n = n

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
        self._A_walls = []
        for s, nk in zip(self.strips, n):
            vals = _ring_integrals(s)
            self._A_walls.append(vals[0])
            tot = [t + nk * v for t, v in zip(tot, vals)]
        A, Sz, Sy, Izz0, Iyy0, Izy0 = tot
        self._A = A
        self._A_geom = float(sum(self._A_walls))
        self._zc, self._yc = Sz / A, Sy / A
        self._Iyy = Iyy0 - A * self._yc**2
        self._Izz = Izz0 - A * self._zc**2
        self._Iyz = Izy0 - A * self._zc * self._yc

        # Torsion and shear centre from the mid-line model
        hs = np.array([w[2] for w in self.walls])
        gs, ns = np.array(g), np.array(n)
        l = np.hypot(*(P[[w[1] for w in self.walls]] - P[[w[0] for w in self.walls]]).T)
        scale = float(np.ptp(P, axis=0).max())
        d = P - P[self.walls[0][0]]
        e = (P[self.walls[0][1]] - P[self.walls[0][0]]) / l[0]
        self._open = len(self.walls) - len(P) + 1 == 0
        self._midline = None
        one_G = all(gk == g[0] for gk in g)
        # Saint-Venant (open) torsion: J_torsion = Σ (G_i/G_ref) l h³/3, W_T = J_torsion/max((G_i/G_ref) h_i)
        J_open = float(np.sum(gs * l * hs**3) / 3)
        W_open = J_open / float((gs * hs).max())
        if float(np.max(np.abs(d[:, 0] * e[1] - d[:, 1] * e[0]))) <= 1e-9 * scale:
            # All walls on one line (e.g. a single flat strip): no warping, shear centre at the centroid
            self._J, self._W = J_open, W_open
            self._C, self._om = 0.0, 0.0
            self._sc = (self._zc, self._yc)
            return
        # walls for torsion (real h, G_i/G_ref) and for bending shear (transformed n h; G/n keeps G h real)
        w_tors = [(i, j, h, gk) for (i, j, h), gk in zip(self.walls, g)]
        w_bend = [(i, j, h * nk, gk / nk) for (i, j, h), nk, gk in zip(self.walls, n, g)]
        sf = shear_flow(self.nodes, w_bend, Q2=0.0, Q3=0.0, Mt=1.0)
        if sf.n_cells == 0:
            sw = sectorial(self.nodes, w_bend)
            self._J, self._W = J_open, W_open
            self._C, self._om = sw.C_T, sw.omega_max
            x2, x3 = sw.x2_SC, sw.x3_SC
            self._midline = (list(self.nodes), [(i, j, h * nk) for (i, j, h), nk in zip(self.walls, ns)])
        else:
            st = sf if w_tors == w_bend else shear_flow(self.nodes, w_tors, Q2=0.0, Q3=0.0, Mt=1.0)
            # one G: the geometric Bredt J_T; else GJ/G_ref = 1/ϑ' for a unit torque (∮ t/(G_i h) ds)
            self._J = st.J_T if one_G else 1 / st.twist_rate
            self._W = 1 / st.tau_max
            self._C, self._om = 0.0, math.nan
            x2, x3 = sf.x2_SC, sf.x3_SC
        self._sc = (x2 - self._z0, -x3 - self._y0)

    width = property(lambda self: self._w)
    height = property(lambda self: self._h)
    area = property(lambda self: self._A)
    A_geom = property(lambda self: self._A_geom)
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

    def mass_per_m(self, rho: float = 7850.0) -> float:
        """Σ ρ_i A_i (geometric wall areas); walls without a material (one-material section) use ``rho``."""
        rhos = [m.rho if m is not None else rho for m in self.wall_materials]
        if all(r == rhos[0] for r in rhos):
            return self._A_geom * rhos[0]
        return float(sum(a * r for a, r in zip(self._A_walls, rhos)))

    def stress_parts(self) -> list[dict]:
        """One part per wall: its strip's height range, modular ratio and material (None = the beam's)."""
        out = []
        for k, (s, nk, m) in enumerate(zip(self.strips, self.n, self.wall_materials)):
            ys = [p[1] for p in s]
            out.append({"name": f"wall {k}" + (f" ({m.name})" if m is not None else ""), "material": m, "n": nk,
                        "y_min": min(ys), "y_max": max(ys)})
        return out

    def midline(self):  # the drawn model (open, non-collinear sections only; thickness transformed n h)
        return self._midline

    def outline(self):
        """Strips may overlap at joints, so the first strip is ``outer`` and the others are ``parts``."""
        return {"outer": list(self.strips[0]), "holes": [], "parts": [list(s) for s in self.strips[1:]]}


# =========================================================
# NET SECTIONS (WEB OPENINGS) AND SECTIONS VARYING ALONG THE SPAN
# =========================================================

def _clip_band(ring: list[Point], lo: float, hi: float) -> list[Point]:
    """The part of polygon ``ring`` (z, y) with lo ≤ y ≤ hi (Sutherland-Hodgman against the two lines)."""
    def clip(pts, inside, y0):
        out = []
        for k in range(len(pts)):
            p, q = pts[k - 1], pts[k]
            if inside(q[1]):
                if not inside(p[1]):
                    t = (y0 - p[1]) / (q[1] - p[1])
                    out.append((p[0] + t * (q[0] - p[0]), y0))
                out.append(q)
            elif inside(p[1]):
                t = (y0 - p[1]) / (q[1] - p[1])
                out.append((p[0] + t * (q[0] - p[0]), y0))
        return out
    pts = clip(list(ring), lambda y: y >= lo, lo)
    return clip(pts, lambda y: y <= hi, hi) if len(pts) >= 3 else []


def _material_rings(section: CrossSection) -> list[tuple[list[Point], float, int]]:
    """(ring, sign, part index) of the material polygons; sign makes each ring count + (solid) or − (hole)."""
    rings = getattr(section, "_net_rings", None)
    if rings is None:
        if isinstance(section, ThinWalledSection):
            raw = [(s, 1.0, k) for k, s in enumerate(section.strips)]
        else:
            out = section.outline()
            raw = [(out["outer"], 1.0, 0)] + [(h, -1.0, 0) for h in out["holes"]]
        rings = [(r, s * (1.0 if _ring_integrals(r)[0] > 0 else -1.0), k) for r, s, k in raw]
        section._net_rings = rings
    return rings


def _subtract_bands(lo: float, hi: float, bands) -> list[tuple[float, float]]:
    """Interval [lo, hi] minus the (disjoint) bands."""
    segs = [(lo, hi)]
    for a, b in sorted(bands):
        new = []
        for s0, s1 in segs:
            if b <= s0 or a >= s1:
                new.append((s0, s1))
                continue
            if a > s0:
                new.append((s0, a))
            if b < s1:
                new.append((b, s1))
        segs = new
    return segs


@dataclass
class NetSection:
    """
    Section at one position along a beam, net of the web openings there (heights in the section's own frame,
    from its bottom). ``area``, ``Iyy``, ``Izz``, ``Iyz`` are equivalent values in the reference material
    (composite sections) about the modulus-weighted centroid (``z_n``, ``y_n``); ``parts`` are the stress
    parts {name, material, n, y_min, y_max, f_t, f_c, intervals} with ``intervals`` the heights where the
    part has material at this position.
    """
    section: CrossSection
    area: float
    A_geom: float
    Iyy: float
    Izz: float
    Iyz: float
    y_n: float
    z_n: float
    height: float
    mass_per_m: float
    parts: list
    bands: list


def net_section(section: CrossSection, material: Material, bands=()) -> NetSection:
    """
    ``section`` minus the horizontal ``bands`` [(y_lo, y_hi)] (openings through the full width): the full
    analytic properties minus those of band ∩ material polygons (clipped outline, or each wall strip of a
    custom cross section with its own modular ratio and density), so a section without openings keeps its
    exact values. ``material`` is the reference (main) material.
    """
    parts = []
    for p in section.stress_parts():
        mat = p["material"] if p["material"] is not None else material
        parts.append({"name": p["name"] or mat.name, "material": mat, "n": float(p["n"]),
                      "y_min": float(p["y_min"]), "y_max": float(p["y_max"]),
                      "f_t": mat.f_t or math.nan, "f_c": mat.f_c or math.nan,
                      "intervals": _subtract_bands(float(p["y_min"]), float(p["y_max"]), bands)})
    A, yc, zc = section.area, section.CoG_y, section.CoG_z
    Iyy, Izz, Iyz = section.Iyy, section.Izz, section.Iyz
    A_geom, mass = section.A_geom, section.mass_per_m(material.rho)
    if bands:
        d = [0.0] * 6  # equivalent ∫dA, ∫z, ∫y, ∫z², ∫y², ∫zy of the removed material (frame origin)
        dAg = dm = 0.0
        for ring, sign, k in _material_rings(section):
            nk, rho = parts[k]["n"], parts[k]["material"].rho
            for lo, hi in bands:
                pts = _clip_band(ring, lo, hi)
                if len(pts) < 3:
                    continue
                v = _ring_integrals(pts)
                d = [a + sign * nk * b for a, b in zip(d, v)]
                dAg += sign * v[0]
                dm += sign * rho * v[0]
        A_n = A - d[0]
        y_n = (A * yc - d[2]) / A_n
        z_n = (A * zc - d[1]) / A_n
        Iyy = Iyy + A * yc**2 - d[4] - A_n * y_n**2
        Izz = Izz + A * zc**2 - d[3] - A_n * z_n**2
        Iyz = Iyz + A * zc * yc - d[5] - A_n * z_n * y_n
        A, yc, zc, A_geom, mass = A_n, y_n, z_n, A_geom - dAg, mass - dm
    return NetSection(section, A, A_geom, Iyy, Izz, Iyz, yc, zc, section.height, mass, parts, list(bands))


@dataclass
class WebHole:
    """
    Opening (prism through the full width z) at ``x`` along the span, centre ``y`` above the section bottom
    (section frame, so the opening follows the bottom where the depth changes): a circle of ``diameter`` or
    a rectangle ``length`` (along x) × ``height``.
    """
    kind: str
    x: float
    y: float
    diameter: float = 0.0
    length: float = 0.0
    height: float = 0.0
    label: str = ""

    @property
    def half_length(self) -> float:
        return self.diameter / 2 if self.kind == "circle" else self.length / 2

    @property
    def half_height(self) -> float:
        return self.diameter / 2 if self.kind == "circle" else self.height / 2

    def chord(self, x: float) -> float:
        """Height of the opening at position x (0 outside it)."""
        d = abs(x - self.x)
        if self.kind == "circle":
            r = self.diameter / 2
            return 2 * math.sqrt(r * r - d * d) if d < r else 0.0
        return self.height if d <= self.length / 2 * (1 + 1e-12) else 0.0

    def outline(self, n: int = 48) -> list[Point]:
        """Outline in (x, height above the section bottom)."""
        if self.kind == "circle":
            return _circle(self.x, self.y, self.diameter / 2, n)
        return _rect(self.x - self.length / 2, self.y - self.height / 2, self.length, self.height)


class BeamGeometry:
    """
    Beam whose cross-section varies along the span, with optional web openings.

    ``segments`` [(x_start, x_end, section)] cover [0, L] without gaps or overlaps; ``section`` is a
    CrossSection (constant) or a callable t → CrossSection for t = (x − x_start)/(x_end − x_start) ∈ [0, 1]
    (linear taper). ``holes`` are :class:`WebHole` s. ``material`` is the reference (main) material.

    Global elevation frame (side view): x along the span, y up from the lowest point of the beam; ``align``
    places sections of different depths with their tops at y = H_max ("top"), their centres at H_max/2
    ("centre") or their bottoms at 0 ("bottom"), H_max the largest depth. Alignment only moves the drawing:
    beam theory uses each section about its own neutral axis.
    """

    def __init__(self, length: float, material: Material, segments, holes=(), align: str = "top"):
        self.L = float(length)
        self.material = material
        self.align = align
        self._tol = 1e-9 * self.L
        segs = sorted(segments, key=lambda s: s[0])
        if not segs:
            raise ValueError("At least one span section is needed")
        prev = 0.0
        for x0, x1, _ in segs:
            if x1 <= x0:
                raise ValueError(f"Span section from x = {x0:g} m must end after it starts (x_end = {x1:g} m)")
            if x0 > prev + self._tol:
                raise ValueError(f"Span sections leave a gap from x = {prev:g} to {x0:g} m")
            if x0 < prev - self._tol:
                raise ValueError(f"Span sections overlap between x = {x0:g} and {prev:g} m")
            prev = x1
        if abs(prev - self.L) > self._tol:
            if prev < self.L:
                raise ValueError(f"Span sections leave a gap from x = {prev:g} to {self.L:g} m (the span)")
            raise ValueError(f"Span sections reach x = {prev:g} m, beyond the span ({self.L:g} m)")
        self.segments = [(float(x0), float(x1), s) for x0, x1, s in segs]
        self._x0s = [s[0] for s in self.segments]
        self._cache: dict = {}
        self._net_cache: dict = {}
        self.H_max = max(max(self.section(x0, 1).height, self.section(x1, -1).height)
                         for x0, x1, _ in self.segments)
        self.holes = list(holes)
        self._validate_holes()

    @classmethod
    def uniform(cls, section: CrossSection, material: Material, length: float) -> "BeamGeometry":
        return cls(length, material, [(0.0, length, section)])

    @property
    def name(self) -> str:
        names = []
        for _, _, s in self.segments:
            nm = s.name if isinstance(s, CrossSection) else f"{s(0.0).name} (tapered)"
            if nm not in names:
                names.append(nm)
        out = " / ".join(names)
        if self.holes:
            out += f", {len(self.holes)} web opening" + ("s" if len(self.holes) > 1 else "")
        return out

    # ---------------- section at x ----------------
    def _segment(self, x: float, side: int = 1) -> int:
        import bisect
        k = min(max(bisect.bisect_right(self._x0s, x + self._tol) - 1, 0), len(self.segments) - 1)
        if side < 0 and k > 0 and abs(x - self._x0s[k]) <= self._tol:
            k -= 1
        return k

    def section(self, x: float, side: int = 1) -> CrossSection:
        """Gross section at x (``side`` −1 takes the left segment at a segment boundary)."""
        k = self._segment(x, side)
        x0, x1, s = self.segments[k]
        if isinstance(s, CrossSection):
            return s
        t = min(max((x - x0) / (x1 - x0), 0.0), 1.0)
        key = (k, t)
        if key not in self._cache:
            self._cache[key] = s(t)
        return self._cache[key]

    def bands(self, x: float) -> list[tuple[float, float]]:
        """Height bands (section frame) removed by the openings at x."""
        out = []
        for h in self.holes:
            c = h.chord(x)
            if c > 0:
                out.append((h.y - c / 2, h.y + c / 2))
        return out

    def net(self, x: float, side: int = 1) -> NetSection:
        key = (x, side)
        if key not in self._net_cache:
            self._net_cache[key] = net_section(self.section(x, side), self.material, self.bands(x))
        return self._net_cache[key]

    def y_bottom(self, x: float, side: int = 1) -> float:
        """Elevation of the section bottom at x (global frame)."""
        gap = self.H_max - self.section(x, side).height
        return {"top": gap, "centre": gap / 2}.get(self.align, 0.0)

    def breakpoints(self) -> list[float]:
        """Segment boundaries and opening edges."""
        pts = [s[0] for s in self.segments[1:]]
        for h in self.holes:
            pts += [h.x - h.half_length, h.x + h.half_length]
        return pts

    def hole_spans(self) -> list[tuple[float, float]]:
        return [(h.x - h.half_length, h.x + h.half_length) for h in self.holes]

    def stiffness(self, E: float, G: float):
        """xs → (EI, GA) arrays of the net sections (GA ≈ G_ref·A_eq, for Timoshenko shear)."""
        import numpy as np

        def f(xs):
            nets = [self.net(float(x)) for x in xs]
            return np.array([E * n.Iyy for n in nets]), np.array([G * n.area for n in nets])
        return f

    def _validate_holes(self):
        L, tol = self.L, self._tol
        for k, h in enumerate(self.holes):
            name = h.label or f"web opening {k + 1}"
            a, b = h.x - h.half_length, h.x + h.half_length
            if a < -tol or b > L + tol:
                raise ValueError(f"{name} (x = {a:g} to {b:g} m) lies outside the span (0 to {L:g} m)")
            xs = [a + (b - a) * i / 40 for i in range(41)] + [h.x] + [x0 for x0 in self._x0s if a < x0 < b]
            for x in xs:
                c = h.chord(x)
                lo, hi = h.y - c / 2, h.y + c / 2
                H = min(self.section(x, -1).height, self.section(x, 1).height)
                if c > 0 and (lo <= 0 or hi >= H):
                    raise ValueError(f"{name} reaches beyond the section at x = {x:g} m: it spans y = {lo:g} to "
                                     f"{hi:g} m above the bottom, the section is {H:g} m deep")
            for j in range(k):
                g = self.holes[j]
                if (abs(h.x - g.x) < h.half_length + g.half_length - tol
                        and abs(h.y - g.y) < h.half_height + g.half_height - tol):
                    raise ValueError(f"{g.label or f'web opening {j + 1}'} and {name} overlap")

    # ---------------- properties along the span ----------------
    def _prop_points(self, n: int = 201) -> list[tuple[float, int]]:
        pts = {(self.L * i / (n - 1), 1) for i in range(n)}
        for x0 in self._x0s[1:]:
            pts |= {(x0, -1), (x0, 1)}
        for h in self.holes:
            a, b = h.x - h.half_length, h.x + h.half_length
            pts |= {(a + (b - a) * i / 24, 1) for i in range(25)}
        return sorted(pts)

    def mass(self) -> float:
        """Total mass ∫ Σ ρ_i A_i,net dx: Simpson per segment (exact for areas quadratic in a taper) minus the
        openings (Gauss quadrature, circles in the angle so the chord is smooth)."""
        import numpy as np
        rho = self.material.rho
        m = 0.0
        for x0, x1, _ in self.segments:
            f0, f1 = self.section(x0, 1).mass_per_m(rho), self.section(x1, -1).mass_per_m(rho)
            fm = self.section((x0 + x1) / 2).mass_per_m(rho)
            m += (x1 - x0) / 6 * (f0 + 4 * fm + f1)
        gp, gw = np.polynomial.legendre.leggauss(16)
        for h in self.holes:
            if h.kind == "circle":
                r = h.diameter / 2
                th = gp * math.pi / 2
                xs, ws = h.x + r * np.sin(th), gw * math.pi / 2 * r * np.cos(th)
            else:
                a, b = h.x - h.half_length, h.x + h.half_length
                cuts = [a] + [x0 for x0 in self._x0s if a < x0 < b] + [b]
                xs = np.concatenate([(q - p) / 2 * gp + (p + q) / 2 for p, q in zip(cuts[:-1], cuts[1:])])
                ws = np.concatenate([(q - p) / 2 * gw for p, q in zip(cuts[:-1], cuts[1:])])
            for x, w in zip(xs, ws):
                sec = self.section(float(x))
                lost = sec.mass_per_m(rho) - net_section(sec, self.material, [(h.y - h.chord(float(x)) / 2,
                                                                                 h.y + h.chord(float(x)) / 2)]).mass_per_m
                m -= w * lost
        return float(m)

    def elevation(self) -> list[list[Point]]:
        """Side outline per segment (global frame): bottom edge left → right, top edge back."""
        out = []
        for x0, x1, _ in self.segments:
            b0, b1 = self.y_bottom(x0, 1), self.y_bottom(x1, -1)
            out.append([(x0, b0), (x1, b1), (x1, b1 + self.section(x1, -1).height),
                        (x0, b0 + self.section(x0, 1).height)])
        return out

    def holes_outline(self) -> list[list[Point]]:
        """Opening outlines in the global frame."""
        return [[(x, self.y_bottom(x) + y) for x, y in h.outline()] for h in self.holes]

    def property_arrays(self) -> dict:
        """x_props, A_x (net geometric), EI_x, y_neutral_x / y_top_x / y_bottom_x (global), elevation,
        holes_outline, mass_total. Segment boundaries appear twice (left and right value)."""
        E = self.material.E
        xs, A, EI, yn, yt, yb = [], [], [], [], [], []
        for x, side in self._prop_points():
            n = self.net(x, side)
            b = self.y_bottom(x, side)
            xs.append(x)
            A.append(n.A_geom)
            EI.append(E * n.Iyy)
            yn.append(b + n.y_n)
            yt.append(b + n.height)
            yb.append(b)
        return dict(x_props=xs, A_x=A, EI_x=EI, y_neutral_x=yn, y_top_x=yt, y_bottom_x=yb,
                    elevation=[[list(p) for p in poly] for poly in self.elevation()],
                    holes_outline=[[list(p) for p in poly] for poly in self.holes_outline()],
                    mass_total=self.mass())

    def properties_at(self, x: float) -> SectionProperties:
        """Section properties at x net of the openings there (torsion, warping and shear centre: NaN where an
        opening cuts the section, since they are not computed for net sections)."""
        import dataclasses
        mat = self.material
        sec = self.section(x)
        props = sec.properties(rho=mat.rho, E=mat.E, G=mat.G)
        n = self.net(x)
        if not n.bands:
            return props
        c = max(n.height - n.y_n, n.y_n)
        nan = math.nan
        return dataclasses.replace(
            props, area=n.area, Iyy=n.Iyy, Izz=n.Izz, Iyz=n.Iyz, Ip=n.Iyy + n.Izz, W_el_y=n.Iyy / c,
            r_y=(n.Iyy / n.area) ** 0.5, J_torsion=nan, W_torsion=nan, C_warping=nan, CoG_y=n.y_n, CoG_z=n.z_n,
            CoS_y=nan, CoS_z=nan, mass_per_m=n.mass_per_m, EI_y=mat.E * n.Iyy, EA=mat.E * n.area, GJ=nan,
            A_geom=n.A_geom, y_neutral=n.y_n)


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
        self.geometry: BeamGeometry | None = None  # section varying along the span / web openings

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
        if self.geometry is not None:
            return self.geometry.mass()
        return self.shape.mass_per_m(self.rho) * self.length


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
