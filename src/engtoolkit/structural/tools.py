"""Structural tools registered for the notebooks and the web app (inputs in SI units)."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable, Literal

import numpy as np
from pydantic import BaseModel, Field, model_validator

from engtoolkit.core.registry import Input, register_tool
from engtoolkit.core.results import Result, rfield
from engtoolkit.materials import Material, custom_material, get_material

from . import charts as _charts
from .analysis import BeamAnalysisResult, analyze_beam
from .centreline import centreline
from .kinematics import PolePlanInputs
from .loads import DistributedLoad, MomentLoad, PointLoad, support
from .polplan import PolePlanResult, analyze_pole_plan
from .sections import (
    Beam, BeamGeometry, CBeam, Circle, CrossSection, Ellipse, HollowCircle, IBeam, LBeam, Rectangle,
    RectangularTube, SectionProperties, TBeam, ThinWalledSection, WebHole, ZBeam,
)
from .thin_walled import ShearFlowResult, sectorial, shear_flow
from .torsion import solve_torsion

ShapeName = Literal["rectangle", "square_tube", "rectangular_tube", "circle", "ellipse", "hollow_circle",
                    "i_beam", "c_beam", "t_beam", "z_beam", "l_beam", "profile", "thin_walled"]


# Which SectionInputs dimensions each shape uses, with the label the dimension has for that shape.
# Exported in the schema (json_schema_extra "shape_fields", as ordered [name, label] pairs since pydantic
# sorts the keys of schema extras) so the web app shows only the relevant inputs.
SHAPE_FIELDS: dict[str, dict[str, str]] = {
    "rectangle": {"width": "Width b", "height": "Height h"},
    "square_tube": {"width": "Outer width b", "thickness": "Wall thickness t"},
    "rectangular_tube": {"width": "Outer width b", "height": "Outer height h", "thickness": "Wall thickness t"},
    "circle": {"radius": "Radius r"},
    "ellipse": {"width": "Semi-axis a (horizontal)", "height": "Semi-axis b (vertical)"},
    "hollow_circle": {"radius": "Outer radius r", "inner_radius": "Inner radius ri"},
    "i_beam": {"width": "Flange width b", "thickness": "Flange thickness tf",
               "height": "Clear web height hw", "web_thickness": "Web thickness tw"},
    "c_beam": {"width": "Flange width b", "thickness": "Flange thickness tf",
               "height": "Clear web height hw", "web_thickness": "Web thickness tw"},
    "t_beam": {"width": "Flange width b", "thickness": "Flange thickness tf",
               "height": "Web height hw", "web_thickness": "Web thickness tw"},
    "z_beam": {"width": "Flange width b", "thickness": "Flange thickness tf",
               "height": "Clear web height hw", "web_thickness": "Web thickness tw"},
    "l_beam": {"width": "Leg length b", "thickness": "Leg thickness t"},
    "profile": {"profile": "Catalog profile"},
    "thin_walled": {},  # the web app shows a node/wall editor (nodes, walls) instead of number fields
}
SHAPE_LABELS: dict[str, str] = {
    "rectangle": "Rectangle", "square_tube": "Square tube", "rectangular_tube": "Rectangular tube",
    "circle": "Circle", "ellipse": "Ellipse", "hollow_circle": "Hollow circle", "i_beam": "I-beam", "c_beam": "Channel (C)",
    "t_beam": "T-section", "z_beam": "Z-section", "l_beam": "Equal angle (L)", "profile": "Catalog IPE",
    "thin_walled": "Custom cross section",
}


# ---------------- drawn thin-walled sections (section shape, shear flow, torsion) ----------------

class NodeInput(BaseModel):
    x2: float = Input(0.0, "m", "x2 (horizontal, right +)")
    x3: float = Input(0.0, "m", "x3 (vertical, down +)")


class WallInput(BaseModel):
    i: int = Input(0, "", "Start node i (s runs i → j)", ge=0)
    j: int = Input(1, "", "End node j", ge=0)
    h: float = Input(0.002, "m", "Wall thickness h", gt=0)
    G: float = Input(81e9, "Pa", "Shear modulus G", gt=0)
    # Custom cross section only (the Shear-flow tab and the drawn torsion source use G and ignore it)
    material: str = Input("", "", "Wall material: library or custom material name (blank = the main material)")


def _channel_nodes() -> list[NodeInput]:
    # Channel: 100 mm web, 50 mm flanges opening to +x2 (x3 points down)
    return [NodeInput(x2=0.05, x3=0.0), NodeInput(x2=0.0, x3=0.0), NodeInput(x2=0.0, x3=0.1),
            NodeInput(x2=0.05, x3=0.1)]


def _channel_walls() -> list[WallInput]:
    return [WallInput(i=0, j=1), WallInput(i=1, j=2), WallInput(i=2, j=3)]


class SectionInputs(BaseModel):
    shape: ShapeName = Input("i_beam", "", "Section shape",
                             json_schema_extra={"shape_fields": {k: [list(p) for p in v.items()]
                                                                 for k, v in SHAPE_FIELDS.items()},
                                                "shape_labels": SHAPE_LABELS})
    profile: str = Input("IPE 200", "", "Catalog profile (shape = profile)", json_schema_extra={"choices": "profiles"})
    width: float = Input(0.1, "m", "Width / outer width / flange width / leg length", gt=0)
    height: float = Input(0.2, "m", "Height / outer height / clear web height", gt=0)
    thickness: float = Input(0.01, "m", "Wall / flange / leg thickness", gt=0)
    web_thickness: float = Input(0.006, "m", "Web thickness", gt=0)
    radius: float = Input(0.05, "m", "Outer radius (circles)", gt=0)
    inner_radius: float = Input(0.04, "m", "Inner radius (hollow circle)", gt=0)
    # Plain (copied) defaults rather than default_factory so the JSON schema carries them: the web form
    # otherwise fills a list without a default with one blank item.
    nodes: list[NodeInput] = Field(default=_channel_nodes(), description="Wall nodes, x3 down (shape = thin_walled)")
    walls: list[WallInput] = Field(default=_channel_walls(),
                                   description="Walls i → j with thickness h and material (blank = main); G unused, "
                                               "each wall's material gives G (shape = thin_walled)")


def build_section(s: SectionInputs, material: Material | None = None,
                  resolve: Callable[[str], Material] | None = None) -> CrossSection:
    """
    The section of ``s``. A custom cross section ("thin_walled") with the main ``material`` and a name
    resolver ``resolve`` is a composite of its walls' materials (blank wall material = ``material``);
    without them it is one material.
    """
    if s.shape == "rectangle":
        return Rectangle(s.width, s.height)
    if s.shape == "square_tube":
        return RectangularTube(s.width, s.width, s.thickness)
    if s.shape == "rectangular_tube":
        return RectangularTube(s.width, s.height, s.thickness)
    if s.shape == "circle":
        return Circle(s.radius)
    if s.shape == "ellipse":
        return Ellipse(s.width, s.height)
    if s.shape == "hollow_circle":
        return HollowCircle(s.radius, s.inner_radius)
    if s.shape == "l_beam":
        return LBeam(s.width, s.thickness)
    if s.shape == "profile":
        return IBeam.from_profile(s.profile)
    if s.shape == "thin_walled":
        wall_mats = None
        if material is not None and resolve is not None:
            wall_mats = [resolve(w.material) if w.material else None for w in s.walls]
        return ThinWalledSection([(n.x2, n.x3) for n in s.nodes], [(w.i, w.j, w.h) for w in s.walls],
                                 material=material, wall_materials=wall_mats)
    cls = {"i_beam": IBeam, "c_beam": CBeam, "t_beam": TBeam, "z_beam": ZBeam}[s.shape]
    return cls(s.width, s.thickness, s.height, s.web_thickness)


# ---------------- custom material ----------------

class CustomMaterialInput(BaseModel):
    name: str = Input("Custom", "", "Name (unique; walls and the main material refer to it)")
    E: float = Input(210e9, "Pa", "Young's modulus E", gt=0)
    nu: float = Input(0.3, "", "Poisson's ratio ν", ge=0, lt=0.5)
    rho: float = Input(7850.0, "kg/m^3", "Density ρ", gt=0)
    yield_strength: float = Input(235e6, "Pa", "Yield strength", gt=0)
    f_t: float | None = Input(None, "Pa", "Tensile strength f_t (blank = yield strength)", gt=0)
    f_c: float | None = Input(None, "Pa", "Compressive strength f_c (blank = yield strength)", gt=0)


def _to_material(c: CustomMaterialInput, name: str | None = None) -> Material:
    return custom_material(c.E, c.nu, c.rho, c.yield_strength, name=name or c.name, f_t=c.f_t, f_c=c.f_c)


def resolve_material(name: str, custom: CustomMaterialInput,
                     custom_materials: list[CustomMaterialInput] | None = None) -> Material:
    """
    Material by name: an entry of ``custom_materials`` with that name; else, for "Custom", the legacy single
    ``custom`` material (old links); else the library material. Duplicate custom names raise ValueError.
    """
    customs = {}
    for c in custom_materials or []:
        if c.name in customs:
            raise ValueError(f"Custom material name {c.name!r} is used more than once")
        customs[c.name] = c
    if name in customs:
        return _to_material(customs[name])
    if name == "Custom":
        return _to_material(custom, "Custom")
    return get_material(name)


def _resolver(inp) -> Callable[[str], Material]:
    """Name → Material for an input model with ``custom_material`` and ``custom_materials``."""
    return lambda name: resolve_material(name, inp.custom_material, inp.custom_materials)


def _legacy_custom(model):
    """An old link sets only ``custom_material``: it then is the one custom material, named "Custom"."""
    if "custom_material" in model.model_fields_set and "custom_materials" not in model.model_fields_set:
        model.custom_materials = [model.custom_material.model_copy(update={"name": "Custom"})]
    return model


def _custom_materials_field():
    # Plain (copied) default, not default_factory, so the JSON schema carries it
    return Field(default=[CustomMaterialInput()],
                 description="User-defined materials (unique names), used by name as the main or a wall material")


# ---------------- section properties ----------------

class SectionPropertiesInputs(SectionInputs):
    material: str = Input("Steel", "", "Material (for mass)", json_schema_extra={"choices": "materials:metal"})
    custom_material: CustomMaterialInput = Field(default_factory=CustomMaterialInput)  # legacy single "Custom"
    custom_materials: list[CustomMaterialInput] = _custom_materials_field()
    migrate_custom = model_validator(mode="after")(_legacy_custom)


def _section_of(inp: SectionPropertiesInputs) -> CrossSection:
    resolve = _resolver(inp)
    return build_section(inp, resolve(inp.material), resolve)


@register_tool("structural.section_properties", "Section properties", SectionPropertiesInputs,
               description="Area, second moments, section modulus, torsion and warping constants, centroid and shear centre.",
               reference="Gere & Goodno, Mechanics of Materials; Roark's Formulas (torsion); thin-walled theory (shear centre, warping)",
               tags=("section", "beam", "properties"), custom_page=True,
               charts=lambda inp, res: _charts.section_charts(_section_of(inp)))
def section_properties_tool(inp: SectionPropertiesInputs) -> SectionProperties:
    mat = _resolver(inp)(inp.material)
    return _section_of(inp).properties(rho=mat.rho, E=mat.E, G=mat.G)


# ---------------- beam analysis ----------------

class LoadInput(BaseModel):
    kind: Literal["point", "udl", "moment"] = Input("point", "", "Load type")
    value: float = Input(10e3, "", "P [N] (down +), w [N/m] (down +) or M [N·m] (CCW +)")
    x: float = Input(1.0, "m", "Position (start for UDL)", ge=0)
    x_end: float | None = Input(None, "m", "UDL end (blank = beam end)")


class SpanSegmentInput(BaseModel):
    x_start: float = Input(0.0, "m", "Segment start", ge=0)
    x_end: float = Input(1.0, "m", "Segment end", gt=0)
    start: SectionInputs = Field(default=SectionInputs(), description="Section (at the segment start if tapered)")
    end: SectionInputs | None = Field(default=None, description="Section at the segment end: linear taper, same "
                                                                "shape (blank = constant section)")


class WebHoleInput(BaseModel):
    kind: Literal["circle", "rect"] = Input("circle", "", "Opening shape")
    x: float = Input(1.0, "m", "Centre position along the span (first opening of a pattern)", ge=0)
    y: float = Input(0.11, "m", "Centre height above the section bottom", gt=0)
    diameter: float = Input(0.08, "m", "Diameter (circle)", gt=0)
    length: float = Input(0.15, "m", "Length along the span (rect)", gt=0)
    height: float = Input(0.08, "m", "Height (rect)", gt=0)
    count: int = Input(1, "", "Number of openings in the pattern", ge=1)
    spacing: float = Input(0.0, "m", "Centre-to-centre spacing of the pattern (towards +x)", ge=0)


class BeamGeometryInputs(BaseModel):
    section: SectionInputs = Field(default_factory=SectionInputs)
    material: str = Input("Steel", "", "Material", json_schema_extra={"choices": "materials:metal"})
    custom_material: CustomMaterialInput = Field(default_factory=CustomMaterialInput)  # legacy single "Custom"
    custom_materials: list[CustomMaterialInput] = _custom_materials_field()
    length: float = Input(2.0, "m", "Span", gt=0)
    # Plain defaults (not default_factory) so the JSON schema carries them
    span_sections: list[SpanSegmentInput] = Field(
        default=[], description="Sections along the span, covering 0 … L (empty = the section above everywhere)")
    web_holes: list[WebHoleInput] = Field(default=[], description="Web openings through the full width")
    align: Literal["top", "centre", "bottom"] = Input(
        "top", "", "Side view: line up sections of different depth at their top, centre or bottom")
    migrate_custom = model_validator(mode="after")(_legacy_custom)


class BeamAnalysisInputs(BeamGeometryInputs):
    left_support: Literal["fixed", "pinned", "roller", "free"] = Input("fixed", "", "Left support")
    right_support: Literal["fixed", "pinned", "roller", "free"] = Input("free", "", "Right support")
    loads: list[LoadInput] = Field(default_factory=lambda: [LoadInput()])
    theory: Literal["EB", "TB"] = Input("EB", "", "Beam theory (EB = Euler-Bernoulli, TB = Timoshenko)")
    n_elem: int = Input(200, "", "FEM elements", ge=4, le=2000)


# Dimensions interpolated along a tapered segment
_TAPER_FIELDS = ("width", "height", "thickness", "web_thickness", "radius", "inner_radius")


def _segment_section(seg: SpanSegmentInput, mat: Material, resolve: Callable[[str], Material]):
    """CrossSection of a constant segment, or t → CrossSection of a linear taper (t = 0 … 1 along it)."""
    a, b = seg.start, seg.end
    where = f"Span section {seg.x_start:g}–{seg.x_end:g} m"
    if b is None:
        return build_section(a, mat, resolve)
    if b.shape != a.shape:
        raise ValueError(f"{where}: a taper needs the same shape at both ends ({SHAPE_LABELS[a.shape]} → "
                         f"{SHAPE_LABELS[b.shape]})")
    if a.shape == "thin_walled":
        same = a.nodes == b.nodes and a.walls == b.walls
    else:
        same = all(getattr(a, f) == getattr(b, f) for f in SHAPE_FIELDS[a.shape])
    if same:
        return build_section(a, mat, resolve)
    if a.shape in ("profile", "thin_walled"):
        raise ValueError(f"{where}: a {SHAPE_LABELS[a.shape]} cannot taper (leave the end section blank)")
    return lambda t: build_section(a.model_copy(update={f: (1 - t) * getattr(a, f) + t * getattr(b, f)
                                                        for f in _TAPER_FIELDS}), mat, resolve)


def _web_holes(holes: list[WebHoleInput]) -> list[WebHole]:
    out = []
    for k, h in enumerate(holes):
        for j in range(h.count):
            label = f"Web opening {k + 1}" + (f" (no. {j + 1} of the pattern)" if h.count > 1 else "")
            out.append(WebHole(h.kind, h.x + j * h.spacing, h.y, diameter=h.diameter, length=h.length,
                               height=h.height, label=label))
    return out


def build_geometry(inp: BeamGeometryInputs, mat: Material, resolve: Callable[[str], Material],
                   uniform: bool = False) -> BeamGeometry | None:
    """
    Geometry along the span: ``span_sections`` (or ``section`` everywhere) with ``web_holes``. None for a
    uniform beam without openings (prismatic path) unless ``uniform`` is set.
    """
    if not inp.span_sections and not inp.web_holes and not uniform:
        return None
    if inp.span_sections:
        segs = [(s.x_start, s.x_end, _segment_section(s, mat, resolve)) for s in inp.span_sections]
    else:
        segs = [(0.0, inp.length, build_section(inp.section, mat, resolve))]
    return BeamGeometry(inp.length, mat, segs, _web_holes(inp.web_holes), inp.align)


def section_at(inp: BeamGeometryInputs, x: float) -> SectionProperties:
    """Section properties at ``x`` along the span, net of the web openings there."""
    resolve = _resolver(inp)
    if not 0 <= x <= inp.length:
        raise ValueError(f"x must be between 0 and {inp.length:g} m (the span)")
    return build_geometry(inp, resolve(inp.material), resolve, uniform=True).properties_at(x)


def build_beam(inp: BeamAnalysisInputs) -> Beam:
    resolve = _resolver(inp)
    mat = resolve(inp.material)
    geo = build_geometry(inp, mat, resolve)
    b = Beam(mat, inp.length, geo.section(0.0) if geo is not None else build_section(inp.section, mat, resolve))
    b.geometry = geo
    b.set_end_conditions(support(inp.left_support), support(inp.right_support))
    for load in inp.loads:
        if load.x > inp.length or (load.x_end is not None and load.x_end > inp.length):
            raise ValueError(f"Load position beyond the span ({inp.length} m)")
        if load.kind == "point":
            b.add_load(PointLoad(load.value, load.x))
        elif load.kind == "udl":
            b.add_load(DistributedLoad(load.value, load.x, load.x_end))
        else:
            b.add_load(MomentLoad(load.value, load.x))
    return b


@register_tool("structural.beam_analysis", "Beam analysis", BeamAnalysisInputs,
               description="Determinacy check, then equilibrium or 2D FEM: reactions, deflection, shear, moment and stress.",
               reference="Closed-form beam tables (Roark; Gere & Goodno): PL³/3EI, 5wL⁴/384EI, wL²/8, wL²/12",
               tags=("beam", "FEM", "bending"), custom_page=True,
               charts=lambda inp, res: _charts.beam_charts(inp, res, *_chart_beam(inp)))
def beam_analysis_tool(inp: BeamAnalysisInputs) -> BeamAnalysisResult:
    return analyze_beam(build_beam(inp), theory=inp.theory, n_elem=inp.n_elem)


def _chart_beam(inp: BeamAnalysisInputs):
    b = build_beam(inp)
    return b.shape, b.geometry


# ---------------- beam design (section along the span, web openings) ----------------

class BeamDesignInputs(BeamGeometryInputs):
    x: float = Input(0.0, "m", "Position for the section property table", ge=0)


@dataclass
class BeamDesignResult(Result):
    mass_total: float = rfield("kg", "Total mass")
    depth_max: float = rfield("m", "Largest section depth")
    x: float = rfield("m", "Position of the property table")
    at_x: dict = rfield("", "Section properties at x, net of openings (fields as section_properties)",
                        default_factory=dict, summary=False)
    x_props: list = rfield("m", "x (section properties)", default_factory=list, summary=False)
    A_x: list = rfield("m^2", "Net geometric area", default_factory=list, summary=False)
    EI_x: list = rfield("N·m^2", "Bending stiffness E·I", default_factory=list, summary=False)
    y_neutral_x: list = rfield("m", "Neutral axis elevation", default_factory=list, summary=False)
    y_top_x: list = rfield("m", "Top edge elevation", default_factory=list, summary=False)
    y_bottom_x: list = rfield("m", "Bottom edge elevation", default_factory=list, summary=False)
    elevation: list = rfield("m", "Side outline polygons [[x, y], ...] per segment", default_factory=list,
                             summary=False)
    holes_outline: list = rfield("m", "Web opening polygons [[x, y], ...]", default_factory=list, summary=False)
    c_top: float = rfield("m", "Neutral axis to the top fibre at x", default=math.nan, summary=False)
    c_bottom: float = rfield("m", "Neutral axis to the bottom fibre at x", default=math.nan, summary=False)
    y_neutral: float = rfield("m", "Neutral axis at x above the section bottom", default=math.nan, summary=False)
    stress_parts: list = rfield("", "Section parts at x {name, material, n, y_min, y_max, f_t, f_c} (as "
                                "beam_analysis)", default_factory=list, summary=False)


def _design_net(inp: BeamDesignInputs):
    """Geometry and the net section at ``inp.x``."""
    resolve = _resolver(inp)
    if inp.x > inp.length:
        raise ValueError(f"x must be between 0 and {inp.length:g} m (the span)")
    geo = build_geometry(inp, resolve(inp.material), resolve, uniform=True)
    return geo, geo.net(inp.x)


@register_tool("structural.beam_design", "Beam design (section along the span)", BeamDesignInputs,
               description="Beam whose section varies along the span (segments, linear tapers) with web openings: "
                           "side view, area and bending stiffness along the span, mass and net section properties.",
               reference="Net section = gross section − openings (parallel-axis theorem, transformed section for "
                         "composite walls); Gere & Goodno, Mechanics of Materials",
               tags=("beam", "section", "openings", "taper"), custom_page=True,
               charts=lambda inp, res: _charts.beam_design_charts(res, _design_net(inp)[1]))
def beam_design_tool(inp: BeamDesignInputs) -> BeamDesignResult:
    geo, net = _design_net(inp)
    arr = geo.property_arrays()
    parts = [{"name": p["name"], "material": p["material"].name, "n": p["n"], "y_min": p["y_min"],
              "y_max": p["y_max"], "f_t": float(p["f_t"]), "f_c": float(p["f_c"])} for p in net.parts]
    return BeamDesignResult(depth_max=geo.H_max, x=inp.x, at_x=geo.properties_at(inp.x).to_dict(),
                            c_top=float(net.height - net.y_n), c_bottom=float(net.y_n), y_neutral=float(net.y_n),
                            stress_parts=parts, **arr)


# ---------------- torsion ----------------

class TorqueLoadInput(BaseModel):
    x: float = Input(1.0, "m", "Position from the left end", ge=0)
    T: float = Input(200.0, "N·m", "Point torque (about +x1)")


@dataclass
class TorsionResult(Result):
    twist: float = rfield("rad", "Twist at position")
    twist_deg: float = rfield("deg", "Twist at position")
    twist_saint_venant: float = rfield("rad", "Twist if warping were free (Saint-Venant)")
    max_shear_stress: float = rfield("Pa", "Max shear stress if all torque were Saint-Venant (max |T|/W_T)")
    alpha: float = rfield("", "Warping parameter α (0 = full warping, large = Saint-Venant)", default=math.nan)
    saint_venant_share: float = rfield("", "Torque share carried by Saint-Venant shear at the support", default=math.nan)
    mode: str = rfield("", "Warping (free or restrained)", default="restrained")
    J_T: float = rfield("m^4", "Torsion constant J_T", default=math.nan)
    W_T: float = rfield("m^3", "Torsional section modulus W_T", default=math.nan)
    C_T: float = rfield("m^6", "Warping constant C_T", default=0.0)
    omega_max: float = rfield("m^2", "Max |ω| (principal sectorial coordinate)", default=math.nan)
    mu: float = rfield("", "Load parameter μ = T L³/(E C_T), T = max |T(x)|", default=math.nan)
    twist_rate_sv: float = rfield("rad/m", "Saint-Venant ϑ' = T/(G J_T), T = max |T(x)|", default=math.nan)
    theta_max: float = rfield("rad", "Twist of largest magnitude", default=math.nan)
    x_theta_max: float = rfield("m", "Position of the largest twist", default=math.nan)
    M_sv_max: float = rfield("N·m", "Max |M_SV| (Saint-Venant torque)", default=math.nan)
    M_b_max: float = rfield("N·m", "Max |M_B| (warping torque)", default=0.0)
    B_max: float = rfield("N·m^2", "Max |bimoment B|", default=0.0)
    sigma_w_max: float = rfield("Pa", "Max |warping normal stress σ_ω| = B ω_max/C_T", default=0.0)
    tau_sv_max: float = rfield("Pa", "Max Saint-Venant shear stress |M_SV|/W_T", default=math.nan)
    T_left: float = rfield("N·m", "Internal torque at x = 0+", default=math.nan)
    T_right: float = rfield("N·m", "Internal torque at x = L−", default=math.nan)
    note: str = rfield("", "Note", default="")
    x: list = rfield("m", "Positions x (point-torque positions twice: left and right value)",
                     default_factory=list, summary=False)
    theta: list = rfield("rad", "Twist ϑ(x)", default_factory=list, summary=False)
    theta_sv: list = rfield("rad", "Twist with free warping (Saint-Venant only)", default_factory=list, summary=False)
    dtheta: list = rfield("rad/m", "Rate of twist ϑ'(x)", default_factory=list, summary=False)
    M_sv: list = rfield("N·m", "Saint-Venant torque M_SV = G J_T ϑ'", default_factory=list, summary=False)
    M_b: list = rfield("N·m", "Warping torque M_B = −E C_T ϑ'''", default_factory=list, summary=False)
    T_total: list = rfield("N·m", "Internal torque T = M_SV + M_B", default_factory=list, summary=False)
    bimoment: list = rfield("N·m^2", "Bimoment B = −E C_T ϑ''", default_factory=list, summary=False)
    sigma_w: list = rfield("Pa", "Warping normal stress B ω_max/C_T", default_factory=list, summary=False)
    tau_sv: list = rfield("Pa", "Saint-Venant shear stress |M_SV|/W_T", default_factory=list, summary=False)
    steps: list = rfield("", "Formulary steps", default_factory=list, summary=False)


class TorsionInputs(BaseModel):
    section: SectionInputs = Field(default_factory=SectionInputs)
    material: str = Input("Steel", "", "Material", json_schema_extra={"choices": "materials:metal"})
    custom_material: CustomMaterialInput = Field(default_factory=CustomMaterialInput)  # legacy single "Custom"
    custom_materials: list[CustomMaterialInput] = _custom_materials_field()
    length: float = Input(1.0, "m", "Member length", gt=0)
    torque: float = Input(200.0, "N·m", "Torque at x = L (used when no point torques are listed)")
    position: float = Input(1.0, "m", "Position of interest from the left end", ge=0)
    mode: Literal["free", "restrained"] = Input("restrained", "", "Warping: free (Saint-Venant) or restrained")
    section_source: Literal["library", "drawn"] = Input("library", "", "Section from the library or drawn")
    nodes: list[NodeInput] = Field(default_factory=_channel_nodes)
    walls: list[WallInput] = Field(default_factory=_channel_walls)
    eta3: float = Input(1.0, "", "η3 for a drawn open section (J_T = η3/3 Σ h³ l)", gt=0)
    left_support: Literal["fixed", "fork", "free"] = Input("fixed", "", "Left end (x = 0)")
    right_support: Literal["fixed", "fork", "free"] = Input("free", "", "Right end (x = L)")
    loads: list[TorqueLoadInput] = Field(default_factory=list)
    m_t: float = Input(0.0, "N·m/m", "Uniform distributed torque m_t (whole span)")
    Q2: float = Input(0.0, "N", "Free warping: transverse force Q2 (+x2) at x = L")
    Q3: float = Input(0.0, "N", "Free warping: transverse force Q3 (+x3, down) at x = L")
    e2: float = Input(0.0, "m", "Free warping: shear centre x2 minus load line x2")
    e3: float = Input(0.0, "m", "Free warping: shear centre x3 minus load line x3")
    migrate_custom = model_validator(mode="after")(_legacy_custom)


def torsion_section(inp: TorsionInputs, G: float) -> dict:
    """J_T, W_T, C_T, ω_max (+ extra steps, note) of the library or drawn section (drawn walls use ``G``)."""
    if inp.section_source == "library":
        resolve = _resolver(inp)
        sec = build_section(inp.section, resolve(inp.material), resolve)
        out = {"J_T": sec.J_torsion, "W_T": sec.W_torsion, "C_T": sec.C_torsion, "omega_max": sec.omega_max,
               "steps": [], "note": ""}
        if isinstance(sec, RectangularTube):
            tw = sec.thick_wall_torsion()
            out["steps"] = [{"label": "J_TB (Bredt, mid-line box)", "value": tw["J_TB"], "unit": "m^4"},
                            {"label": "Σ J_Ti (walls as solid rectangles, η1)", "value": sum(tw["J_walls"]),
                             "unit": "m^4"},
                            {"label": "Bredt share T_B/T = J_TB/J_T", "value": tw["share_B"], "unit": ""}]
        return out
    nodes = [(n.x2, n.x3) for n in inp.nodes]
    walls = [(w.i, w.j, w.h, G) for w in inp.walls]
    sf = shear_flow(nodes, walls, Q2=0.0, Q3=0.0, Mt=1.0)
    if sf.n_cells:
        steps = [{"label": f"A_cell {k}", "value": a, "unit": "m^2"} for k, a in enumerate(sf.A_cell)]
        return {"J_T": sf.J_T, "W_T": 1 / sf.tau_max, "C_T": 0.0, "omega_max": math.nan, "steps": steps,
                "note": "Closed drawn section: J_T from Bredt (multi-cell), C_T taken as 0. "}
    sw = sectorial(nodes, walls)
    h = np.array([w.h for w in inp.walls])
    P = np.array(nodes)
    l = np.hypot(*(P[[w.j for w in inp.walls]] - P[[w.i for w in inp.walls]]).T)
    J_T = inp.eta3 / 3 * float(np.sum(h**3 * l))
    return {"J_T": J_T, "W_T": J_T / float(h.max()), "C_T": sw.C_T, "omega_max": sw.omega_max,
            "steps": [{"label": "Shear centre x2 (pole of ω)", "value": sw.x2_SC, "unit": "m"},
                      {"label": "Shear centre x3 (pole of ω)", "value": sw.x3_SC, "unit": "m"}], "note": ""}


def _torsion_chart_section(inp: TorsionInputs):
    if inp.section_source == "library":
        resolve = _resolver(inp)
        return build_section(inp.section, resolve(inp.material), resolve)
    nodes = [(n.x2, n.x3) for n in inp.nodes]
    sf = shear_flow(nodes, [(w.i, w.j, w.h) for w in inp.walls], Q2=0.0, Q3=0.0)
    return {"nodes": nodes, "walls": [(w.i, w.j) for w in inp.walls], "SC": (sf.x2_SC, sf.x3_SC)}


@register_tool("structural.torsion", "Torsion (free and restrained warping)", TorsionInputs,
               description="Twist, Saint-Venant and warping torque, bimoment and stresses of a member under point "
                           "and distributed torques, with fixed, fork or free ends.",
               reference="RWTH OLS formulary §3: Saint-Venant ϑ' = T/(G J_T), τ = T/W_T; warping torsion "
                         "E C_T ϑ'''' − G J_T ϑ'' = m_t, T = M_SV + M_B, σ_ω = B ω/C_T",
               tags=("torsion", "warping", "bimoment"), custom_page=True,
               charts=lambda inp, res: _charts.torsion_charts(res, _torsion_chart_section(inp)))
def torsion_tool(inp: TorsionInputs) -> TorsionResult:
    """
    Free warping (mode "free"): Saint-Venant only, G J_T ϑ'' = −m_t with the same supports. Restrained warping:
    E C_T ϑ'''' − G J_T ϑ'' = m_t (falls back to Saint-Venant when C_T = 0). Point torques ``loads``, or the
    legacy ``torque`` at x = L when the list is empty. In free mode a transverse force (Q2, Q3) at x = L whose
    load line is offset from the shear centre adds T = Q2 e3 − Q3 e2 at x = L (e = shear centre − load line).
    """
    L = inp.length
    if inp.position > L:
        raise ValueError(f"Position must be between 0 and {L} m")
    mat = _resolver(inp)(inp.material)
    G, E = mat.G, mat.E
    sec = torsion_section(inp, G)
    J_T, W_T, C_T, om = sec["J_T"], sec["W_T"], sec["C_T"], sec["omega_max"]
    GJ, EC = G * J_T, E * C_T
    loads = [(ld.x, ld.T) for ld in inp.loads] or [(L, inp.torque)]
    note = sec["note"]
    if inp.mode == "free" and (inp.Q2 * inp.e3 - inp.Q3 * inp.e2):
        loads.append((L, inp.Q2 * inp.e3 - inp.Q3 * inp.e2))
    restrained = inp.mode == "restrained" and EC > 0
    if inp.mode == "restrained" and not EC > 0:
        note += "C_T = 0 (closed or solid section): warping restraint has no effect, solved as free warping."
    args = dict(left=inp.left_support, right=inp.right_support, point_torques=loads, m_t=inp.m_t)
    sv = solve_torsion(L, GJ, 0.0, **args)
    sol = solve_torsion(L, GJ, EC, **args) if restrained else sv

    T = sol.T
    k_T = int(np.argmax(np.abs(T)))
    T_ref = float(T[k_T])
    alpha = math.sqrt(GJ * L**2 / EC) if EC > 0 else math.nan
    mu = T_ref * L**3 / EC if EC > 0 else math.nan
    if restrained:
        end = 0 if inp.left_support != "free" else -1
        share = float(sol.M_sv[end] / T[end]) if abs(T[end]) > 1e-12 * max(abs(T_ref), 1e-300) else math.nan
        sigma_w = sol.B * om / C_T
    else:
        share = 1.0
        sigma_w = np.zeros_like(T)
    tau_sv = np.abs(sol.M_sv) / W_T
    k_th = int(np.argmax(np.abs(sol.theta)))
    theta = sol.at(inp.position)["theta"]
    sw_max = float(np.max(np.abs(sigma_w))) if np.all(np.isfinite(sigma_w)) else math.nan
    res = TorsionResult(
        twist=theta, twist_deg=math.degrees(theta), twist_saint_venant=sv.at(inp.position)["theta"],
        max_shear_stress=abs(T_ref) / W_T, alpha=alpha, saint_venant_share=share, mode=inp.mode,
        J_T=J_T, W_T=W_T, C_T=C_T, omega_max=om, mu=mu, twist_rate_sv=T_ref / GJ,
        theta_max=float(sol.theta[k_th]), x_theta_max=float(sol.x[k_th]),
        M_sv_max=float(np.max(np.abs(sol.M_sv))), M_b_max=float(np.max(np.abs(sol.M_b))),
        B_max=float(np.max(np.abs(sol.B))), sigma_w_max=sw_max, tau_sv_max=float(np.max(tau_sv)),
        T_left=float(T[0]), T_right=float(T[-1]), note=note.strip(),
        x=sol.x.tolist(), theta=sol.theta.tolist(), theta_sv=sv.theta.tolist(), dtheta=sol.dtheta.tolist(),
        M_sv=sol.M_sv.tolist(), M_b=sol.M_b.tolist(), T_total=T.tolist(), bimoment=sol.B.tolist(),
        sigma_w=sigma_w.tolist(), tau_sv=tau_sv.tolist(),
    )
    steps = [("J_T (torsion constant)", J_T, "m^4"), ("W_T (torsional section modulus)", W_T, "m^3")]
    steps += [(st["label"], st["value"], st["unit"]) for st in sec["steps"]]
    steps += [("C_T (warping constant)", C_T, "m^6"), ("ω_max (principal sectorial coordinate)", om, "m^2"),
              ("α = L √(G J_T/(E C_T))", alpha, ""), ("μ = T L³/(E C_T)", mu, ""),
              ("ϑ' = T/(G J_T) (Saint-Venant)", res.twist_rate_sv, "rad/m"),
              ("T(0+)", res.T_left, "N·m"), ("T(L−)", res.T_right, "N·m"),
              ("ϑ at position", theta, "rad"), ("ϑ_max", res.theta_max, "rad"),
              ("max |M_SV|", res.M_sv_max, "N·m"), ("max |M_B|", res.M_b_max, "N·m"),
              ("max |B|", res.B_max, "N·m^2"), ("max |σ_ω| = B ω_max/C_T", sw_max, "Pa"),
              ("max τ_SV = |M_SV|/W_T", res.tau_sv_max, "Pa")]
    res.steps = [{"label": lb, "value": float(v), "unit": u} for lb, v, u in steps]
    return res


# ---------------- pole plan (kinematic movability) ----------------

@register_tool("structural.pole_plan", "Pole plan (kinematic movability)", PolePlanInputs,
               description="Counting criterion and pole plan (Polplan) of a planar system of rigid bodies, "
                           "checked against an exact small-displacement analysis.",
               reference="Pole rules of rigid-body kinematics (main-pole and relative-pole theorems); counting criterion U = (A + z) - 3k",
               tags=("kinematics", "pole plan", "mechanism", "stability"), custom_page=True)
def pole_plan_tool(inp: PolePlanInputs) -> PolePlanResult:
    return analyze_pole_plan(inp)


# ---------------- thin-walled shear flow ----------------

class ShearFlowInputs(BaseModel):
    source: Literal["drawn", "beam"] = Input("drawn", "", "Section source: drawn walls or the beam design at x")
    nodes: list[NodeInput] = Field(default_factory=_channel_nodes)
    walls: list[WallInput] = Field(default_factory=_channel_walls)
    # Plain default (not default_factory) so the JSON schema carries it
    beam: BeamGeometryInputs = Field(default=BeamGeometryInputs(),
                                     description="Beam design whose section at x is analysed (source = beam)")
    x: float = Input(0.0, "m", "Position along the beam (source = beam)", ge=0)
    Q2: float = Input(0.0, "N", "Shear force Q2 (+x2)")
    Q3: float = Input(1000.0, "N", "Shear force Q3 (+x3, down)")
    load_at_shear_centre: bool = Input(True, "", "Load acts through the shear centre")
    a2: float = Input(0.0, "m", "Load line x2 (if not through the shear centre)")
    a3: float = Input(0.0, "m", "Load line x3 (if not through the shear centre)")
    Mt: float = Input(0.0, "N·m", "Torque M_t (about +x1, from x2 towards x3)")


@register_tool("structural.shear_flow", "Shear flow (thin-walled)", ShearFlowInputs,
               description="Shear flow t(s) and shear centre of open, branched, closed and multi-cell thin-walled sections.",
               reference="RWTH OLS formulary §2: t' = −Q3 S2/J22 (cut open), t0 from ϑ' = 0, Bredt M_t = 2 A t",
               tags=("section", "shear flow", "shear centre", "thin-walled"), custom_page=True)
def shear_flow_tool(inp: ShearFlowInputs) -> ShearFlowResult:
    if inp.source == "beam":
        nodes, walls = beam_centreline(inp.beam, inp.x)
    else:
        nodes, walls = [(n.x2, n.x3) for n in inp.nodes], [(w.i, w.j, w.h, w.G) for w in inp.walls]
    return shear_flow(nodes, walls, Q2=inp.Q2, Q3=inp.Q3, Mt=inp.Mt,
                      load_point=None if inp.load_at_shear_centre else (inp.a2, inp.a3))


def beam_centreline(beam: BeamGeometryInputs, x: float):
    """
    Thin-walled centreline model (nodes, walls [(i, j, h, G)]) of the beam's section at ``x``: the segment's
    section there (linear taper interpolated), G from the beam material (or a custom wall's own material).
    """
    if not 0 <= x <= beam.length:
        raise ValueError(f"x = {x:g} m lies outside the beam (0 … {beam.length:g} m)")
    resolve = _resolver(beam)
    mat = resolve(beam.material)
    geo = build_geometry(beam, mat, resolve, uniform=True)
    if any(h.chord(x) > 0 for h in geo.holes):
        raise ValueError(f"x = {x:g} m lies in a web opening; pick a position outside the openings")
    sec = geo.section(x)
    model = centreline(sec, mat.G)
    if model is None:
        label = SHAPE_LABELS.get(type(sec).__name__.lower(), sec.name)
        raise ValueError(f"Shear flow needs a thin-walled section; the section at x = {x:g} m is a {label} (solid)")
    return model
