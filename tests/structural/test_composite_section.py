"""Custom cross section (shape "thin_walled") as a composite of wall materials; named custom materials."""
import json
import math

import pytest

from engtoolkit import run
from engtoolkit.core.registry import get_tool
from engtoolkit.materials import custom_material, get_material
from engtoolkit.structural.sections import ThinWalledSection
from engtoolkit.structural.tools import CustomMaterialInput, resolve_material

STEEL = custom_material(210e9, 0.3, 7850, 235e6, name="S")
ALU = custom_material(70e9, 0.3, 2700, 200e6, name="Alu")  # n = 1/3
N = 70e9 / 210e9

# I-section, x3 down: top flange 0-2-1, web 2-3, bottom flange 4-3-5 (b = 0.1, t = 0.01, web 0.2 x 0.006)
B, T, HW, TW = 0.1, 0.01, 0.2, 0.006
I_NODES = [(0.0, 0.0), (B, 0.0), (B / 2, 0.0), (B / 2, HW), (0.0, HW), (B, HW)]
I_WALLS = [(0, 2, T), (2, 1, T), (2, 3, TW), (4, 3, T), (3, 5, T)]
CHANNEL_NODES = [(0.05, 0.0), (0.0, 0.0), (0.0, 0.1), (0.05, 0.1)]
CHANNEL_WALLS = [(0, 1, 0.002), (1, 2, 0.002), (2, 3, 0.002)]
BOX_NODES = [(0.0, 0.0), (0.1, 0.0), (0.1, 0.1), (0.0, 0.1)]
BOX_WALLS = [(0, 1, 0.002), (1, 2, 0.002), (2, 3, 0.002), (3, 0, 0.002)]

PROPS = ("area", "A_geom", "Iyy", "Izz", "Iyz", "CoG_y", "CoG_z", "CoS_y", "CoS_z", "J_torsion", "W_torsion",
         "C_torsion", "height", "width")


def _hand_I(n_top: float, n_web: float, n_bot: float) -> tuple[float, float]:
    """Neutral axis (from the bottom face) and I_eq of the strip model of the I-section."""
    Af, Aw = B * T, TW * HW
    parts = [(n_bot, Af, T / 2, B * T**3 / 12), (n_web, Aw, T / 2 + HW / 2, TW * HW**3 / 12),
             (n_top, Af, T / 2 + HW, B * T**3 / 12)]
    yn = sum(n * A * y for n, A, y, _ in parts) / sum(n * A for n, A, _, _ in parts)
    return yn, sum(n * (I + A * (y - yn) ** 2) for n, A, y, I in parts)


@pytest.mark.parametrize("nodes, walls", [(CHANNEL_NODES, CHANNEL_WALLS), (BOX_NODES, BOX_WALLS),
                                          (I_NODES, I_WALLS)])
def test_all_main_material_equals_single_material(nodes, walls):
    one = ThinWalledSection(nodes, walls)
    comp = ThinWalledSection(nodes, walls, material=STEEL, wall_materials=[STEEL] * len(walls))
    blank = ThinWalledSection(nodes, walls, material=STEEL)
    for name in PROPS:
        a = getattr(one, name)
        assert getattr(comp, name) == a or (math.isnan(a) and math.isnan(getattr(comp, name))), name
        assert getattr(blank, name) == getattr(comp, name) or math.isnan(a), name
    assert comp.mass_per_m(1.0) == one.mass_per_m(STEEL.rho) == one.A_geom * STEEL.rho


def test_sandwich_aluminium_web_hand_EI():
    s = ThinWalledSection(I_NODES, I_WALLS, material=STEEL, wall_materials=[None, None, ALU, None, None])
    yn, I = _hand_I(1.0, N, 1.0)
    assert s.CoG_y == pytest.approx((HW + T) / 2, rel=1e-12)  # symmetric: neutral axis unchanged
    assert yn == pytest.approx((HW + T) / 2)
    assert 210e9 * s.Iyy == pytest.approx(210e9 * I, rel=1e-12)
    assert s.area == pytest.approx(2 * B * T + N * TW * HW, rel=1e-12)
    assert s.A_geom == pytest.approx(2 * B * T + TW * HW, rel=1e-12)
    assert s.mass_per_m() == pytest.approx(2 * B * T * 7850 + TW * HW * 2700, rel=1e-12)
    # doubly symmetric: shear centre stays at the centroid
    assert s.CoS_y == pytest.approx(s.CoG_y, rel=1e-9) and s.CoS_z == pytest.approx(s.CoG_z, rel=1e-9)
    p = s.properties(rho=7850, E=210e9, G=STEEL.G)
    assert p.EI_y == pytest.approx(210e9 * I, rel=1e-12) and p.A_geom == s.A_geom
    assert p.EA == pytest.approx(210e9 * (2 * B * T) + 70e9 * TW * HW, rel=1e-12)
    assert p.mass_per_m == pytest.approx(s.mass_per_m()) and p.y_neutral == s.CoG_y


