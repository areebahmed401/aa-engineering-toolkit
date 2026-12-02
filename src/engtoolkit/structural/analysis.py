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
from .loads import static_determinacy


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
    if use_equilibrium:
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
    st = _part_stresses(beam, M, xi)
    return BeamAnalysisResult(
        verdict=verdict, method=method, degree_of_indeterminacy=degree,
        Ay=R.get("Ay", math.nan), MA=R.get("MA", math.nan), By=R.get("By", math.nan), MB=R.get("MB", math.nan),
        max_deflection=float(abs(v[i_v])), max_moment=M_max, max_shear=float(abs(V[i_V])),
        max_bending_stress=max(st["max_tension"], st["max_compression"]),
        x_max_deflection=float(np.asarray(x)[i_v]), x_max_moment=float(xi[i_M]),
        x_max_shear=float(xi[i_V]), yield_strength=fy or math.nan, section=shape.name,
        c_top=float(shape.c_top), c_bottom=float(shape.c_bottom),
        x=np.asarray(x).tolist(), deflection=np.asarray(v).tolist(), slope=np.asarray(theta).tolist(),
        x_internal=xi.tolist(), shear=np.asarray(V).tolist(), moment=np.asarray(M).tolist(), **st,
    )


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
