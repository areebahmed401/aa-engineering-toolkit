"""
One-call beam analysis: checks static determinacy, picks equilibrium or FEM, and returns
reactions, diagrams and peak stresses.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from engtoolkit.core.results import Result, rfield

from .determinate import DeterminateSolver
from .fem import FEMSolver
from .loads import DistributedLoad, static_determinacy
from .sections import BeamGeometry, net_section


@dataclass
class BeamAnalysisResult(Result):
    verdict: str = rfield("", "Determinacy")
    method: str = rfield("", "Method used")
    degree_of_indeterminacy: int = rfield("", "Degree of indeterminacy")
    Ay: float = rfield("N", "Left vertical reaction", default=math.nan)
    MA: float = rfield("N·m", "Left moment reaction", default=math.nan)
    By: float = rfield("N", "Right vertical reaction", default=math.nan)
    MB: float = rfield("N·m", "Right moment reaction", default=math.nan)
    max_deflection: float = rfield("m", "Max |deflection|", default=math.nan)
    max_moment: float = rfield("N·m", "Max |bending moment|", default=math.nan)
    max_shear: float = rfield("N", "Max |shear force|", default=math.nan)
    max_bending_stress: float = rfield("Pa", "Max bending stress", default=math.nan)
    utilisation: float = rfield("", "Utilisation: max of tension and compression", default=math.nan)
    x_max_deflection: float = rfield("m", "Position of max |deflection|", default=math.nan)
    x_max_moment: float = rfield("m", "Position of max |moment| (max bending stress)", default=math.nan)
    x_max_shear: float = rfield("m", "Position of max |shear|", default=math.nan)
    yield_strength: float = rfield("Pa", "Yield strength", default=math.nan)
    section: str = rfield("", "Section", default="")
    c_top: float = rfield("m", "Centroid to top fibre", default=math.nan)
    c_bottom: float = rfield("m", "Centroid to bottom fibre", default=math.nan)
    # Per material part (composite sections: one part per wall), σ = n M (y_n − y)/I_eq, tension positive
    max_tension: float = rfield("Pa", "Max tensile bending stress", default=math.nan)
    x_max_tension: float = rfield("m", "Position of max tension", default=math.nan)
    tension_part: str = rfield("", "Part with max tension", default="")
    utilisation_tension: float = rfield("", "Tension utilisation max σt/f_t (over parts)", default=math.nan)
    max_compression: float = rfield("Pa", "Max compressive bending stress (magnitude)", default=math.nan)
    x_max_compression: float = rfield("m", "Position of max compression", default=math.nan)
    compression_part: str = rfield("", "Part with max compression", default="")
    utilisation_tension_part: str = rfield("", "Part governing the tension utilisation (max σt/f_t)", default="")
    utilisation_compression_part: str = rfield("", "Part governing the compression utilisation (max |σc|/f_c)",
                                               default="")
    utilisation_compression: float = rfield("", "Compression utilisation max |σc|/f_c (over parts)",
                                            default=math.nan)
    y_max_tension: float = rfield("m", "Height of max tension (side-view elevation)", default=math.nan)
    y_max_compression: float = rfield("m", "Height of max compression (side-view elevation)", default=math.nan)
    mass_total: float = rfield("kg", "Total mass", default=math.nan)
    y_neutral: float = rfield("m", "Neutral axis height from bottom", default=math.nan)
    stress_parts: list = rfield("", "Section parts {name, material, n, y_min, y_max, f_t, f_c} (heights from "
                                "bottom)", default_factory=list, summary=False)
    x: list = rfield("m", "x (deflection)", default_factory=list, summary=False)
    deflection: list = rfield("m", "Deflection", default_factory=list, summary=False)
    slope: list = rfield("rad", "Slope", default_factory=list, summary=False)
    x_internal: list = rfield("m", "x (internal forces)", default_factory=list, summary=False)
    shear: list = rfield("N", "Shear force", default_factory=list, summary=False)
    moment: list = rfield("N·m", "Bending moment", default_factory=list, summary=False)
    # Strong-axis (Iyy) bending only, tension positive; sagging M > 0 compresses the top fibre.
    # Unsymmetric sections (Z, L) also have Iyz and would bend about a tilted axis: not captured here.
    sigma_top: list = rfield("Pa", "Top fibre bending stress", default_factory=list, summary=False)
    sigma_bottom: list = rfield("Pa", "Bottom fibre bending stress", default_factory=list, summary=False)
    # Along the span (x_internal grid): largest tension and largest |compression| over the depth
    sigma_tension_env: list = rfield("Pa", "Max tension over the depth", default_factory=list, summary=False)
    sigma_compression_env: list = rfield("Pa", "Max |compression| over the depth", default_factory=list,
                                         summary=False)
    # Section properties along the span (net of web openings; segment boundaries appear twice)
    x_props: list = rfield("m", "x (section properties)", default_factory=list, summary=False)
    A_x: list = rfield("m^2", "Net geometric area", default_factory=list, summary=False)
    EI_x: list = rfield("N·m^2", "Bending stiffness E·I", default_factory=list, summary=False)
    y_neutral_x: list = rfield("m", "Neutral axis elevation", default_factory=list, summary=False)
    y_top_x: list = rfield("m", "Top edge elevation", default_factory=list, summary=False)
    y_bottom_x: list = rfield("m", "Bottom edge elevation", default_factory=list, summary=False)
    stress_map: dict = rfield("Pa", "Side-view bending stress {x, y, sigma[y][x]} (null: no material)",
                              default_factory=dict, summary=False)
    elevation: list = rfield("m", "Side outline polygons [[x, y], ...] per segment", default_factory=list,
                             summary=False)
    holes_outline: list = rfield("m", "Web opening polygons [[x, y], ...]", default_factory=list, summary=False)
    # capacity vs demand along the beam (net section at each x of x_internal; first yield, elastic)
    load_factor: float = rfield("", "Load factor to first yield (bending or shear): 1/max u", default=math.nan)
    u_mean: float = rfield("", "Mean utilisation along the span (mass-weighted)", default=math.nan)
    mass_underused: float = rfield("kg", "Mass of the stretches with u < 0.5", default=math.nan)
    governing: str = rfield("", "Check governing max u (bending or shear)", default="")
    sigma_t_x: list = rfield("Pa", "Max tensile bending stress at x", default_factory=list, summary=False)
    sigma_c_x: list = rfield("Pa", "Max |compressive| bending stress at x", default_factory=list, summary=False)
    f_t_x: list = rfield("Pa", "Tension limit f_t of the part governing the tension side at x",
                         default_factory=list, summary=False)
    f_c_x: list = rfield("Pa", "Compression limit f_c of the part governing the compression side at x",
                         default_factory=list, summary=False)
    M_Rd_pos_x: list = rfield("N·m", "Elastic moment capacity, sagging (first part at f_t or f_c)",
                              default_factory=list, summary=False)
    M_Rd_neg_x: list = rfield("N·m", "Elastic moment capacity, hogging (magnitude)", default_factory=list,
                              summary=False)
    tau_x: list = rfield("Pa", "Max elastic shear stress V·S/(I·b) at x", default_factory=list, summary=False)
    V_Rd_x: list = rfield("N", "Elastic shear capacity: |V| at which τ reaches f_y/√3", default_factory=list,
                          summary=False)
    u_bending_x: list = rfield("", "Bending utilisation max(σt/f_t, σc/f_c)", default_factory=list,
                               summary=False)
    u_shear_x: list = rfield("", "Shear utilisation τ/(f_y/√3)", default_factory=list, summary=False)
    u_x: list = rfield("", "Utilisation max(u_bending, u_shear)", default_factory=list, summary=False)

    def plot(self):
        from .plots import beam_results_plot
        return beam_results_plot(self.x, self.deflection, self.slope, self.x_internal, self.shear, self.moment)


def analyze_beam(beam, theory: str = "EB", n_elem: int = 200, force_fem: bool = False) -> BeamAnalysisResult:
    """
    Analyse a single-span beam.

    Statically determinate beams with Euler-Bernoulli theory are solved by equilibrium;
    indeterminate beams, Timoshenko theory (``theory="TB"``) or ``force_fem=True`` use FEM.
    """
    degree = static_determinacy(beam)
    if degree < 0:
        raise ValueError(f"Beam is a mechanism (degree {degree}): add supports so it can carry load")

    if degree == 0:
        verdict = "Statically determinate: equilibrium (ΣFy = 0, ΣM = 0) gives the reactions"
    else:
        verdict = f"Statically indeterminate to degree {degree}: compatibility needed, FEM required"

    use_equilibrium = (degree == 0 and theory == "EB" and not force_fem
                       and DeterminateSolver.supports(beam.left_end, beam.right_end))
    geo = getattr(beam, "geometry", None)
    sides = None
    if geo is not None:
        x, v, theta, xi, V, M, R, method, sides = _solve_varying(beam, geo, theory, n_elem, use_equilibrium)
    elif use_equilibrium:
        solver = DeterminateSolver(beam)
        R = solver.reactions()
        xi, V, M = solver.shear_moment(n_elem * 2 + 1)
        x, theta, v = solver.deflection(n_elem * 2 + 1)
        method = "Equilibrium (closed form) + double integration of EI v'' = M"
    else:
        solver = FEMSolver(beam, n_elem, theory=theory)
        solver.solve()
        R = solver.reactions()
        x, v = solver.deflection()
        theta = solver.rotation()[1]
        xi, V, M = solver.bending_moment_shear()
        method = f"FEM ({'Euler-Bernoulli' if theory == 'EB' else 'Timoshenko'}, {n_elem} elements)"

    shape = beam.shape
    v, V, M = np.asarray(v), np.asarray(V), np.asarray(M)
    xi = np.asarray(xi)
    i_v, i_V, i_M = int(np.argmax(np.abs(v))), int(np.argmax(np.abs(V))), int(np.argmax(np.abs(M)))
    M_max = float(abs(M[i_M]))
    fy = beam.material.yield_strength
    if geo is None:
        st = _part_stresses(beam, M, xi)
        uni = BeamGeometry.uniform(shape, beam.material, beam.length)
        extra = _varying_stresses(beam, uni, xi, M)
        st.update({k: extra[k] for k in _UNIFORM_EXTRAS})
        st.update(_capacity(uni, xi, V, M))
        sec = dict(section=shape.name, c_top=float(shape.c_top), c_bottom=float(shape.c_bottom))
    else:
        st = _varying_stresses(beam, geo, xi, M, sides)
        st.update(_capacity(geo, xi, V, M, sides))
        sec = {k: st.pop(k) for k in ("section", "c_top", "c_bottom")}
    return BeamAnalysisResult(
        verdict=verdict, method=method, degree_of_indeterminacy=degree,
        Ay=R.get("Ay", math.nan), MA=R.get("MA", math.nan), By=R.get("By", math.nan), MB=R.get("MB", math.nan),
        max_deflection=float(abs(v[i_v])), max_moment=M_max, max_shear=float(abs(V[i_V])),
        max_bending_stress=max(st["max_tension"], st["max_compression"]),
        x_max_deflection=float(np.asarray(x)[i_v]), x_max_moment=float(xi[i_M]),
        x_max_shear=float(xi[i_V]), yield_strength=fy or math.nan, **sec,
        x=np.asarray(x).tolist(), deflection=np.asarray(v).tolist(), slope=np.asarray(theta).tolist(),
        x_internal=xi.tolist(), shear=np.asarray(V).tolist(), moment=np.asarray(M).tolist(), **st,
    )


# Fields a uniform beam takes from the along-the-span evaluation (the others keep the prismatic formulas)
_UNIFORM_EXTRAS = ("y_max_tension", "y_max_compression", "sigma_tension_env", "sigma_compression_env",
                   "stress_map", "x_props", "A_x", "EI_x", "y_neutral_x", "y_top_x", "y_bottom_x", "elevation",
                   "holes_outline", "mass_total")


def _mesh(L: float, breaks, spans, n_elem: int) -> np.ndarray:
    """
    FEM nodes with element boundaries at ``breaks`` (segment ends, opening edges, load positions) and about
    ``n_elem`` elements spread by length, three times denser inside the openings ``spans``. Every interval
    between breaks gets at least one element, so the total can exceed n_elem only with more breaks than that.
    """
    pts = sorted({0.0, float(L), *(float(b) for b in breaks if 0 < b < L)})
    xs = [pts[0]]
    for p in pts[1:]:
        if p - xs[-1] > 1e-9 * L:
            xs.append(p)
    xs[-1] = float(L)
    w = []
    for a, b in zip(xs[:-1], xs[1:]):
        mid = (a + b) / 2
        w.append((b - a) * (3.0 if any(s0 <= mid <= s1 for s0, s1 in spans) else 1.0))
    raw = [n_elem * wi / sum(w) for wi in w]
    cnt = [max(1, int(r)) for r in raw]
    for i in sorted(range(len(raw)), key=lambda i: int(raw[i]) - raw[i])[:max(n_elem - sum(cnt), 0)]:
        cnt[i] += 1
    nodes = [xs[0]]
    for (a, b), c in zip(zip(xs[:-1], xs[1:]), cnt):
        nodes.extend(np.linspace(a, b, c + 1)[1:].tolist())
    return np.array(nodes)


def _solve_varying(beam, geo, theory: str, n_elem: int, use_equilibrium: bool):
    """
    Section varying along the span: FEM with EI(x) (GA(x)) per element for the deflection; reactions, shear
    and moment from equilibrium when the beam is determinate (Euler-Bernoulli), else from the FEM.
    """
    L = beam.length
    load_x = []
    for ld in beam.loads:
        load_x += [ld.x1, ld.x2 if ld.x2 is not None else L] if isinstance(ld, DistributedLoad) else [ld.x]
    nodes = _mesh(L, geo.breakpoints() + load_x, geo.hole_spans(), n_elem)
    mat = beam.material
    fem = FEMSolver(beam, theory=theory, x_nodes=nodes, stiffness=geo.stiffness(mat.E, mat.G))
    fem.solve()
    x, v = fem.deflection()
    theta = fem.rotation()[1]
    if use_equilibrium:
        solver = DeterminateSolver(beam)
        R = solver.reactions()
        xi, V, M = solver.shear_moment(x=np.unique(np.concatenate([np.linspace(0, L, 2 * n_elem + 1), nodes])))
        return x, v, theta, xi, V, M, R, ("Equilibrium (reactions, shear, moment) + FEM deflection with EI(x), "
                                          f"{fem.n_elem} elements"), None
    xi, V, M = fem.bending_moment_shear()
    name = "Euler-Bernoulli" if theory == "EB" else "Timoshenko"
    return (x, v, theta, xi, V, M, fem.reactions(), f"FEM ({name}, {fem.n_elem} elements, EI(x) per element)",
            [1, -1] * fem.n_elem)


def _varying_stresses(beam, geo, xi, M, sides=None, nx: int = 300, ny: int = 80) -> dict:
    """
    Bending stresses along the span: at each x the net section (segment, taper, openings) with
    σ_i(x, y) = n_i M(x) (y_n(x) − y)/I_eq(x) on every part where it has material (tension positive). Each
    part's extremes are at the ends of its material intervals. Max tension / compression with x, the
    side-view height y (global elevation) and the part; utilisations max σt/f_t and |σc|/f_c over the parts
    (by part name across the span); top/bottom fibre stresses, envelopes, the side-view stress map and the
    property arrays. ``sides`` (+1/−1 per x) picks the segment at a boundary (FEM element ends: −1).
    """
    xi, M = np.asarray(xi, dtype=float), np.asarray(M, dtype=float)
    n = len(xi)
    sides = sides or [1] * n
    t_env, c_env, s_top, s_bot = (np.zeros(n) for _ in range(4))
    best_t, best_c = [-math.inf, 0.0, 0.0, ""], [-math.inf, 0.0, 0.0, ""]
    ut, uc, f_nan = {}, {}, [False, False]
    for k in range(n):
        x, side = float(xi[k]), sides[k]
        net = geo.net(x, side)
        yb = geo.y_bottom(x, side)
        I, yn = net.Iyy, net.y_n
        tk = ck = 0.0
        for p in net.parts:
            a = p["n"] * M[k] / I
            pt = pc = 0.0
            for iv in p["intervals"]:
                for y in iv:
                    s = float(a * (yn - y))
                    if s > best_t[0]:
                        best_t = [s, x, yb + y, p["name"]]
                    if -s > best_c[0]:
                        best_c = [-s, x, yb + y, p["name"]]
                    pt, pc = max(pt, s), max(pc, -s)
            tk, ck = max(tk, pt), max(ck, pc)
            for d, val, f, j in ((ut, pt, p["f_t"], 0), (uc, pc, p["f_c"], 1)):
                if math.isnan(f):
                    f_nan[j] = True
                else:
                    d[p["name"]] = max(d.get(p["name"], 0.0), val / f)
        t_env[k], c_env[k] = tk, ck
        top = max(net.parts, key=lambda q: (q["y_max"], abs(q["n"])))
        bot = min(net.parts, key=lambda q: (q["y_min"], -abs(q["n"])))
        s_top[k] = top["n"] * M[k] * (yn - top["y_max"]) / I
        s_bot[k] = bot["n"] * M[k] * (yn - bot["y_min"]) / I
    gov_t = max(ut.items(), key=lambda u: u[1]) if ut and not f_nan[0] else ("", math.nan)
    gov_c = max(uc.items(), key=lambda u: u[1]) if uc and not f_nan[1] else ("", math.nan)
    i_M = int(np.argmax(np.abs(M)))
    ref = geo.net(float(xi[i_M]), sides[i_M])
    parts = [{"name": p["name"], "material": p["material"].name, "n": p["n"], "y_min": p["y_min"],
              "y_max": p["y_max"], "f_t": float(p["f_t"]), "f_c": float(p["f_c"])} for p in ref.parts]
    u_t, u_c = gov_t[1], gov_c[1]
    return dict(
        max_tension=max(best_t[0], 0.0), x_max_tension=best_t[1], y_max_tension=best_t[2],
        tension_part=best_t[3], utilisation_tension=u_t,
        max_compression=max(best_c[0], 0.0), x_max_compression=best_c[1], y_max_compression=best_c[2],
        compression_part=best_c[3], utilisation_compression=u_c,
        utilisation_tension_part=gov_t[0], utilisation_compression_part=gov_c[0],
        utilisation=math.nan if math.isnan(u_t + u_c) else max(u_t, u_c),
        y_neutral=float(ref.y_n), stress_parts=parts, section=geo.name,
        c_top=float(ref.height - ref.y_n), c_bottom=float(ref.y_n),
        sigma_top=s_top.tolist(), sigma_bottom=s_bot.tolist(),
        sigma_tension_env=t_env.tolist(), sigma_compression_env=c_env.tolist(),
        stress_map=_stress_map(geo, xi, M, nx, ny), **geo.property_arrays(),
    )


SQRT3 = math.sqrt(3.0)


def _capacity(geo, xi, V, M, sides=None) -> dict:
    """
    Capacity against demand along the span, at each x of the internal-force grid on the net section there
    (segment, taper, openings, composite parts each with its own n and strengths), elastic, first yield:
    - bending: σ = n M (y_n − y)/I_eq at every part's material edges; M_Rd± = the |M| at which the first fibre
      reaches its part's f_t (tension side) or f_c (compression side), for sagging (+) and hogging (−);
      u_bending = |M|/M_Rd of the sign of M (= max σt/f_t, σc/f_c);
    - shear: τ = V S/(I b) at the critical height (see :func:`_shear_unit`), V_Rd = the |V| at which τ reaches
      f_y/√3 (von Mises) of the part there, capped by the net shear area and, where an opening cuts the
      section, by V_Rd of the uncut section at x (an opening never raises it); u_shear = |V|/V_Rd.
    u = max(u_bending, u_shear): the two are checked separately, no combined σ–τ interaction. Summary: load
    factor 1/max u, mass-weighted mean u and the mass of the stretches with u < 0.5 (trapezoids on the grid).
    """
    xi, V, M = (np.asarray(a, dtype=float) for a in (xi, V, M))
    n = len(xi)
    sides = sides or [1] * n
    cache: dict = {}
    cols = {k: np.zeros(n) for k in ("st", "sc", "ft", "fc", "Mp", "Mn", "tau", "VRd", "m")}
    for k in range(n):
        net = geo.net(float(xi[k]), sides[k])
        key = (id(net.section), tuple(net.bands))
        if key not in cache:
            tau_u, V_Rd = _shear_unit(net)
            if net.bands:  # an opening never raises V_Rd above that of the uncut section at x
                gross = (id(net.section), ())
                if gross not in cache:
                    g = net_section(net.section, geo.material)
                    cache[gross] = (_bending_unit(g, 1), _bending_unit(g, -1), _shear_unit(g))
                V_g = cache[gross][2][1]
                V_Rd = V_Rd if math.isnan(V_Rd) or math.isnan(V_g) else min(V_Rd, V_g)
            cache[key] = (_bending_unit(net, 1), _bending_unit(net, -1), (tau_u, V_Rd))
        pos, neg, (tau_u, V_Rd) = cache[key]
        t_u, c_u, _, f_t, f_c = pos if M[k] >= 0 else neg
        cols["st"][k], cols["sc"][k] = abs(M[k]) * t_u, abs(M[k]) * c_u
        cols["ft"][k], cols["fc"][k] = f_t, f_c
        cols["Mp"][k], cols["Mn"][k] = pos[2], neg[2]
        cols["tau"][k], cols["VRd"][k] = abs(V[k]) * tau_u, V_Rd
        cols["m"][k] = net.mass_per_m
    with np.errstate(divide="ignore", invalid="ignore"):
        u_b = np.abs(M) / np.where(M >= 0, cols["Mp"], cols["Mn"])
        u_s = np.abs(V) / cols["VRd"]
    u_b[np.abs(M) == 0] = 0.0
    u_s[np.abs(V) == 0] = 0.0
    u = np.maximum(u_b, u_s)  # NaN (a part without strengths) propagates
    i = int(np.argmax(u)) if not np.isnan(u).any() else -1
    u_max = float(u[i]) if i >= 0 else math.nan
    w = np.diff(xi) * (cols["m"][1:] + cols["m"][:-1]) / 2  # mass of each grid interval
    u_mid = (u[1:] + u[:-1]) / 2
    mass = float(w.sum())
    return dict(
        load_factor=math.inf if u_max == 0 else 1 / u_max,
        u_mean=float(w @ u_mid / mass) if mass > 0 else math.nan,
        mass_underused=float(w[u_mid < 0.5].sum()) if i >= 0 else math.nan,
        governing="" if not u_max > 0 else ("bending" if u_b[i] >= u_s[i] else "shear"),
        sigma_t_x=cols["st"].tolist(), sigma_c_x=cols["sc"].tolist(), f_t_x=cols["ft"].tolist(),
        f_c_x=cols["fc"].tolist(), M_Rd_pos_x=cols["Mp"].tolist(), M_Rd_neg_x=cols["Mn"].tolist(),
        tau_x=cols["tau"].tolist(), V_Rd_x=cols["VRd"].tolist(), u_bending_x=u_b.tolist(),
        u_shear_x=u_s.tolist(), u_x=u.tolist(),
    )


def _bending_unit(net, d: int) -> tuple[float, float, float, float, float]:
    """
    For a unit moment of sign ``d`` (+1 sagging, −1 hogging): max tension and max |compression| over the parts'
    material edges, the elastic moment capacity M_Rd (the |M| at which the first fibre reaches its part's f_t or
    f_c; NaN if a stressed part has no strength) and f_t / f_c of the parts that govern each side.
    """
    t_max = c_max = 0.0
    r_t = r_c = math.inf
    f_t = f_c = math.nan
    for p in net.parts:
        for iv in p["intervals"]:
            for y in iv:
                s = d * p["n"] * (net.y_n - y) / net.Iyy
                if s > 0:
                    t_max = max(t_max, s)
                    r = p["f_t"] / s
                    if math.isnan(r) or r < r_t:
                        r_t, f_t = r, p["f_t"]
                elif s < 0:
                    c_max = max(c_max, -s)
                    r = p["f_c"] / -s
                    if math.isnan(r) or r < r_c:
                        r_c, f_c = r, p["f_c"]
    M_Rd = math.nan if math.isnan(r_t) or math.isnan(r_c) else min(r_t, r_c)
    return t_max, c_max, M_Rd, f_t, f_c


def _shear_unit(net) -> tuple[float, float]:
    """
    Max elastic shear stress per unit shear force and the elastic shear capacity V_Rd of a net section.

    Drawn thin-walled sections without openings: shear flow t(s) on the wall mid-lines for Q3 = 1 (unsymmetric
    bending, closed cells closed by ϑ' = 0; transformed thickness n h for composite walls), τ = |t|/h per wall.
    Other sections (and drawn ones cut by an opening): Jourawski on horizontal cuts, τ(y) = V S(y)/(I b(y))
    with S the transformed first moment (Σ n_i ∫(y − y_n) dA) of the net material above y and b the real net
    width at y (polygon chords, the openings removing their band), at the neutral axis, a grid over the depth
    and just inside every part and opening edge. V_Rd = min over the cuts of f_y/√3 / τ per unit V, f_y of the
    part(s) at that height. NaN if a part has no yield strength.

    V_Rd is further capped by the net shear-area capacity (:func:`_shear_area_capacity`): Jourawski alone rises
    over a web opening, as the opening removes the material around the neutral axis (``_capacity`` also caps
    it by the uncut section). For sections without openings the Jourawski value is already the lower one.
    """
    from .sections import ThinWalledSection
    sec = net.section
    out = None
    if isinstance(sec, ThinWalledSection) and not net.bands:
        try:
            out = _shear_unit_walls(net)
        except ValueError:  # e.g. all walls on one line: fall back to the cuts
            pass
    tau_u, V_Rd = out or _shear_unit_cuts(net)
    V_net = _shear_area_capacity(net)
    return tau_u, V_Rd if math.isnan(V_Rd) or math.isnan(V_net) else min(V_Rd, V_net)


def _shear_area_capacity(net) -> float:
    """
    Net shear-area capacity Σ (f_y,part/√3) A_v,net,part (real areas, not transformed): for I, H, C, Z and T
    sections the web thickness × the web height left by the openings; for other shapes (rectangle, tube,
    circle, drawn sections) the whole net material area at x, per part.
    """
    from .sections import TBeam, _clip_band, _FlangedSection, _material_rings, _ring_integrals, _subtract_bands
    sec, bands = net.section, net.bands
    if isinstance(sec, _FlangedSection):
        lo = 0.0 if isinstance(sec, TBeam) else sec.ft  # T: web at the bottom; I, C, Z: between flanges
        h = sum(b - a for a, b in _subtract_bands(lo, lo + sec.wh, bands))
        return (net.parts[0]["material"].yield_strength or math.nan) / SQRT3 * sec.wt * h
    areas = [0.0] * len(net.parts)
    for ring, sign, k in _material_rings(sec):
        for a, b in _subtract_bands(0.0, net.height, bands):
            pts = _clip_band(ring, a, b)
            if len(pts) >= 3:
                areas[k] += sign * _ring_integrals(pts)[0]
    return sum((p["material"].yield_strength or math.nan) / SQRT3 * A for p, A in zip(net.parts, areas))


def _shear_unit_walls(net) -> tuple[float, float]:
    from .thin_walled import shear_flow
    sec = net.section
    mats = [p["material"] for p in net.parts]  # one part per wall
    g = [m.G / sec.material.G for m in mats] if sec.material is not None else [1.0] * len(mats)
    walls = [(i, j, h * nk, gk / nk) for (i, j, h), nk, gk in zip(sec.walls, sec.n, g)]
    sf = shear_flow(sec.nodes, walls, Q2=0.0, Q3=1.0, n_samples=21)
    tau_max, V_Rd = 0.0, math.inf
    for wd, (_, _, h), m in zip(sf.walls, sec.walls, mats):
        tau = max(abs(t) for t in wd["t_total"]) / h
        tau_max = max(tau_max, tau)
        if tau > 0:
            V_Rd = min(V_Rd, (m.yield_strength or math.nan) / SQRT3 / tau)
    return tau_max, V_Rd


def _chord(ring, y: float) -> float:
    """Total length of the polygon's intersection with the horizontal line at y (even-odd rule)."""
    zs = []
    for k in range(len(ring)):
        (z0, y0), (z1, y1) = ring[k - 1], ring[k]
        if (y0 > y) != (y1 > y):
            zs.append(z0 + (y - y0) / (y1 - y0) * (z1 - z0))
    zs.sort()
    return sum(zs[k + 1] - zs[k] for k in range(0, len(zs) - 1, 2))


def _shear_unit_cuts(net) -> tuple[float, float]:
    from .sections import _clip_band, _material_rings, _ring_integrals, _subtract_bands
    H, I, y_n, bands = net.height, net.Iyy, net.y_n, net.bands
    rings = []
    for ring, sign, k in _material_rings(net.section):
        solid = sign * (1.0 if _ring_integrals(ring)[0] > 0 else -1.0)
        rings.append((ring, sign, net.parts[k]["n"], solid))

    def first_moment_above(y):
        S = 0.0
        for lo, hi in _subtract_bands(y, H, bands):
            for ring, sign, nk, _ in rings:
                pts = _clip_band(ring, lo, hi)
                if len(pts) >= 3:
                    v = _ring_integrals(pts)
                    S += sign * nk * (v[2] - y_n * v[0])
        return S

    eps = 1e-6 * H
    ys = {y_n, *np.linspace(0.0, H, 49)[1:-1].tolist()}
    for p in net.parts:
        for lo, hi in p["intervals"]:
            ys |= {lo + eps, hi - eps}
    for lo, hi in bands:
        ys |= {lo - eps, hi + eps}
    tau_max, V_Rd = 0.0, math.inf
    for y in sorted(ys):
        if not 0 < y < H or any(lo < y < hi for lo, hi in bands):
            continue
        b = sum(solid * _chord(ring, y) for ring, _, _, solid in rings)
        if b <= 1e-9 * H:
            continue
        tau = abs(first_moment_above(y)) / (I * b)
        tau_max = max(tau_max, tau)
        fy = min(((p["material"].yield_strength or math.nan) for p in net.parts
                  if any(lo <= y <= hi for lo, hi in p["intervals"])), default=math.nan)
        if tau > 0:
            r = fy / SQRT3 / tau
            V_Rd = r if math.isnan(r) or math.isnan(V_Rd) else min(V_Rd, r)
    return tau_max, V_Rd


def _stress_map(geo, xi, M, nx: int, ny: int) -> dict:
    """σ(x, y) on an nx × ny grid over the span and the side-view height (global elevation); None where
    there is no material. Where parts of different modulus share a height, the stiffest one is shown."""
    xs, ys = np.linspace(0, geo.L, nx), np.linspace(0, geo.H_max, ny)
    Ms = np.interp(xs, xi, M)
    sigma = np.full((ny, nx), np.nan)
    eps = 1e-9 * geo.H_max
    for j, x in enumerate(xs):
        net = geo.net(float(x))
        yl = ys - geo.y_bottom(float(x))
        best = np.full(ny, -1.0)
        for p in net.parts:
            inside = np.zeros(ny, dtype=bool)
            for lo, hi in p["intervals"]:
                inside |= (yl >= lo - eps) & (yl <= hi + eps)
            take = inside & (abs(p["n"]) > best)
            sigma[take, j] = p["n"] * Ms[j] * (net.y_n - yl[take]) / net.Iyy
            best[take] = abs(p["n"])
    return {"x": xs.tolist(), "y": ys.tolist(),
            "sigma": [[None if math.isnan(v) else v for v in row] for row in sigma.tolist()]}


def _part_stresses(beam, M: np.ndarray, xi: np.ndarray) -> dict:
    """
    Bending stresses per section part (transformed-section theory, perfect bond): σ_i(x, y) =
    n_i M(x) (y_n − y)/I_eq, y_n the modulus-weighted centroid, I_eq = Iyy in the reference (beam) material.
    Tension positive; sagging M > 0 compresses the top. Each part's extremes are at its y_min / y_max. Max
    tension / compression are the largest stresses over all parts and x; the utilisations are the largest
    σt/f_t and |σc|/f_c over the parts (each part with its own strengths), ``utilisation`` the larger of the two.
    """
    shape = beam.shape
    I, y_n = shape.Iyy, shape.CoG_y
    parts, ut, uc = [], [], []
    best_t = best_c = (-math.inf, 0, "")
    for p in shape.stress_parts():
        mat = p["material"] if p["material"] is not None else beam.material
        f_t, f_c = mat.f_t or math.nan, mat.f_c or math.nan
        name = p["name"] or mat.name
        parts.append({"name": name, "material": mat.name, "n": float(p["n"]), "y_min": float(p["y_min"]),
                      "y_max": float(p["y_max"]), "f_t": float(f_t), "f_c": float(f_c)})
        s_lo = p["n"] * M * (y_n - p["y_min"]) / I  # bottom fibre of the part
        s_hi = p["n"] * M * (y_n - p["y_max"]) / I  # top fibre of the part
        smax, smin = np.maximum(s_lo, s_hi), np.minimum(s_lo, s_hi)
        kt, kc = int(np.argmax(smax)), int(np.argmin(smin))
        t, c = max(float(smax[kt]), 0.0), max(-float(smin[kc]), 0.0)
        best_t = max(best_t, (t, kt, name), key=lambda b: b[0])
        best_c = max(best_c, (c, kc, name), key=lambda b: b[0])
        ut.append((t / f_t, name))
        uc.append((c / f_c, name))
    gov_t = max(ut, key=lambda u: u[0])  # first part wins ties
    gov_c = max(uc, key=lambda u: u[0])
    u_t = math.nan if any(math.isnan(u[0]) for u in ut) else gov_t[0]
    u_c = math.nan if any(math.isnan(u[0]) for u in uc) else gov_c[0]
    # outer fibres: the part reaching the top (bottom) of the section; ties take the stiffer part
    top = max(parts, key=lambda q: (q["y_max"], abs(q["n"])))
    bot = min(parts, key=lambda q: (q["y_min"], -abs(q["n"])))
    return dict(
        max_tension=best_t[0], x_max_tension=float(xi[best_t[1]]), tension_part=best_t[2],
        utilisation_tension=u_t, max_compression=best_c[0], x_max_compression=float(xi[best_c[1]]),
        compression_part=best_c[2], utilisation_compression=u_c,
        utilisation_tension_part=gov_t[1] if not math.isnan(u_t) else "",
        utilisation_compression_part=gov_c[1] if not math.isnan(u_c) else "",
        utilisation=math.nan if math.isnan(u_t + u_c) else max(u_t, u_c),
        y_neutral=float(y_n), stress_parts=parts,
        sigma_top=(top["n"] * M * (y_n - shape.height) / I).tolist(),
        sigma_bottom=(bot["n"] * M * (y_n - bot["y_min"]) / I).tolist(),
    )