def test_aluminium_top_flange_shifts_neutral_axis_to_steel():
    s = ThinWalledSection(I_NODES, I_WALLS, material=STEEL, wall_materials=[ALU, ALU, None, None, None])
    yn, I = _hand_I(N, 1.0, 1.0)
    yn_steel, _ = _hand_I(1.0, 1.0, 1.0)
    assert s.CoG_y == pytest.approx(yn, rel=1e-12) and s.Iyy == pytest.approx(I, rel=1e-12)
    assert yn < yn_steel  # towards the (bottom) steel flange
    assert yn_steel - yn == pytest.approx(0.105 - (B * T * 0.005 + TW * HW * 0.105 + N * B * T * 0.205)
                                          / (B * T + TW * HW + N * B * T))
    # mono-symmetric: shear centre on the symmetry axis, moved towards the stiffer (steel) flange
    assert s.CoS_z == pytest.approx(s.CoG_z, abs=1e-12)
    assert s.CoS_y < ThinWalledSection(I_NODES, I_WALLS).CoS_y


def test_closed_box_different_G_bredt():
    s = ThinWalledSection(BOX_NODES, BOX_WALLS, material=STEEL, wall_materials=[None, ALU, None, ALU])
    A, h, a = 0.01, 0.002, 0.1
    GJ = 4 * A**2 / (2 * a / (STEEL.G * h) + 2 * a / (ALU.G * h))
    assert s.J_torsion * STEEL.G == pytest.approx(GJ, rel=1e-10)
    assert s.W_torsion == pytest.approx(2 * A * h, rel=1e-10)  # single cell: τ = T/(2 A h)
    assert s.properties(E=STEEL.E, G=STEEL.G).GJ == pytest.approx(GJ, rel=1e-10)


def test_open_section_different_G():
    s = ThinWalledSection(CHANNEL_NODES, CHANNEL_WALLS, material=STEEL, wall_materials=[ALU, None, ALU])
    h = 0.002
    GJ = (STEEL.G * 0.1 + ALU.G * 0.1) * h**3 / 3
    assert s.J_torsion * STEEL.G == pytest.approx(GJ, rel=1e-12)
    assert s.W_torsion == pytest.approx(GJ / (STEEL.G * h), rel=1e-12)


def test_wall_materials_need_main_material():
    with pytest.raises(ValueError):
        ThinWalledSection(CHANNEL_NODES, CHANNEL_WALLS, wall_materials=[ALU, None, None])


# ---------------- materials ----------------

def test_library_material_strengths_default_to_yield():
    m = get_material("Steel")
    assert m.f_t == m.f_c == m.tensile_strength == m.compressive_strength == m.yield_strength
    c = custom_material(70e9, 0.3, 2700, 200e6, f_t=250e6, f_c=150e6)
    assert (c.f_t, c.f_c, c.yield_strength) == (250e6, 150e6, 200e6)


def test_named_custom_materials_resolve_and_duplicates_raise():
    customs = [CustomMaterialInput(name="Alu", E=70e9), CustomMaterialInput(name="GFRP", E=20e9, f_c=50e6)]
    assert resolve_material("Alu", CustomMaterialInput(), customs).E == 70e9
    g = resolve_material("GFRP", CustomMaterialInput(), customs)
    assert (g.name, g.f_c, g.f_t) == ("GFRP", 50e6, 235e6)
    assert resolve_material("Custom", CustomMaterialInput(E=1e9), customs).E == 1e9  # legacy single field
    assert resolve_material("Steel", CustomMaterialInput(), customs).name == get_material("Steel").name
    with pytest.raises(ValueError, match="more than once"):
        resolve_material("Steel", CustomMaterialInput(), customs + [CustomMaterialInput(name="Alu")])
    with pytest.raises(ValueError, match="more than once"):
        run("structural.section_properties", {"custom_materials": [{"name": "A"}, {"name": "A"}]})


# ---------------- tools ----------------

