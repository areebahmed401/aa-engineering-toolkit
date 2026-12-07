"""Chart specs for the structural tools (SI units; front ends convert for display)."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from engtoolkit.core.charts import Chart, Series, Shape

PRIMARY, ACCENT, ORANGE, BLUE, INK = "#E0A800", "#2A9D8F", "#C8632B", "#3D7EA6", "#0F172A"


def section_charts(section, res=None) -> list[Chart]:
    outline = section.outline()
    # Extra solid "parts" (drawn walls: one strip each, may overlap) are drawn like the outer outline
    shapes = [Shape(p) for p in [outline["outer"], *outline.get("parts", [])]] + \
        [Shape(h, hole=True) for h in outline["holes"]]
    return [Chart("section", "Cross-section", "z", "m", "y", "m", equal_aspect=True, shapes=shapes, series=[
        Series("Centroid", [section.CoG_z], [section.CoG_y], mode="markers", color="#0F172A"),
        Series("Shear centre", [section.CoS_z], [section.CoS_y], mode="markers", color=ORANGE),
    ])]


def beam_charts(inp, res, section=None, geometry=None) -> list[Chart]:
    """Diagrams; with the section also its outline and the stress across it at max |M|. A beam whose section
    varies or has web openings (``geometry``) adds the side view; every beam gets the capacity charts along the
    span (:func:`capacity_charts`)."""
    charts = [
        Chart("deflection", "Deflection", "x", "m", "Deflection", "m",
              series=[Series("Deflection", res.x, res.deflection, color=PRIMARY)]),
        Chart("slope", "Slope", "x", "m", "Slope", "rad",
              series=[Series("Slope", res.x, res.slope, color=ACCENT)]),
        Chart("shear", "Shear force", "x", "m", "Shear", "N",
              series=[Series("Shear", res.x_internal, res.shear, fill=True, color=BLUE)]),
        Chart("moment", "Bending moment (sagging +)", "x", "m", "Moment", "N·m",
              series=[Series("Moment", res.x_internal, res.moment, fill=True, color=ORANGE)]),
    ]
    if geometry is not None:
        net = geometry.net(res.x_max_moment)
        charts.append(section_charts(net.section)[0])
        # the net section at max |M| in the attributes the stress chart reads
        charts.append(_bending_stress_chart(SimpleNamespace(
            c_bottom=net.y_n, c_top=net.height - net.y_n, CoG_y=net.y_n, Iyy=net.Iyy, height=net.height), res))
        charts.append(_elevation_chart(res))
    elif section is not None:
        charts.append(section_charts(section)[0])
        charts.append(_bending_stress_chart(section, res))
    if res.u_x:
        charts += capacity_charts(res)
    return charts


def capacity_charts(res) -> list[Chart]:
    """Along the beam: bending stresses against the governing parts' limits, moment and shear capacity against
    demand (net section at each x, first yield), and the utilisation (bending and shear checked separately)."""
    x = res.x_internal
    u_low = [0.5 if u < 0.5 else float("nan") for u in res.u_x]
    return [
        Chart("stress_along", "Bending stress along the beam (tension +)", "x", "m", "Stress", "Pa", series=[
            Series("Max tension σt", x, res.sigma_t_x, fill=True, color=ORANGE),
            Series("Max compression −|σc|", x, [-s for s in res.sigma_c_x], fill=True, color=BLUE),
            Series("f_t", x, res.f_t_x, dash=True, color=ORANGE),
            Series("−f_c", x, [-f for f in res.f_c_x], dash=True, color=BLUE)]),
        Chart("moment_capacity", "Moment capacity vs demand (sagging +)", "x", "m", "Moment", "N·m", series=[
            Series("M(x)", x, res.moment, fill=True, color=ORANGE),
            Series("+M_Rd (sagging)", x, res.M_Rd_pos_x, dash=True, color=INK),
            Series("−M_Rd (hogging)", x, [-m for m in res.M_Rd_neg_x], dash=True, color=INK)]),
        Chart("shear_capacity", "Shear capacity vs demand", "x", "m", "Shear", "N", series=[
            Series("V(x)", x, res.shear, fill=True, color=BLUE),
            Series("+V_Rd", x, res.V_Rd_x, dash=True, color=INK),
            Series("−V_Rd", x, [-v for v in res.V_Rd_x], dash=True, color=INK)]),
        Chart("utilisation", "Utilisation along the beam", "x", "m", "u", "", series=[
            Series("Under-used (u < 0.5)", x, u_low, fill=True, color=ACCENT, width=0.5),
            Series("u bending", x, res.u_bending_x, color=ORANGE),
            Series("u shear", x, res.u_shear_x, color=BLUE),
            Series("u", x, res.u_x, color=PRIMARY, width=3.5),
            Series("Limit u = 1", [x[0], x[-1]], [1.0, 1.0], dash=True, color=INK)]),
    ]


def _elevation_chart(res) -> Chart:
    """Side view: segment outlines, web openings and the neutral axis (global elevation)."""
    shapes = [Shape(p) for p in res.elevation] + [Shape(h, hole=True) for h in res.holes_outline]
    return Chart("elevation", "Side view", "x", "m", "y", "m", shapes=shapes, equal_aspect=True, series=[
        Series("Neutral axis", res.x_props, res.y_neutral_x, dash=True, color=BLUE)])


def section_at_x_chart(net, x: float) -> Chart:
    """The net cross-section at one position: each material polygon clipped to the heights left between the
    openings there (an opening removes a horizontal band across the full width), with the centroid."""
    from .sections import _clip_band, _material_rings, _ring_integrals, _subtract_bands
    rings = _material_rings(net.section)
    ys = [p[1] for r, _, _ in rings for p in r]
    keep = _subtract_bands(min(ys) - 1.0, max(ys) + 1.0, net.bands)
    solids, holes = [], []
    for ring, sign, _ in rings:
        hole = sign * _ring_integrals(ring)[0] < 0
        for lo, hi in keep:
            pts = _clip_band(ring, lo, hi) if net.bands else list(ring)
            if len(pts) >= 3:
                (holes if hole else solids).append(Shape([list(p) for p in pts], hole=hole))
    series = [Series("Centroid", [net.z_n], [net.y_n], mode="markers", color="#0F172A")]
    if not net.bands:  # the shear centre is not computed for net sections
        series.append(Series("Shear centre", [net.section.CoS_z], [net.section.CoS_y], mode="markers",
                             color=ORANGE))
    return Chart("section_at_x", f"Cross-section at x = {x:.3g} m", "z", "m", "y", "m", equal_aspect=True,
                 shapes=solids + holes, series=series)


def beam_design_charts(res, net=None) -> list[Chart]:
    """Side view and properties along the span; with ``net`` (the net section at ``res.x``) also that section."""
    extra = [section_at_x_chart(net, res.x)] if net is not None else []
    return extra + [
        _elevation_chart(res),
        Chart("stiffness", "Bending stiffness along the span", "x", "m", "E·I", "N·m^2",
              series=[Series("E·I", res.x_props, res.EI_x, color=PRIMARY)]),
        Chart("area", "Net area along the span", "x", "m", "A", "m^2",
              series=[Series("A", res.x_props, res.A_x, fill=True, color=ACCENT)]),
    ]


def _bending_stress_chart(section, res) -> Chart:
    """
    Linear bending stress over the depth at the section of maximum |M| (strong axis, tension +), y from the
    neutral axis. Composite sections: one line per material, σ = n M (y_n − y)/I_eq over the heights the
    material spans, so the stress jumps by the modular ratio where materials meet.
    """
    x0 = res.x_max_moment
    M = float(np.interp(x0, res.x_internal, res.moment))
    y = [-section.c_bottom, section.c_top]
    parts = res.stress_parts or [{"material": "", "n": 1.0, "y_min": 0.0, "y_max": section.height}]
    by_mat: dict[str, list] = {}
    for p in parts:
        lo, hi = p["y_min"] - section.CoG_y, p["y_max"] - section.CoG_y
        n, a, b = by_mat.get(p["material"], (p["n"], lo, hi))
        by_mat[p["material"]] = (n, min(a, lo), max(b, hi))
    colors = [ORANGE, ACCENT, PRIMARY, "#7C3AED", "#DB2777"]
    series = []
    for k, (mat, (n, lo, hi)) in enumerate(by_mat.items()):
        name = "Bending stress" if len(by_mat) == 1 else f"Bending stress ({mat})"
        series.append(Series(name, [-n * M * v / section.Iyy for v in (lo, hi)], [lo, hi], fill=True,
                             color=colors[k % len(colors)]))
    series.append(Series("Neutral axis", [0.0, 0.0], y, dash=True, color=BLUE))
    return Chart("bending_stress", f"Bending stress across the section at x = {x0:.3g} m (tension +)",
                 "Stress", "Pa", "y", "m", series=series)


def torsion_charts(res, section=None) -> list[Chart]:
    """Twist (and Saint-Venant-only twist), torque split, bimoment (restrained warping) and the section.

    ``section``: a CrossSection, or for a drawn section {"nodes": [(x2, x3)], "walls": [(i, j)], "SC": (x2, x3)}.
    """
    restrained = res.mode == "restrained" and res.C_T > 0
    twist = [Series("Twist ϑ", res.x, res.theta, color=PRIMARY)]
    if restrained:
        twist[0].name = "With warping restraint"
        twist.append(Series("Saint-Venant only", res.x, res.theta_sv, dash=True, color=ACCENT))
    charts = [
        Chart("twist", "Twist along the member", "x", "m", "Twist", "rad", series=twist),
        Chart("torque", "Torque split T = M_SV + M_B", "x", "m", "Torque", "N·m", series=[
            Series("T total", res.x, res.T_total, color="#0F172A"),
            Series("M_SV (Saint-Venant)", res.x, res.M_sv, fill=True, color=BLUE),
            Series("M_B (warping)", res.x, res.M_b, fill=True, color=ORANGE),
        ]),
    ]
    if restrained:
        charts.append(Chart("bimoment", "Bimoment B = −E C_T ϑ''", "x", "m", "B", "N·m^2",
                            series=[Series("Bimoment", res.x, res.bimoment, fill=True, color=ORANGE)]))
    if isinstance(section, dict):
        P = section["nodes"]
        series = [Series(f"Wall {k}", [P[i][0], P[j][0]], [-P[i][1], -P[j][1]], color=PRIMARY)
                  for k, (i, j) in enumerate(section["walls"])]
        series.append(Series("Shear centre", [section["SC"][0]], [-section["SC"][1]], mode="markers", color=ORANGE))
        charts.append(Chart("section", "Cross-section (mid-lines)", "x2", "m", "−x3 (up)", "m", equal_aspect=True,
                            series=series))
    elif section is not None:
        charts.append(section_charts(section)[0])
    return charts
