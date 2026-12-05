"""Capacity against demand along the beam: stresses, elastic moment and shear capacity, utilisation, summary."""
import json
import math

import numpy as np
import pytest

from engtoolkit.core.registry import get_tool
from engtoolkit.materials import custom_material
from engtoolkit.structural.analysis import analyze_beam
from engtoolkit.structural.loads import PointLoad, support
from engtoolkit.structural.sections import (Beam, BeamGeometry, IBeam, Rectangle, TBeam, ThinWalledSection,
                                            WebHole)

FY = 240e6
STEEL = custom_material(210e9, 0.3, 7850, FY, name="S")
B, H, L = 0.1, 0.2, 4.0


def _beam(shape, left="pinned", right="roller", loads=(), material=STEEL, geometry=None):
    b = Beam(material, L, shape)
    b.geometry = geometry
    b.set_end_conditions(support(left), support(right))
    for ld in loads:
        b.add_load(ld)
    return b


def _at(res, name, x):
    k = int(np.argmin(np.abs(np.asarray(res.x_internal) - x)))
    return getattr(res, name)[k]


def test_rectangle_simply_supported_hand_values():
    M_Rd = FY * B * H**2 / 6
    V_Rd = FY / math.sqrt(3) * B * H / 1.5
    P = 0.8 * 4 * M_Rd / L  # u_bending = 0.8 at mid-span
    r = analyze_beam(_beam(Rectangle(B, H), loads=[PointLoad(P, L / 2)]))
    assert r.M_Rd_pos_x[0] == pytest.approx(M_Rd, rel=1e-12)
    assert r.M_Rd_neg_x[0] == pytest.approx(M_Rd, rel=1e-12)
    assert min(r.V_Rd_x) == pytest.approx(V_Rd, rel=1e-9)
    assert max(r.tau_x) == pytest.approx(1.5 * (P / 2) / (B * H), rel=1e-9)
    assert max(r.sigma_t_x) == pytest.approx(P * L / 4 / (B * H**2 / 6), rel=1e-9)
    assert max(r.u_bending_x) == pytest.approx(0.8, rel=1e-9)
    u_s = P / 2 / V_Rd
    assert max(r.u_shear_x) == pytest.approx(u_s, rel=1e-9)
    assert r.load_factor == pytest.approx(1 / 0.8, rel=1e-9)
    assert r.governing == "bending"
    # u(x) = max(u_s, 1.6 x/L) on the left half (symmetric): mean over the half, uniform mass
    k = 0.8 / (L / 2)
    xs = u_s / k
    u_mean = (u_s * xs + k / 2 * ((L / 2) ** 2 - xs**2)) / (L / 2)
    assert r.u_mean == pytest.approx(u_mean, rel=2e-3)
    # u < 0.5 for x < 0.5/k at both ends
    assert r.mass_underused == pytest.approx(2 * 0.5 / k / L * r.mass_total, rel=1e-2)
    assert r.utilisation == pytest.approx(max(r.u_bending_x), rel=1e-12)


def test_i_beam_shear_at_neutral_axis():
    fw, tf, hw, tw = 0.1, 0.01, 0.2, 0.006
    sec = IBeam(fw, tf, hw, tw)
    P = 50e3
    r = analyze_beam(_beam(sec, loads=[PointLoad(P, L / 2)]))
    S = fw * tf * (hw / 2 + tf / 2) + tw * (hw / 2) ** 2 / 2
    tau = P / 2 * S / (sec.Iyy * tw)
    assert max(r.tau_x) == pytest.approx(tau, rel=0.02)
    assert min(r.V_Rd_x) == pytest.approx(FY / math.sqrt(3) * sec.Iyy * tw / S, rel=0.02)


def test_t_section_sagging_and_hogging_capacity_differ():
    ft, fc = 100e6, 300e6
    mat = custom_material(100e9, 0.25, 7200, ft, name="CI", f_t=ft, f_c=fc)
    sec = TBeam(0.12, 0.02, 0.15, 0.01)
    r = analyze_beam(_beam(sec, loads=[PointLoad(1e3, L / 2)], material=mat))
    I, yn, Ht = sec.Iyy, sec.CoG_y, sec.height
    pos = min(ft * I / yn, fc * I / (Ht - yn))   # sagging: bottom in tension, top in compression
    neg = min(ft * I / (Ht - yn), fc * I / yn)   # hogging: top in tension, bottom in compression
    assert r.M_Rd_pos_x[0] == pytest.approx(pos, rel=1e-12)
    assert r.M_Rd_neg_x[0] == pytest.approx(neg, rel=1e-12)
    assert abs(pos - neg) > 0.1 * pos
    # a hogging cantilever uses the hogging capacity
    rc = analyze_beam(_beam(sec, "fixed", "free", loads=[PointLoad(1e3, L)], material=mat))
    assert rc.u_bending_x[0] == pytest.approx(1e3 * L / neg, rel=1e-9)