def _composite_beam(top: str, **extra):
    """Simply supported 2 m beam, central 10 kN: sagging, top in compression. Main material "S"."""
    walls = [{"i": i, "j": j, "h": h, "material": m}
             for (i, j, h), m in zip(I_WALLS, [top, top, "", "", ""])]
    return run("structural.beam_analysis", {
        "section": {"shape": "thin_walled", "nodes": [{"x2": a, "x3": b} for a, b in I_NODES], "walls": walls},
        "material": "S", "length": 2.0, "left_support": "pinned", "right_support": "roller",
        "loads": [{"kind": "point", "value": 10e3, "x": 1.0}],
        "custom_materials": [{"name": "S", "E": 210e9, "rho": 7850, "yield_strength": 235e6},
                             {"name": "Alu", "E": 70e9, "rho": 2700, "yield_strength": 200e6, "f_c": 10e6}],
        **extra})


def test_beam_composite_stresses_per_part():
    r = _composite_beam("Alu")
    yn, I = _hand_I(N, 1.0, 1.0)
    M, H = 10e3 * 2.0 / 4, HW + T
    assert r.max_moment == pytest.approx(M, rel=1e-9)
    assert r.y_neutral == pytest.approx(yn, rel=1e-12)
    # outer fibres: aluminium on top (n = 1/3), steel at the bottom: the stress jumps by n
    k = max(range(len(r.moment)), key=lambda i: abs(r.moment[i]))
    assert r.sigma_top[k] == pytest.approx(N * -M * (H - yn) / I, rel=1e-9)
    assert r.sigma_bottom[k] == pytest.approx(M * yn / I, rel=1e-9)
    # max tension: bottom steel flange; max compression: steel web top (mid-line of the top flange)
    assert r.max_tension == pytest.approx(M * yn / I, rel=1e-9) and r.tension_part == "wall 3 (S)"
    sc_web, sc_alu = M * (HW + T / 2 - yn) / I, N * M * (H - yn) / I
    assert sc_web > sc_alu
    assert r.max_compression == pytest.approx(sc_web, rel=1e-9) and r.compression_part == "wall 2 (S)"
    assert r.x_max_tension == pytest.approx(1.0) and r.x_max_compression == pytest.approx(1.0)
    assert r.utilisation_tension == pytest.approx(r.max_tension / 235e6, rel=1e-12)
    # aluminium's f_c = 10 MPa governs compression although its stress is lower
    assert r.utilisation_compression == pytest.approx(sc_alu / 10e6, rel=1e-9)
    assert r.utilisation_compression_part == "wall 0 (Alu)" != r.compression_part
    assert r.utilisation_tension_part == r.tension_part == "wall 3 (S)"
    assert r.utilisation == max(r.utilisation_tension, r.utilisation_compression)
    alu = [p for p in r.stress_parts if p["material"] == "Alu"]
    assert len(r.stress_parts) == 5 and len(alu) == 2
    assert alu[0]["n"] == pytest.approx(N) and alu[0]["f_c"] == 10e6 and alu[0]["f_t"] == 200e6
    assert alu[0]["y_max"] == pytest.approx(H) and alu[0]["y_min"] == pytest.approx(HW)


def test_beam_all_main_material_matches_blank_walls():
    a, b = _composite_beam("S"), _composite_beam("")
    for name in ("max_deflection", "max_tension", "max_compression", "utilisation", "max_bending_stress",
                 "y_neutral"):
        assert getattr(a, name) == getattr(b, name), name
    assert a.sigma_top == b.sigma_top and a.sigma_bottom == b.sigma_bottom
    assert a.utilisation == pytest.approx(a.max_bending_stress / 235e6)


def test_tool_composite_section_properties_and_charts():
    tool = get_tool("structural.section_properties")
    walls = [{"i": i, "j": j, "h": h, "material": m} for (i, j, h), m in zip(I_WALLS, ["", "", "Alu", "", ""])]
    inp = tool.parse({"shape": "thin_walled", "nodes": [{"x2": a, "x3": b} for a, b in I_NODES], "walls": walls,
                      "material": "S", "custom_materials": [{"name": "S"}, {"name": "Alu", "E": 70e9,
                                                                             "rho": 2700}]})
    res = tool.func(inp)
    _, I = _hand_I(1.0, N, 1.0)
    assert res.EI_y == pytest.approx(210e9 * I, rel=1e-12)
    assert res.mass_per_m == pytest.approx(2 * B * T * 7850 + TW * HW * 2700, rel=1e-12)
    assert res.A_geom == pytest.approx(2 * B * T + TW * HW, rel=1e-12)
    json.dumps(res.to_dict(), allow_nan=False)
    json.dumps([c.to_dict() for c in tool.make_charts(inp, res)], allow_nan=False)


