"""User-drawn polygon sections (shape "custom") and the user-defined "Custom" material."""
import json
import math

import pytest

from engtoolkit import run
from engtoolkit.core.registry import get_tool
from engtoolkit.materials import get_material
from engtoolkit.structural.sections import LBeam, PolygonSection, Rectangle, RectangularTube

ANGLE = [(0, 0), (0.1, 0), (0.1, 0.01), (0.01, 0.01), (0.01, 0.1), (0, 0.1)]


def _same(a, b, names=("area", "Iyy", "Izz", "Iyz", "CoG_y", "CoG_z", "height", "width")):
    for name in names:
        assert getattr(a, name) == pytest.approx(getattr(b, name), rel=1e-9, abs=1e-15), name


def test_polygon_rectangle_matches_rectangle():
    # Offset from the origin: the bounding-box frame must still start at (0, 0)
    poly = PolygonSection([(1, 2), (1.1, 2), (1.1, 2.2), (1, 2.2)])
    _same(poly, Rectangle(0.1, 0.2))
    assert poly.outline()["outer"][0] == pytest.approx((0, 0))


def test_polygon_angle_matches_lbeam():
    poly = PolygonSection(ANGLE)
    _same(poly, LBeam(0.1, 0.01))
    assert poly.Iyz < 0  # corner bottom-left, same sign as LBeam


def test_polygon_with_hole_matches_tube():
    outer = [(0, 0), (0.1, 0), (0.1, 0.1), (0, 0.1)]
    hole = [(0.01, 0.01), (0.09, 0.01), (0.09, 0.09), (0.01, 0.09)]
    poly = PolygonSection(outer, [hole])
    _same(poly, RectangularTube(0.1, 0.1, 0.01), ("area", "Iyy", "Izz", "CoG_y", "CoG_z"))
    assert poly.outline()["holes"][0] == hole


def test_polygon_winding_does_not_matter():
    outer = [(0, 0), (0.1, 0), (0.1, 0.1), (0, 0.1)]
    hole = [(0.01, 0.01), (0.09, 0.01), (0.09, 0.09), (0.01, 0.09)]
    _same(PolygonSection(ANGLE[::-1]), PolygonSection(ANGLE))
    _same(PolygonSection(outer[::-1], [hole]), PolygonSection(outer, [hole[::-1]]))


def test_polygon_properties_basic_only():
    p = PolygonSection(ANGLE).properties()
    assert p.designation == "Drawn polygon"
    assert math.isnan(p.J_torsion) and math.isnan(p.W_torsion) and math.isnan(p.CoS_y)
    assert p.W_el_y == pytest.approx(LBeam(0.1, 0.01).W_el_y)


@pytest.mark.parametrize("outer, holes", [
    ([(0, 0), (1, 0)], []),                                              # 2 points
    ([(0, 0), (1, 0), (2, 0)], []),                                      # zero area
    ([(0, 0), (1, 1), (1, 0), (0, 1)], []),                              # bow-tie
    ([(0, 0), (1, 0), (1, 1), (0, 1)], [[(2, 2), (3, 2), (3, 3)]]),      # hole outside
    ([(0, 0), (1, 0), (1, 1), (0, 1)], [[(0.5, 0.5), (1.5, 0.5), (0.5, 0.7)]]),  # hole crosses the edge
    ([(0, 0), (1, 0), (1, 1), (0, 1)], [[(0.1, 0.1), (0.2, 0.1)]]),      # hole with 2 points
    ([(0, 0), (1, 0), (1, 1), (0, 1)], [[(0.1, 0.1), (0.6, 0.1), (0.6, 0.6), (0.1, 0.6)],
                                        [(0.4, 0.4), (0.9, 0.4), (0.9, 0.9), (0.4, 0.9)]]),  # holes overlap
])
def test_polygon_invalid_inputs(outer, holes):
    with pytest.raises(ValueError):
        PolygonSection(outer, holes)


# ---------------- tools ----------------

def test_tool_section_properties_custom_shape_and_material():
    r = run("structural.section_properties", {"shape": "custom", "material": "Custom",
                                              "custom_material": {"rho": 2700}})
    area = LBeam(0.1, 0.01).area  # default points = 100 x 100 x 10 angle
    assert r.area == pytest.approx(area)
    assert r.mass_per_m == pytest.approx(area * 2700)
    assert r.designation == "Drawn polygon"
    # NaN torsion results serialise like other NaN results; the charts (with the hole) are valid JSON
    pts = [{"z": z, "y": y} for z, y in [(0, 0), (0.1, 0), (0.1, 0.1), (0, 0.1)]]
    hole = [{"z": z, "y": y} for z, y in [(0.01, 0.01), (0.09, 0.01), (0.09, 0.09), (0.01, 0.09)]]
    tool = get_tool("structural.section_properties")
    inp = tool.parse({"shape": "custom", "points": pts, "holes": [hole]})
    res = tool.func(inp)
    json.dumps(res.to_dict())  # NaN stays NaN, as for omega_max of closed sections
    charts = tool.make_charts(inp, res)
    json.dumps([c.to_dict() for c in charts], allow_nan=False)


def test_tool_beam_analysis_custom_section_and_material():
    pts = [{"z": z, "y": y} for z, y in [(0, 0), (0.1, 0), (0.1, 0.2), (0, 0.2)]]
    loads = [{"kind": "point", "value": 10e3, "x": 2.0}]
    E = 70e9
    custom = run("structural.beam_analysis", {"section": {"shape": "custom", "points": pts}, "material": "Custom",
                                              "custom_material": {"E": E}, "loads": loads})
    ref = run("structural.beam_analysis", {"section": {"shape": "rectangle", "width": 0.1, "height": 0.2},
                                           "loads": loads})
    E_ref = get_material("Steel").E
    assert custom.max_deflection == pytest.approx(ref.max_deflection * E_ref / E, rel=1e-9)
    assert custom.max_deflection == pytest.approx(10e3 * 8 / (3 * E * 0.1 * 0.2**3 / 12), rel=2e-3)
    tool = get_tool("structural.beam_analysis")
    inp = tool.parse({"section": {"shape": "custom"}, "theory": "TB", "material": "Custom"})
    res = tool.func(inp)
    json.dumps(res.to_dict())  # NaN stays NaN, as for omega_max of closed sections
    json.dumps([c.to_dict() for c in tool.make_charts(inp, res)], allow_nan=False)


def test_tool_torsion_custom_material_and_polygon():
    r = run("structural.torsion", {"section": {"shape": "circle", "radius": 0.02}, "torque": 100.0,
                                   "material": "Custom", "custom_material": {"E": 70e9, "nu": 0.25}})
    G = 70e9 / (2 * 1.25)
    assert r.twist == pytest.approx(100 / (G * math.pi * 0.02**4 / 2))
    with pytest.raises(ValueError, match="no torsion constant"):
        run("structural.torsion", {"section": {"shape": "custom"}})
