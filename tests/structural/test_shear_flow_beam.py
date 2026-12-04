"""structural.shear_flow with the section taken from a beam design at x (source = "beam")."""
import pytest

from engtoolkit import run
from engtoolkit.materials import get_material
from engtoolkit.structural.centreline import centreline
from engtoolkit.structural.thin_walled import shear_flow
from engtoolkit.structural.tools import SectionInputs, build_section

FLANGED = dict(width=0.2, height=0.4, thickness=0.01, web_thickness=0.01)
THIN = {
    "i_beam": FLANGED, "c_beam": FLANGED, "t_beam": FLANGED, "z_beam": FLANGED,
    "l_beam": dict(width=0.2, thickness=0.01),
    "square_tube": dict(width=0.2, thickness=0.01),
    "rectangular_tube": dict(width=0.2, height=0.4, thickness=0.01),
    "hollow_circle": dict(radius=0.1, inner_radius=0.095),
    "profile": dict(profile="IPE 200"),
}


@pytest.mark.parametrize("shape", THIN)
def test_centreline_matches_section_properties(shape):
    # Thin-walled theory drops each wall's own bending about its mid-line (order (t/h)²) and counts the
    # material at the joints twice (order t/h); at t/h ≈ 1/20 (IPE 200: tw/h ≈ 1/35, but tf/b ≈ 1/12) that is
    # at most ~2 %, the 36-gon on the mean radius of a hollow circle ~0.7 %. Hence 3 %.
    sec = build_section(SectionInputs(shape=shape, **THIN[shape]))
    nodes, walls = centreline(sec, 81e9)
    r = shear_flow(nodes, walls, Q3=1000.0)
    assert r.A == pytest.approx(sec.area, rel=0.03)
    assert r.J22 == pytest.approx(sec.Iyy, rel=0.03)  # about the horizontal axis (x3 down)
    assert r.J33 == pytest.approx(sec.Izz, rel=0.03)
    # x3 points down, y up: compare the magnitude of the product moment
    assert abs(r.J23) == pytest.approx(abs(sec.Iyz), rel=0.03, abs=1e-12)


def test_solid_has_no_centreline():
    assert centreline(build_section(SectionInputs(shape="rectangle")), 81e9) is None


def _beam(**kw):
    return {"section": {"shape": "i_beam", **FLANGED}, "length": 2.0, **kw}


def test_constant_beam_equals_direct():
    G = get_material("Steel").G
    nodes, walls = centreline(build_section(SectionInputs(shape="i_beam", **FLANGED)), G)
    ref = shear_flow(nodes, walls, Q3=1000.0)
    for x in (0.0, 0.7, 2.0):
        r = run("structural.shear_flow", {"source": "beam", "beam": _beam(), "x": x})
        assert r.x2_SC == pytest.approx(ref.x2_SC, abs=1e-12)
        assert r.J22 == pytest.approx(ref.J22) and r.t_max == pytest.approx(ref.t_max)
        assert r.nodes_used == [list(n) for n in nodes]
        assert r.walls_used == [[i, j, h] for i, j, h, _ in walls]


def test_tapered_segment_mid_span():
    end = {"shape": "i_beam", **FLANGED, "height": 0.2, "width": 0.1}
    mid = {**FLANGED, "height": 0.3, "width": 0.15}
    beam = _beam(span_sections=[{"x_start": 0.0, "x_end": 2.0, "start": {"shape": "i_beam", **FLANGED},
                                 "end": end}])
    r = run("structural.shear_flow", {"source": "beam", "beam": beam, "x": 1.0})
    nodes, walls = centreline(build_section(SectionInputs(shape="i_beam", **mid)), 1.0)
    assert [c for n in r.nodes_used for c in n] == pytest.approx([c for n in nodes for c in n])
    ref = shear_flow(nodes, walls, Q3=1000.0)
    assert r.J22 == pytest.approx(ref.J22) and r.A == pytest.approx(ref.A)


def test_errors():
    holes = [{"kind": "circle", "x": 0.5, "y": 0.21, "diameter": 0.1, "count": 2, "spacing": 0.5}]
    with pytest.raises(ValueError, match="web opening"):
        run("structural.shear_flow", {"source": "beam", "beam": _beam(web_holes=holes), "x": 1.03})
    run("structural.shear_flow", {"source": "beam", "beam": _beam(web_holes=holes), "x": 0.75})  # between
    with pytest.raises(ValueError, match="outside the beam"):
        run("structural.shear_flow", {"source": "beam", "beam": _beam(), "x": 2.5})
    with pytest.raises(ValueError, match="Rectangle \\(solid\\)"):
        run("structural.shear_flow", {"source": "beam", "beam": {"section": {"shape": "rectangle"}}, "x": 0.5})


def test_drawn_default_unchanged():
    r = run("structural.shear_flow", {})
    nodes = [(0.05, 0.0), (0.0, 0.0), (0.0, 0.1), (0.05, 0.1)]
    walls = [(0, 1, 0.002, 81e9), (1, 2, 0.002, 81e9), (2, 3, 0.002, 81e9)]
    ref = shear_flow(nodes, walls, Q3=1000.0).to_dict()
    out = r.to_dict()
    assert out == ref
    assert out["nodes_used"] == [list(n) for n in nodes]
    assert out["walls_used"] == [[0, 1, 0.002], [1, 2, 0.002], [2, 3, 0.002]]
