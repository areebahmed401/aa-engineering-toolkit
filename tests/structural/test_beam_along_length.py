"""Beams whose section varies along the span (segments, tapers) and web openings: FEM with EI(x), net sections,
stresses along the beam, the beam_design tool."""
import json
import math

import numpy as np
import pytest

from engtoolkit import run
from engtoolkit.core.registry import get_tool
from engtoolkit.materials import get_material
from engtoolkit.structural.fem import FEMSolver
from engtoolkit.structural.sections import Rectangle, net_section
from engtoolkit.structural.tools import BeamAnalysisInputs, build_beam

E = get_material("Steel").E
RHO = get_material("Steel").rho
B, H = 0.1, 0.2


def _rect(h=H, b=B):
    return {"shape": "rectangle", "width": b, "height": h}


def _hand(parts):
    """Neutral axis and I_eq of [(n, A, y_centroid, I_own)] (negative A, I for removed material)."""
    yn = sum(n * A * y for n, A, y, _ in parts) / sum(n * A for n, A, _, _ in parts)
    return yn, sum(n * (I + A * (y - yn) ** 2) for n, A, y, I in parts)


def _at(res, name, x):
    """Value of array ``name`` at the internal-force grid point x."""
    k = int(np.argmin(np.abs(np.asarray(res.x_internal) - x)))
    assert res.x_internal[k] == pytest.approx(x, abs=1e-12)
    return getattr(res, name)[k]


# ---------------- uniform beams unchanged ----------------

@pytest.mark.parametrize("extra", [{}, {"left_support": "fixed", "right_support": "fixed", "n_elem": 37},
                                   {"left_support": "pinned", "right_support": "roller", "theory": "TB"}])
def test_uniform_empty_lists_bit_identical(extra):
    base = {"section": _rect(), "loads": [{"kind": "udl", "value": 4e3, "x": 0.2, "x_end": 1.5}], **extra}
    a = run("structural.beam_analysis", base).to_dict()
    b = run("structural.beam_analysis", {**base, "span_sections": [], "web_holes": [], "align": "bottom"}).to_dict()
    assert json.dumps(a) == json.dumps(b)


def test_uniform_fem_matches_prismatic_solver_bit_identical():
    inp = BeamAnalysisInputs.model_validate({"section": _rect(), "left_support": "fixed", "right_support": "fixed"})
    beam = build_beam(inp)
    assert beam.geometry is None
    fem = FEMSolver(beam, 200)
    fem.solve()
    r = run("structural.beam_analysis", inp.model_dump())
    assert r.deflection == fem.deflection()[1].tolist()
    assert r.moment == fem.bending_moment_shear()[2].tolist()


def test_uniform_extras_and_full_span_segment():
    base = {"section": _rect(), "loads": [{"kind": "point", "value": 10e3, "x": 2.0}]}
    r = run("structural.beam_analysis", base)
    assert r.mass_total == pytest.approx(RHO * B * H * 2.0)
    assert r.y_max_tension == pytest.approx(H) and r.y_max_compression == pytest.approx(0.0)
    assert max(r.sigma_tension_env) == pytest.approx(r.max_tension)
    # same section given as one full-span segment: the varying path (FEM deflection) agrees
    s = run("structural.beam_analysis", {**base, "span_sections": [{"x_start": 0, "x_end": 2.0, "start": _rect()}]})
    assert s.max_tension == pytest.approx(r.max_tension, rel=1e-12)
    assert s.max_deflection == pytest.approx(r.max_deflection, rel=1e-5)
    assert s.Ay == pytest.approx(r.Ay) and s.MA == pytest.approx(r.MA)


# ---------------- stiffness varying along the span ----------------

