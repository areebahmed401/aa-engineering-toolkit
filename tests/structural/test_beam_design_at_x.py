"""structural.beam_design at a position x: net section properties, neutral axis, stress parts and the drawn
section at x (segments, tapers, web openings)."""
import json

import pytest

from engtoolkit import run
from engtoolkit.core.registry import get_tool

B = 0.1


def _rect(h, b=B):
    return {"shape": "rectangle", "width": b, "height": h}


TWO_SEGMENTS = {"length": 2.0, "span_sections": [{"x_start": 0, "x_end": 1, "start": _rect(0.3)},
                                                 {"x_start": 1, "x_end": 2, "start": _rect(0.2)}]}


def _design(payload):
    tool = get_tool("structural.beam_design")
    inp = tool.parse(payload)
    res = tool.func(inp)
    charts = {c.id: c for c in tool.make_charts(inp, res)}
    json.dumps([c.to_dict() for c in charts.values()], allow_nan=False)
    return res, charts


def _outline_height(chart):
    ys = [p[1] for s in chart.shapes if not s.hole for p in s.points]
    return max(ys) - min(ys)


def test_circular_hole_centre_net_values():
    H, d = 0.2, 0.08
    r, charts = _design({"section": _rect(H), "x": 1.0,
                         "web_holes": [{"kind": "circle", "x": 1.0, "y": H / 2, "diameter": d}]})
    assert r.at_x["area"] == pytest.approx(B * (H - d), rel=1e-12)
    assert r.at_x["Iyy"] == pytest.approx(B * H**3 / 12 - B * d**3 / 12, rel=1e-12)
    assert r.y_neutral == pytest.approx(H / 2) and r.c_bottom == pytest.approx(H / 2)
    assert r.c_top + r.c_bottom == pytest.approx(H)
    chart = charts["section_at_x"]
    solids = [s for s in chart.shapes if not s.hole]
    assert len(solids) == 2  # the opening cuts the rectangle into two bands
    assert _outline_height(chart) == pytest.approx(H)
    gap = sorted({p[1] for s in solids for p in s.points})
    assert H / 2 - d / 2 in [pytest.approx(v) for v in gap] and H / 2 + d / 2 in [pytest.approx(v) for v in gap]


def test_taper_interpolates_dims():
    r, charts = _design({"length": 2.0, "x": 0.5, "span_sections": [
        {"x_start": 0, "x_end": 2, "start": _rect(0.3), "end": _rect(0.2)}]})
    h = 0.275
    assert r.at_x["height"] == pytest.approx(h)
    assert r.at_x["area"] == pytest.approx(B * h)
    assert r.c_top + r.c_bottom == pytest.approx(h)
    assert _outline_height(charts["section_at_x"]) == pytest.approx(h)


@pytest.mark.parametrize("x, h", [(0.5, 0.3), (1.5, 0.2)])
def test_each_segment_returns_its_section(x, h):
    r, charts = _design({**TWO_SEGMENTS, "x": x})
    assert r.at_x["area"] == pytest.approx(B * h)
    assert r.at_x["Iyy"] == pytest.approx(B * h**3 / 12)
    assert r.c_top + r.c_bottom == pytest.approx(h)
    assert r.c_top == pytest.approx(h / 2)
    assert r.stress_parts and r.stress_parts[0]["y_max"] == pytest.approx(h)
    assert _outline_height(charts["section_at_x"]) == pytest.approx(h)
    assert {"section_at_x", "elevation", "stiffness", "area"} <= set(charts)


def test_stress_parts_match_beam_analysis_format():
    r, _ = _design({**TWO_SEGMENTS, "x": 0.5})
    a = run("structural.beam_analysis", {**TWO_SEGMENTS, "loads": [{"kind": "point", "value": 1e3, "x": 0.5}]})
    assert set(r.stress_parts[0]) == set(a.stress_parts[0])
    assert r.stress_parts[0]["material"] == a.stress_parts[0]["material"]


def test_constant_beam_at_x_equals_section_properties():
    sec = {"shape": "i_beam", "width": 0.12, "thickness": 0.012, "height": 0.25, "web_thickness": 0.007}
    gross = run("structural.section_properties", sec)
    r, charts = _design({"section": sec, "x": 1.3})
    assert r.at_x == gross.to_dict()
    assert r.c_bottom == pytest.approx(gross.CoG_y) and r.c_top + r.c_bottom == pytest.approx(gross.height)
    assert _outline_height(charts["section_at_x"]) == pytest.approx(gross.height)
    assert [s.name for s in charts["section_at_x"].series] == ["Centroid", "Shear centre"]
