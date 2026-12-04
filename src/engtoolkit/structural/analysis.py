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
from .sections import BeamGeometry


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
        extra = _varying_stresses(beam, BeamGeometry.uniform(shape, beam.material, beam.length), xi, M)
        st.update({k: extra[k] for k in _UNIFORM_EXTRAS})
        sec = dict(section=shape.name, c_top=float(shape.c_top), c_bottom=float(shape.c_bottom))
    else:
        st = _varying_stresses(beam, geo, xi, M, sides)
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