def test_tool_composite_beam_and_torsion_charts_serialise():
    walls = [{"i": i, "j": j, "h": h, "material": m} for (i, j, h), m in zip(I_WALLS, ["Alu", "Alu", "", "", ""])]
    sec = {"shape": "thin_walled", "nodes": [{"x2": a, "x3": b} for a, b in I_NODES], "walls": walls}
    customs = [{"name": "Alu", "E": 70e9, "rho": 2700}]
    for tid, extra in [("structural.beam_analysis", {"theory": "TB"}), ("structural.beam_analysis", {}),
                       ("structural.torsion", {})]:
        tool = get_tool(tid)
        inp = tool.parse({"section": sec, "custom_materials": customs, **extra})
        res = tool.func(inp)
        json.dumps([c.to_dict() for c in tool.make_charts(inp, res)], allow_nan=False)
    tool = get_tool("structural.beam_analysis")
    inp = tool.parse({"section": sec, "custom_materials": customs})
    chart = next(c for c in tool.make_charts(inp, tool.func(inp)) if c.id == "bending_stress")
    names = [s.name for s in chart.series]
    assert "Bending stress (Alu)" in names and "Bending stress (Steel)" in names


def test_library_section_properties_new_fields():
    r = run("structural.section_properties", {"shape": "rectangle", "width": 0.1, "height": 0.2})
    E, G = get_material("Steel").E, get_material("Steel").G
    assert r.EI_y == pytest.approx(E * 0.1 * 0.2**3 / 12) and r.EA == pytest.approx(E * 0.02)
    assert r.GJ == pytest.approx(G * r.J_torsion) and r.A_geom == r.area and r.y_neutral == pytest.approx(0.1)
    json.dumps(r.to_dict(), allow_nan=False)


def test_library_beam_one_part():
    r = run("structural.beam_analysis", {"section": {"shape": "rectangle", "width": 0.1, "height": 0.2}})
    assert len(r.stress_parts) == 1 and r.tension_part == r.compression_part == r.stress_parts[0]["material"]
    assert r.max_tension == pytest.approx(r.max_compression) == pytest.approx(r.max_bending_stress)
    assert r.utilisation == pytest.approx(r.max_bending_stress / r.yield_strength)
    assert r.utilisation_tension_part == r.utilisation_compression_part == r.tension_part


# ---------------- custom material (moved from the removed drawn-polygon tests) ----------------

def test_tool_section_properties_legacy_custom_material():
    r = run("structural.section_properties", {"shape": "rectangle", "width": 0.1, "height": 0.2,
                                              "material": "Custom", "custom_material": {"rho": 2700}})
    assert r.mass_per_m == pytest.approx(0.02 * 2700)


def test_tool_beam_analysis_custom_material():
    loads = [{"kind": "point", "value": 10e3, "x": 2.0}]
    sec = {"shape": "rectangle", "width": 0.1, "height": 0.2}
    E = 70e9
    custom = run("structural.beam_analysis", {"section": sec, "material": "Custom", "custom_material": {"E": E},
                                              "loads": loads})
    named = run("structural.beam_analysis", {"section": sec, "material": "Al", "loads": loads,
                                             "custom_materials": [{"name": "Al", "E": E}]})
    ref = run("structural.beam_analysis", {"section": sec, "loads": loads})
    E_ref = get_material("Steel").E
    assert custom.max_deflection == pytest.approx(ref.max_deflection * E_ref / E, rel=1e-9)
    assert named.max_deflection == custom.max_deflection
    assert custom.max_deflection == pytest.approx(10e3 * 8 / (3 * E * 0.1 * 0.2**3 / 12), rel=2e-3)


def test_tool_torsion_custom_material():
    r = run("structural.torsion", {"section": {"shape": "circle", "radius": 0.02}, "torque": 100.0,
                                   "material": "Custom", "custom_material": {"E": 70e9, "nu": 0.25}})
    G = 70e9 / (2 * 1.25)
    assert r.twist == pytest.approx(100 / (G * math.pi * 0.02**4 / 2))


def test_custom_shape_rejected():
    with pytest.raises(ValueError):
        run("structural.section_properties", {"shape": "custom"})