def test_stepped_cantilever_tip_deflection():
    # Fixed at x = 0, tip load P; root part (length L − a) I1, tip part (length a) I2:
    # δ = ∫ P (L − x)² / (E I) dx = P/(3E) [(L³ − a³)/I1 + a³/I2]
    L, a, P = 3.0, 1.2, 5e3
    h1, h2 = 0.3, 0.2
    I1, I2 = B * h1**3 / 12, B * h2**3 / 12
    r = run("structural.beam_analysis", {
        "length": L, "loads": [{"kind": "point", "value": P, "x": L}],
        "span_sections": [{"x_start": 0, "x_end": L - a, "start": _rect(h1)},
                          {"x_start": L - a, "x_end": L, "start": _rect(h2)}]})
    assert r.method.startswith("Equilibrium")
    assert r.max_deflection == pytest.approx(P / (3 * E) * ((L**3 - a**3) / I1 + a**3 / I2), rel=1e-7)
    assert r.MA == pytest.approx(P * L)
    # stress jumps at the step: σ_top = −M (h/2)/I on each side
    M = P * a
    k = [i for i, x in enumerate(r.x_props) if x == L - a]
    assert len(k) == 2 and r.EI_x[k[0]] == pytest.approx(E * I1) and r.EI_x[k[1]] == pytest.approx(E * I2)
    assert max(r.sigma_tension_env) == pytest.approx(max(P * L * h1 / 2 / I1, M * h2 / 2 / I2))
    # align top: the shallower tip part hangs from the top line
    assert r.y_top_x[k[1]] == pytest.approx(h1) and r.y_bottom_x[k[1]] == pytest.approx(h1 - h2)


def test_tapered_cantilever_against_integration():
    L, P, h0, h1 = 2.0, 8e3, 0.3, 0.1
    r = run("structural.beam_analysis", {
        "length": L, "loads": [{"kind": "point", "value": P, "x": L}],
        "span_sections": [{"x_start": 0, "x_end": L, "start": _rect(h0), "end": _rect(h1)}]})
    x = np.linspace(0, L, 20001)
    f = P * (L - x) ** 2 / (E * B * (h0 + (h1 - h0) * x / L) ** 3 / 12)
    simpson = (x[1] - x[0]) / 3 * (f[0] + f[-1] + 4 * f[1:-1:2].sum() + 2 * f[2:-1:2].sum())
    assert r.max_deflection == pytest.approx(simpson, rel=1e-5)
    # max stress along a taper: σ(x) = 6 P (L − x)/(b h(x)²), checked on the output grid
    xi = np.asarray(r.x_internal)
    sig = 6 * P * (L - xi) / (B * (h0 + (h1 - h0) * xi / L) ** 2)
    assert r.max_tension == pytest.approx(sig.max(), rel=1e-12)
    assert r.mass_total == pytest.approx(RHO * B * (h0 + h1) / 2 * L, rel=1e-12)


def test_timoshenko_varying_close_to_euler_bernoulli_for_slender_beam():
    payload = {"length": 4.0, "left_support": "pinned", "right_support": "roller",
               "loads": [{"kind": "udl", "value": 2e3, "x": 0}],
               "span_sections": [{"x_start": 0, "x_end": 2, "start": _rect(0.15)},
                                 {"x_start": 2, "x_end": 4, "start": _rect(0.15), "end": _rect(0.1)}]}
    eb = run("structural.beam_analysis", payload)
    tb = run("structural.beam_analysis", {**payload, "theory": "TB"})
    assert tb.max_deflection > eb.max_deflection
    assert tb.max_deflection == pytest.approx(eb.max_deflection, rel=0.02)


# ---------------- web openings: net section ----------------

