"""Drawn thin-walled section (shape "thin_walled"): strip properties, torsion and shear centre, tools."""
import json
import math

import pytest

from engtoolkit import run
from engtoolkit.core.registry import get_tool
from engtoolkit.materials import get_material
from engtoolkit.structural.sections import IBeam, Rectangle, ThinWalledSection
from engtoolkit.structural.tools import SectionInputs, TorsionInputs, torsion_section

CHANNEL_NODES = [(0.05, 0.0), (0.0, 0.0), (0.0, 0.1), (0.05, 0.1)]
CHANNEL_WALLS = [(0, 1, 0.002), (1, 2, 0.002), (2, 3, 0.002)]
BOX_NODES = [(0.0, 0.0), (0.1, 0.0), (0.1, 0.1), (0.0, 0.1)]
BOX_WALLS = [(0, 1, 0.002), (1, 2, 0.002), (2, 3, 0.002), (3, 0, 0.002)]


def test_single_wall_equals_rectangle():
    l, h = 0.2, 0.01
    s = ThinWalledSection([(0.0, 0.0), (l, 0.0)], [(0, 1, h)])
    r = Rectangle(l, h)
    for name in ["area", "Iyy", "Izz", "Iyz", "width", "height", "CoG_y", "CoG_z", "c_top", "c_bottom"]:
        assert getattr(s, name) == pytest.approx(getattr(r, name), rel=1e-12, abs=1e-15), name
    assert s.J_torsion == pytest.approx(l * h**3 / 3)  # thin-walled theory (Rectangle uses η, within ~3 %)
    assert s.J_torsion == pytest.approx(r.J_torsion, rel=0.05)
    assert s.C_torsion == 0.0 and s.omega_max == 0.0
    assert (s.CoS_z, s.CoS_y) == pytest.approx((s.CoG_z, s.CoG_y))


def test_vertical_wall_strip_rotated():
    s = ThinWalledSection([(0.0, 0.0), (0.0, 0.2)], [(0, 1, 0.01)])
    r = Rectangle(0.01, 0.2)
    assert (s.Iyy, s.Izz, s.width, s.height) == pytest.approx((r.Iyy, r.Izz, r.width, r.height))


def test_i_section_from_three_walls_close_to_ibeam():
    fw, ft, wh, tw = 0.1, 0.0085, 0.183, 0.0056  # ~IPE 200
    d = wh + ft  # distance between flange mid-lines
    nodes = [(0.0, 0.0), (fw / 2, 0.0), (fw, 0.0), (0.0, d), (fw / 2, d), (fw, d)]
    walls = [(0, 1, ft), (1, 2, ft), (3, 4, ft), (4, 5, ft), (1, 4, tw)]
    s, ib = ThinWalledSection(nodes, walls), IBeam(fw, ft, wh, tw)
    # The web strip runs between the flange mid-lines, so 2 x (ft/2 x tw) overlaps the flanges at the joints;
    # that material sits far from the neutral axis: +1 % area, +2.3 % Iyy for this IPE-like section
    assert s.area == pytest.approx(ib.area, rel=0.02)
    assert s.Iyy == pytest.approx(ib.Iyy, rel=0.03)
    assert s.Izz == pytest.approx(ib.Izz, rel=0.02)
    assert (s.height, s.width) == pytest.approx((ib.height, ib.width))
    assert s.Iyz == pytest.approx(0.0, abs=1e-12 * s.Iyy)
    assert (s.CoS_z, s.CoS_y) == pytest.approx((s.CoG_z, s.CoG_y), abs=1e-9)  # doubly symmetric
    assert s.C_torsion == pytest.approx(ib.C_torsion, rel=0.03)
    assert s.J_torsion == pytest.approx((2 * fw * ft**3 + d * tw**3) / 3)