def test_web_hole_gives_a_capacity_dip_over_the_hole():
    xh, d = 1.0, 0.1
    geo = BeamGeometry(L, STEEL, [(0.0, L, Rectangle(B, H))], holes=[WebHole("circle", xh, H / 2, diameter=d)])
    r = analyze_beam(_beam(Rectangle(B, H), loads=[PointLoad(10e3, L / 2)], geometry=geo))
    x, Mp = np.asarray(r.x_internal), np.asarray(r.M_Rd_pos_x)
    full = FY * B * H**2 / 6
    inside = np.abs(x - xh) < d / 2 - 1e-9
    assert inside.any()
    assert np.all(Mp[inside] < full * (1 - 1e-9))
    assert np.allclose(Mp[~inside], full, rtol=1e-12)
    assert _at(r, "M_Rd_pos_x", xh) == pytest.approx(FY * B * (H**3 - d**3) / 12 / (H / 2), rel=1e-6)
    # shear: net shear area over the hole, below the capacity away from it (never rises at an opening)
    V_hole = _at(r, "V_Rd_x", xh)
    assert V_hole == pytest.approx(FY / math.sqrt(3) * B * (H - d), rel=1e-9)
    assert V_hole < _at(r, "V_Rd_x", xh - d) == pytest.approx(FY / math.sqrt(3) * B * H / 1.5, rel=1e-9)
    assert np.all(np.asarray(r.V_Rd_x) <= FY / math.sqrt(3) * B * H / 1.5 * (1 + 1e-9))
    # utilisation rises over the hole
    assert _at(r, "u_bending_x", xh) > _at(r, "u_bending_x", xh - d)


def test_tapered_cantilever_utilisation_follows_sigma_over_fy():
    h0, h1, P = 0.3, 0.15, 20e3
    geo = BeamGeometry(L, STEEL, [(0.0, L, lambda t: Rectangle(B, h0 + (h1 - h0) * t))])
    r = analyze_beam(_beam(Rectangle(B, h0), "fixed", "free", loads=[PointLoad(P, L)], geometry=geo))
    for x in (0.0, 1.0, 2.5, 3.5):
        h = h0 + (h1 - h0) * x / L
        sigma = P * (L - x) / (B * h**2 / 6)
        tau = 1.5 * P / (B * h)
        assert _at(r, "sigma_t_x", x) == pytest.approx(sigma, rel=1e-6)
        assert _at(r, "u_bending_x", x) == pytest.approx(sigma / FY, rel=1e-6)
        assert _at(r, "u_shear_x", x) == pytest.approx(tau / (FY / math.sqrt(3)), rel=1e-6)
        assert _at(r, "u_x", x) == pytest.approx(max(sigma / FY, tau * math.sqrt(3) / FY), rel=1e-6)


def test_composite_uses_each_parts_strength():
    # drawn I (x3 down): steel top flange and web, aluminium bottom flange with its own f_t, f_c
    alu = custom_material(70e9, 0.3, 2700, 150e6, name="Alu", f_t=50e6, f_c=150e6)
    b, t, hw, tw = 0.1, 0.01, 0.2, 0.006
    nodes = [(0.0, 0.0), (b, 0.0), (b / 2, 0.0), (b / 2, hw), (0.0, hw), (b, hw)]
    walls = [(0, 2, t), (2, 1, t), (2, 3, tw), (4, 3, t), (3, 5, t)]
    sec = ThinWalledSection(nodes, walls, STEEL, [None, None, None, alu, alu])
    r = analyze_beam(_beam(sec, loads=[PointLoad(10e3, L / 2)]))
    n = 70e9 / 210e9
    I, yn, Ht = sec.Iyy, sec.CoG_y, sec.height
    web_lo, web_hi = t / 2, t / 2 + hw  # web strip ends (strip model)
    pos = min(50e6 * I / (n * yn), FY * I / (Ht - yn), FY * I / (yn - web_lo), FY * I / (web_hi - yn))
    neg = min(150e6 * I / (n * yn), FY * I / (Ht - yn), FY * I / (yn - web_lo), FY * I / (web_hi - yn))
    assert r.M_Rd_pos_x[0] == pytest.approx(pos, rel=1e-9)
    assert r.M_Rd_neg_x[0] == pytest.approx(neg, rel=1e-9)
    assert pos == pytest.approx(50e6 * I / (n * yn))  # the aluminium flange in tension governs sagging
    assert _at(r, "f_t_x", L / 2) == pytest.approx(50e6)
    assert _at(r, "f_c_x", L / 2) == pytest.approx(FY)
    assert all(v > 0 and math.isfinite(v) for v in r.V_Rd_x)


def test_unloaded_beam():
    r = analyze_beam(_beam(Rectangle(B, H)))
    assert r.load_factor == math.inf
    assert max(r.u_x) == 0 and r.governing == ""
    assert r.u_mean == 0
    assert r.mass_underused == pytest.approx(r.mass_total, rel=1e-9)


def test_tool_capacity_charts_for_every_beam():
    tool = get_tool("structural.beam_analysis")
    for body in ({}, {"length": 4, "span_sections": [{"x_start": 0, "x_end": 2, "start": {"shape": "rectangle", "width": 0.1,
                                                                              "height": 0.3}},
                                        {"x_start": 2, "x_end": 4, "start": {"shape": "rectangle", "width": 0.1,
                                                                              "height": 0.2}}]}):
        inp = tool.parse(body)
        res = tool.func(inp)
        charts = tool.make_charts(inp, res)
        ids = [c.id for c in charts]
        assert {"stress_along", "moment_capacity", "shear_capacity", "utilisation"} <= set(ids)
        assert "stress_envelope" not in ids
        json.dumps([c.to_dict() for c in charts], allow_nan=False)
        assert math.isfinite(res.load_factor) and res.load_factor > 0
        assert res.governing in ("bending", "shear")