def test_circular_hole_mid_depth_net_inertia_and_stress():
    L, w, d = 2.0, 10e3, 0.08
    payload = {"section": _rect(), "length": L, "left_support": "pinned", "right_support": "roller",
               "loads": [{"kind": "udl", "value": w, "x": 0}],
               "web_holes": [{"kind": "circle", "x": 1.0, "y": H / 2, "diameter": d}]}
    I_net = B * H**3 / 12 - B * d**3 / 12
    design = run("structural.beam_design", {**payload, "x": 1.0})
    assert design.at_x["Iyy"] == pytest.approx(I_net, rel=1e-12)
    assert design.at_x["area"] == pytest.approx(B * (H - d), rel=1e-12)
    assert design.at_x["y_neutral"] == pytest.approx(H / 2)
    assert design.mass_total == pytest.approx(RHO * B * (H * L - math.pi * d**2 / 4), rel=1e-9)
    r = run("structural.beam_analysis", payload)
    M = w * L**2 / 8
    assert _at(r, "sigma_top", 1.0) == pytest.approx(-M * H / 2 / I_net, rel=1e-12)
    assert _at(r, "sigma_bottom", 1.0) == pytest.approx(M * H / 2 / I_net, rel=1e-12)
    assert r.max_compression == pytest.approx(M * H / 2 / I_net, rel=1e-12)
    assert r.x_max_compression == pytest.approx(1.0) and r.y_max_compression == pytest.approx(H)
    # side-view stress map: no material inside the opening, material just above it
    sm = r.stress_map
    j = int(np.argmin(np.abs(np.asarray(sm["x"]) - 1.0)))
    i = int(np.argmin(np.abs(np.asarray(sm["y"]) - H / 2)))
    assert len(sm["sigma"]) == 80 and len(sm["sigma"][0]) == 300
    assert sm["sigma"][i][j] is None and sm["sigma"][-1][j] is not None
    assert len(r.holes_outline) == 1 and len(r.elevation) == 1


def test_off_centre_hole_shifts_neutral_axis():
    L, w, d, yc = 2.0, 10e3, 0.04, 0.06
    r = run("structural.beam_analysis", {
        "section": _rect(), "length": L, "left_support": "pinned", "right_support": "roller",
        "loads": [{"kind": "udl", "value": w, "x": 0}],
        "web_holes": [{"kind": "rect", "x": 1.0, "y": yc, "length": 0.1, "height": d}]})
    lo, hi = yc - d / 2, yc + d / 2
    yn, I = _hand([(1, B * lo, lo / 2, B * lo**3 / 12), (1, B * (H - hi), (H + hi) / 2, B * (H - hi) ** 3 / 12)])
    assert yn == pytest.approx(0.11)
    M = w * L**2 / 8
    st, sb = _at(r, "sigma_top", 1.0), _at(r, "sigma_bottom", 1.0)
    assert st == pytest.approx(M * (yn - H) / I, rel=1e-12)
    assert sb == pytest.approx(M * yn / I, rel=1e-12)
    assert abs(sb) > abs(st)  # neutral axis moved up: the bottom fibre is further away
    k = r.x_props.index(1.0)
    assert r.y_neutral_x[k] == pytest.approx(yn)
    assert r.A_x[k] == pytest.approx(B * (H - d))


def test_hole_through_i_beam_web_only_removes_web():
    b, tf, hw, tw, d = 0.1, 0.01, 0.2, 0.006, 0.1
    sec = {"shape": "i_beam", "width": b, "thickness": tf, "height": hw, "web_thickness": tw}
    gross = run("structural.section_properties", sec)
    r = run("structural.beam_design", {"section": sec, "x": 1.0,
                                       "web_holes": [{"kind": "circle", "x": 1.0, "y": tf + hw / 2, "diameter": d}]})
    assert r.at_x["Iyy"] == pytest.approx(gross.Iyy - tw * d**3 / 12, rel=1e-12)
    assert r.at_x["area"] == pytest.approx(gross.area - tw * d, rel=1e-12)
    assert r.at_x["mass_per_m"] == pytest.approx(RHO * (gross.area - tw * d), rel=1e-12)
    assert math.isnan(r.at_x["J_torsion"])  # torsion of net sections is not computed