def test_default_channel_shear_centre_and_shear_flow_tab():
    s = ThinWalledSection(CHANNEL_NODES, CHANNEL_WALLS)
    b, h, t = 0.05, 0.1, 0.002
    e = 3 * b**2 * t / (6 * b * t + h * t)
    z_web = t / 2  # web mid-line in the class frame (bounding box starts at the web's outer face)
    assert s.CoS_z == pytest.approx(z_web - e, rel=0.02)  # shear centre outside, behind the web
    assert s.CoS_y == pytest.approx(s.CoG_y)
    sf = run("structural.shear_flow", {})  # same default channel
    assert s.CoS_z == pytest.approx(sf.x2_SC + t / 2, rel=1e-9)
    assert s.CoS_y == pytest.approx(-sf.x3_SC + (h + t / 2), rel=1e-9)
    assert s.J_torsion == pytest.approx((2 * b + h) * t**3 / 3)
    assert s.C_torsion > 0 and s.midline() is not None and math.isfinite(s.omega_max)
    # Product of inertia sign as for the angle: zero here (channel symmetric about the horizontal axis)
    assert abs(s.Iyz) < 1e-12 * s.Iyy


def test_closed_box_bredt_and_drawn_torsion_source():
    s = ThinWalledSection(BOX_NODES, BOX_WALLS)
    Am, ds_h = 0.1 * 0.1, 0.4 / 0.002
    assert s.J_torsion == pytest.approx(4 * Am**2 / ds_h, rel=1e-9)
    assert s.C_torsion == 0.0 and s.midline() is None and math.isnan(s.omega_max)
    inp = TorsionInputs(section_source="drawn", nodes=[{"x2": x2, "x3": x3} for x2, x3 in BOX_NODES],
                        walls=[{"i": i, "j": j, "h": h} for i, j, h in BOX_WALLS])
    ref = torsion_section(inp, get_material("Steel").G)
    assert s.J_torsion == pytest.approx(ref["J_T"], rel=1e-9)
    assert s.W_torsion == pytest.approx(ref["W_T"], rel=1e-9)
    assert (s.CoS_z, s.CoS_y) == pytest.approx((s.CoG_z, s.CoG_y), abs=1e-9)


def test_outline_parts():
    out = ThinWalledSection(CHANNEL_NODES, CHANNEL_WALLS).outline()
    assert len(out["outer"]) == 4 and out["holes"] == [] and len(out["parts"]) == 2


def test_section_inputs_defaults_in_schema():
    props = SectionInputs.model_json_schema()["properties"]
    assert len(props["nodes"]["default"]) == 4 and len(props["walls"]["default"]) == 3


def test_invalid_walls():
    with pytest.raises(ValueError, match="not connected"):
        ThinWalledSection([(0, 0), (1, 0), (0, 1), (1, 1)], [(0, 1, 0.01), (2, 3, 0.01)])
    with pytest.raises(ValueError, match="out of range"):
        ThinWalledSection([(0, 0), (1, 0)], [(0, 5, 0.01)])
    with pytest.raises(ValueError, match="zero length"):
        ThinWalledSection([(0, 0), (0, 0)], [(0, 1, 0.01)])


# ---------------- tools ----------------

def test_tool_section_properties_thin_walled():
    tool = get_tool("structural.section_properties")
    inp = tool.parse({"shape": "thin_walled"})
    res = tool.func(inp)
    assert res.designation == "Custom cross section"
    assert res.J_torsion == pytest.approx(0.2 * 0.002**3 / 3)
    json.dumps([c.to_dict() for c in tool.make_charts(inp, res)], allow_nan=False)


def test_tool_torsion_library_thin_walled():
    r = run("structural.torsion", {"section": {"shape": "thin_walled"}, "section_source": "library"})
    s = ThinWalledSection(CHANNEL_NODES, CHANNEL_WALLS)
    assert r.J_T == pytest.approx(s.J_torsion) and r.C_T == pytest.approx(s.C_torsion)
    assert math.isfinite(r.twist) and r.C_T > 0
    tool = get_tool("structural.torsion")
    inp = tool.parse({"section": {"shape": "thin_walled"}})
    json.dumps([c.to_dict() for c in tool.make_charts(inp, tool.func(inp))], allow_nan=False)
    with pytest.raises(ValueError):
        run("structural.torsion", {"section": {"shape": "custom"}})


def test_tool_beam_analysis_thin_walled():
    tool = get_tool("structural.beam_analysis")
    for theory in ["EB", "TB"]:
        inp = tool.parse({"section": {"shape": "thin_walled"}, "theory": theory})
        res = tool.func(inp)
        assert math.isfinite(res.max_deflection)
        charts = tool.make_charts(inp, res)
        json.dumps([c.to_dict() for c in charts], allow_nan=False)
        section = next(c for c in charts if c.id == "section")
        assert len(section.shapes) == 3 and not any(sh.hole for sh in section.shapes)