def test_composite_custom_section_with_hole():
    # strip model of an I-section (x3 down): top flange Alu (n = 1/3), web and bottom flange steel
    T, HW, TW, d = 0.01, 0.2, 0.006, 0.1
    nodes = [(0.0, 0.0), (B, 0.0), (B / 2, 0.0), (B / 2, HW), (0.0, HW), (B, HW)]
    walls = [(0, 2, T, "Alu"), (2, 1, T, "Alu"), (2, 3, TW, ""), (4, 3, T, ""), (3, 5, T, "")]
    sec = {"shape": "thin_walled", "nodes": [{"x2": a, "x3": c} for a, c in nodes],
           "walls": [{"i": i, "j": j, "h": h, "material": m} for i, j, h, m in walls]}
    customs = [{"name": "Alu", "E": 70e9, "rho": 2700}]
    n = 70e9 / E
    yh = T / 2 + HW / 2  # hole centre on the web (frame: bottom of the bottom flange strip)
    payload = {"section": sec, "custom_materials": customs, "x": 1.0,
               "web_holes": [{"kind": "circle", "x": 1.0, "y": yh, "diameter": d}]}
    r = run("structural.beam_design", payload)
    Af = B * T
    yn, I = _hand([(1, Af, T / 2, B * T**3 / 12), (1, TW * HW, yh, TW * HW**3 / 12),
                   (n, Af, T / 2 + HW, B * T**3 / 12), (1, -TW * d, yh, -TW * d**3 / 12)])
    assert r.at_x["y_neutral"] == pytest.approx(yn, rel=1e-12)
    assert r.at_x["Iyy"] == pytest.approx(I, rel=1e-12)
    assert r.at_x["mass_per_m"] == pytest.approx(2700 * Af + RHO * (Af + TW * (HW - d)), rel=1e-12)
    # beam analysis: parts keep their materials; the opening removes only web material
    res = run("structural.beam_analysis", {k: v for k, v in payload.items() if k != "x"})
    assert {p["material"] for p in res.stress_parts} == {"Alu", "Steel"}
    json.dumps(res.to_dict())


def test_fixed_fixed_large_hole_off_centre_moves_end_moments():
    L, w = 4.0, 10e3
    base = {"section": _rect(0.3), "length": L, "left_support": "fixed", "right_support": "fixed",
            "loads": [{"kind": "udl", "value": w, "x": 0}]}
    u = run("structural.beam_analysis", base)
    h = run("structural.beam_analysis", {**base, "web_holes": [
        {"kind": "rect", "x": 0.6, "y": 0.15, "length": 0.8, "height": 0.2}]})
    assert u.MA == pytest.approx(w * L**2 / 12, rel=1e-6) and u.MB == pytest.approx(-w * L**2 / 12, rel=1e-6)
    # the softer left end attracts less moment, the right end more; equilibrium still holds
    assert 0 < h.MA < u.MA and h.MB < u.MB < 0
    assert h.Ay + h.By == pytest.approx(w * L)
    assert h.MA + h.MB + h.By * L == pytest.approx(w * L**2 / 2)


def test_tension_and_compression_utilisation_with_different_strengths():
    customs = [{"name": "Brittle", "E": 30e9, "rho": 2400, "yield_strength": 40e6, "f_t": 3e6, "f_c": 30e6}]
    r = run("structural.beam_analysis", {
        "material": "Brittle", "custom_materials": customs, "length": 2.0,
        "loads": [{"kind": "point", "value": 2e3, "x": 2.0}],
        "span_sections": [{"x_start": 0, "x_end": 1, "start": _rect(0.3)},
                          {"x_start": 1, "x_end": 2, "start": _rect(0.2)}]})
    s1 = 2e3 * 2.0 * 0.15 / (B * 0.3**3 / 12)  # root
    s2 = 2e3 * 1.0 * 0.1 / (B * 0.2**3 / 12)   # right of the step
    assert r.max_tension == pytest.approx(max(s1, s2)) and r.max_compression == pytest.approx(max(s1, s2))
    assert r.utilisation_tension == pytest.approx(max(s1, s2) / 3e6)
    assert r.utilisation_compression == pytest.approx(max(s1, s2) / 30e6)
    assert r.utilisation == r.utilisation_tension
    assert r.utilisation_tension_part == r.tension_part == "Brittle"
    # cantilever (hogging): tension at the top fibre
    assert s2 > s1 and r.x_max_tension == pytest.approx(1.0) and r.y_max_tension == pytest.approx(0.3)


# ---------------- validation ----------------

@pytest.mark.parametrize("extra, match", [
    ({"span_sections": [{"x_start": 0, "x_end": 1, "start": _rect()},
                        {"x_start": 1.2, "x_end": 2, "start": _rect()}]}, "gap from x = 1 to 1.2"),
    ({"span_sections": [{"x_start": 0, "x_end": 1.5}]}, "gap from x = 1.5 to 2"),
    ({"span_sections": [{"x_start": 0, "x_end": 1.2}, {"x_start": 1, "x_end": 2}]}, "overlap"),
    ({"span_sections": [{"x_start": 0, "x_end": 2, "start": {"shape": "profile", "profile": "IPE 200"},
                         "end": {"shape": "profile", "profile": "IPE 300"}}]}, "cannot taper"),
    ({"span_sections": [{"x_start": 0, "x_end": 2, "start": _rect(), "end": {"shape": "circle"}}]}, "same shape"),
    ({"section": _rect(), "web_holes": [{"kind": "circle", "x": 1, "y": 0.15, "diameter": 0.12}]}, "beyond the section"),
    ({"section": _rect(), "web_holes": [{"kind": "rect", "x": 1.95, "y": 0.1, "length": 0.2}]}, "outside the span"),
    ({"section": _rect(), "web_holes": [{"kind": "circle", "x": 1, "y": 0.1, "diameter": 0.05, "count": 2,
                                         "spacing": 0.03}]}, "overlap"),
])
def test_validation_errors(extra, match):
    with pytest.raises(ValueError, match=match):
        run("structural.beam_analysis", extra)


def test_same_profile_at_both_ends_is_constant():
    seg = {"x_start": 0, "x_end": 2, "start": {"shape": "profile", "profile": "IPE 200"},
           "end": {"shape": "profile", "profile": "IPE 200", "width": 0.5}}
    r = run("structural.beam_design", {"span_sections": [seg]})
    assert r.at_x["designation"] == "IPE 200"


def test_net_section_without_bands_is_gross():
    sec = Rectangle(B, H)
    n = net_section(sec, get_material("Steel"))
    assert (n.area, n.Iyy, n.y_n) == (sec.area, sec.Iyy, sec.CoG_y)


# ---------------- tool, charts, runtime ----------------

def test_tool_beam_design():
    sec = {"shape": "i_beam", "width": 0.12, "thickness": 0.012, "height": 0.25, "web_thickness": 0.007}
    gross = run("structural.section_properties", sec)
    r = run("structural.beam_design", {"section": sec, "x": 0.7})
    for k, v in gross.to_dict().items():
        assert r.at_x[k] == v, k
    assert r.mass_total == pytest.approx(gross.mass_per_m * 2.0, rel=1e-12)
    assert r.depth_max == pytest.approx(gross.height)
    with pytest.raises(ValueError):
        run("structural.beam_design", {"x": 3.0})


def test_charts_serialise_without_nan():
    payload = {"length": 6.0, "left_support": "fixed", "right_support": "fixed", "align": "centre",
               "loads": [{"kind": "udl", "value": 10e3, "x": 0}],
               "span_sections": [{"x_start": 0, "x_end": 2, "start": {"shape": "i_beam", "height": 0.3}},
                                 {"x_start": 2, "x_end": 4, "start": {"shape": "i_beam", "height": 0.3},
                                  "end": {"shape": "i_beam", "height": 0.2}},
                                 {"x_start": 4, "x_end": 6, "start": {"shape": "i_beam", "height": 0.2}}],
               "web_holes": [{"kind": "circle", "x": 0.5, "y": 0.12, "diameter": 0.1, "count": 5, "spacing": 0.3},
                             {"kind": "rect", "x": 4.3, "y": 0.11, "length": 0.15, "height": 0.08, "count": 5,
                              "spacing": 0.3}]}
    for tid, extra in [("structural.beam_analysis", {}), ("structural.beam_analysis", {"theory": "TB"}),
                       ("structural.beam_design", {"x": 0.5})]:
        tool = get_tool(tid)
        body = {k: v for k, v in payload.items() if tid.endswith("analysis") or k in
                ("length", "span_sections", "web_holes", "align")}
        inp = tool.parse({**body, **extra})
        res = tool.func(inp)
        charts = tool.make_charts(inp, res)
        json.dumps([c.to_dict() for c in charts], allow_nan=False)
        json.dumps(res.to_dict())
        if tid.endswith("analysis"):
            assert {"elevation", "stress_envelope", "bending_stress"} <= {c.id for c in charts}
            assert len(res.holes_outline) == 10 and len(res.elevation) == 3
            assert res.section.endswith("10 web openings")
