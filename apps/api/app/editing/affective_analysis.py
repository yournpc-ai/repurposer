"""L1 physical affective & invisible structure sensor (pure Python + NumPy, <5ms).

Provides:
- Per-frame OKLab color/luma/warmth/chroma/MovieBarcode/oversaturation analysis
- Film-level color telemetry audit (oversaturated AI slop, hue clutter, palette drift)
- Guardrail #2 unbiased visual valence (dark/light/monochrome neutral via relative delta)
- 24x24 Gaussian RBF Self-Similarity Matrix (SSM) with Foote Checkerboard novelty,
  mid-film stagnant-block detection, and bookend echo detection
- Reagan 6-shape + steady narrative arc classifier
- 0ms non-blocking pre-approval blueprint diagnostic
- Bounded in-memory cache for draft version affective telemetry (zero DB schema churn)
"""

from __future__ import annotations

import json
import math
import re
import tempfile
from collections import Counter, OrderedDict
from pathlib import Path
from typing import Any

import numpy as np

# Bounded in-memory + cross-process disk cache for pre-export draft versions keyed by (version_id, content_digest).
# Read-only presentation telemetry; never mutates CompositionContent or presentation_digest.
_VERSION_TELEMETRY_CACHE: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()
_VERSION_TELEMETRY_CACHE_MAX = 64
_DISK_CACHE_DIR = Path(tempfile.gettempdir()) / "rookie-affective-telemetry"


def _disk_cache_path(version_id: str, content_digest: str) -> Path:
    safe_vid = re.sub(r"[^A-Za-z0-9_-]", "", str(version_id))[:64]
    safe_dig = re.sub(r"[^A-Za-z0-9_-]", "", str(content_digest))[:24]
    return _DISK_CACHE_DIR / f"{safe_vid}_{safe_dig}.json"


def cache_version_affective_telemetry(
    version_id: str,
    content_digest: str,
    telemetry: dict[str, Any] | None,
) -> None:
    """Store compact measured affective telemetry for a saved draft version (in-memory + shared temp file)."""
    if not version_id or not content_digest or not isinstance(telemetry, dict):
        return
    key = (str(version_id), str(content_digest))
    _VERSION_TELEMETRY_CACHE[key] = telemetry
    _VERSION_TELEMETRY_CACHE.move_to_end(key)
    while len(_VERSION_TELEMETRY_CACHE) > _VERSION_TELEMETRY_CACHE_MAX:
        _VERSION_TELEMETRY_CACHE.popitem(last=False)
    try:
        _DISK_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        target = _disk_cache_path(version_id, content_digest)
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(telemetry, ensure_ascii=False), encoding="utf-8")
        tmp.replace(target)
    except OSError:
        pass


def get_cached_version_affective_telemetry(
    version_id: str,
    content_digest: str,
) -> dict[str, Any] | None:
    """Retrieve cached measured affective telemetry for a saved draft version if present."""
    if not version_id or not content_digest:
        return None
    key = (str(version_id), str(content_digest))
    val = _VERSION_TELEMETRY_CACHE.get(key)
    if val is not None:
        _VERSION_TELEMETRY_CACHE.move_to_end(key)
        return val
    try:
        path = _disk_cache_path(version_id, content_digest)
        if path.is_file():
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                _VERSION_TELEMETRY_CACHE[key] = loaded
                _VERSION_TELEMETRY_CACHE.move_to_end(key)
                return loaded
    except (OSError, ValueError):
        pass
    return None


def _rgb_to_hex(r: float, g: float, b: float) -> str:
    ri = int(max(0, min(255, round(r))))
    gi = int(max(0, min(255, round(g))))
    bi = int(max(0, min(255, round(b))))
    return f"#{ri:02x}{gi:02x}{bi:02x}"


def _extract_dominant_hexes(body_uint8: np.ndarray, max_colors: int = 3) -> list[str]:
    """Fast vectorized 6-bit quantized RGB bucket extraction (top distinct hexes)."""
    flat = body_uint8.reshape(-1, 3)
    if flat.size == 0:
        return []
    # Quantize 0..255 into 8 bins per channel (step 32) -> 512 buckets
    q = (flat >> 5).astype(np.int32)
    keys = (q[:, 0] << 6) | (q[:, 1] << 3) | q[:, 2]
    uniq, counts = np.unique(keys, return_counts=True)
    order = np.argsort(-counts)

    selected_rgb: list[np.ndarray] = []
    out: list[str] = []
    for idx in order[:24]:
        k = int(uniq[idx])
        mask = keys == k
        mean_rgb = flat[mask].mean(axis=0)
        if any(float(np.linalg.norm(mean_rgb - prev)) < 36.0 for prev in selected_rgb):
            continue
        selected_rgb.append(mean_rgb)
        out.append(_rgb_to_hex(float(mean_rgb[0]), float(mean_rgb[1]), float(mean_rgb[2])))
        if len(out) >= max_colors:
            break
    if not out and len(order) > 0:
        k = int(uniq[order[0]])
        mean_rgb = flat[keys == k].mean(axis=0)
        out.append(_rgb_to_hex(float(mean_rgb[0]), float(mean_rgb[1]), float(mean_rgb[2])))
    return out


def analyze_rgb_frame_oklab(arr: np.ndarray) -> dict[str, Any]:
    """Vectorized sRGB -> linear -> OKLab (L, a, b) + chroma/hue/barcode on a <=192px RGB array.

    Crops top/bottom 12% so subtitles and letterbox bars do not bias body color or MovieBarcode.
    """
    if arr is None or not isinstance(arr, np.ndarray) or arr.ndim != 3 or arr.shape[2] < 3:
        return {
            "luma": 0.5,
            "warmth": 0.0,
            "chroma": 0.0,
            "barcode_hex": "#808080",
            "dominant_hexes": ["#808080"],
            "oversaturated_ratio": 0.0,
            "dominant_hue_bin": None,
            "oklab_mean": [0.5, 0.0, 0.0],
        }

    rgb_u8 = arr[..., :3]
    h, w = rgb_u8.shape[:2]
    # Defensive stride if caller passed an unresized high-res frame
    long_edge = max(h, w)
    if long_edge > 192:
        stride = max(1, int(math.ceil(long_edge / 192.0)))
        rgb_u8 = rgb_u8[::stride, ::stride, :]
        h, w = rgb_u8.shape[:2]

    # Crop top/bottom 12% for MovieBarcode & body color (avoid subtitle/letterbox bias)
    if h >= 8:
        y0 = int(round(h * 0.12))
        y1 = max(y0 + 1, int(round(h * 0.88)))
        body = rgb_u8[y0:y1, :, :]
    else:
        body = rgb_u8

    # sRGB [0,1] -> linear RGB
    srgb = body.astype(np.float32) * (1.0 / 255.0)
    lin = np.where(
        srgb <= 0.04045,
        srgb / 12.92,
        np.power(np.maximum((srgb + 0.055) / 1.055, 0.0), 2.4),
    )

    r = lin[..., 0]
    g = lin[..., 1]
    b_ch = lin[..., 2]

    # Björn Ottosson linear sRGB -> LMS -> OKLab
    l_lms = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b_ch
    m_lms = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b_ch
    s_lms = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b_ch

    l_c = np.cbrt(np.maximum(l_lms, 0.0))
    m_c = np.cbrt(np.maximum(m_lms, 0.0))
    s_c = np.cbrt(np.maximum(s_lms, 0.0))

    L = 0.2104542553 * l_c + 0.7936177850 * m_c - 0.0040720468 * s_c
    a = 1.9779984951 * l_c - 2.4285922050 * m_c + 0.4505937099 * s_c
    b = 0.0259040371 * l_c + 0.7827717662 * m_c - 0.8086757660 * s_c

    C = np.sqrt(a * a + b * b)

    mean_L = float(np.mean(L))
    mean_a = float(np.mean(a))
    mean_b = float(np.mean(b))
    mean_C = float(np.mean(C))

    # Salience weights elevate lit/chromatic subjects over large dark-studio voids while
    # remaining mathematically invariant on solid/uniform frames.
    w_sal = (0.06 + 0.94 * np.clip(L, 0.0, 1.0) + 3.5 * C).reshape(-1)
    w_sum = float(np.sum(w_sal))
    if w_sum > 1e-6:
        sal_a = float(np.sum(a.reshape(-1) * w_sal) / w_sum)
        sal_b = float(np.sum(b.reshape(-1) * w_sal) / w_sum)
    else:
        sal_a, sal_b = mean_a, mean_b

    luma = float(np.clip(mean_L, 0.0, 1.0))
    warmth = float(np.clip((0.65 * sal_b + 0.35 * sal_a) / 0.14, -1.0, 1.0))
    chroma = float(np.clip(mean_C, 0.0, 1.0))
    oversaturated_ratio = float(np.mean(C > 0.22))

    # Dominant hue bin (0..11) or None if truly achromatic.
    # Evaluate colorful pixel area directly (not frame-mean chroma) so dark obsidian scenes
    # with crisp blue/amber subjects still register their real hue clusters instead of 0.
    dominant_hue_bin: int | None = None
    chroma_mask = C >= 0.035
    if float(np.mean(chroma_mask)) >= 0.015:
        H = np.mod(np.arctan2(b[chroma_mask], a[chroma_mask]), 2.0 * np.pi)
        bins = np.floor(H / (2.0 * np.pi / 12.0)).astype(np.int32) % 12
        weights = C[chroma_mask]
        hist = np.bincount(bins, weights=weights, minlength=12)
        if float(np.max(hist)) > 0.0:
            dominant_hue_bin = int(np.argmax(hist))

    # MovieBarcode hex: salience-weighted body RGB so dark-studio / obsidian scenes
    # (>50% dark background) still surface their real subject lighting & color arc
    # instead of collapsing to #000000, while solid/uniform frames remain exact.
    flat_rgb = body.reshape(-1, 3).astype(np.float64)
    if w_sum > 1e-6:
        bar_rgb = np.sum(flat_rgb * w_sal[:, None], axis=0) / w_sum
    else:
        bar_rgb = np.mean(flat_rgb, axis=0)
    barcode_hex = _rgb_to_hex(float(bar_rgb[0]), float(bar_rgb[1]), float(bar_rgb[2]))
    dominant_hexes = _extract_dominant_hexes(body, max_colors=3)

    return {
        "luma": round(luma, 4),
        "warmth": round(warmth, 4),
        "chroma": round(chroma, 4),
        "barcode_hex": barcode_hex,
        "dominant_hexes": dominant_hexes,
        "oversaturated_ratio": round(oversaturated_ratio, 4),
        "dominant_hue_bin": dominant_hue_bin,
        "oklab_mean": [round(mean_L, 4), round(mean_a, 4), round(mean_b, 4)],
    }


def summarize_color_telemetry(frame_stats: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Summarize film-level OKLab color audit cues (non-blocking aesthetic telemetry)."""
    if not frame_stats:
        return None
    n = len(frame_stats)
    oversat = [float(s.get("oversaturated_ratio", 0.0)) for s in frame_stats]
    oversat_mean = sum(oversat) / n
    oversat_max = max(oversat)

    hue_counts: Counter[int] = Counter(
        int(s["dominant_hue_bin"])
        for s in frame_stats
        if s.get("dominant_hue_bin") is not None
    )
    min_bin_frames = 1 if n < 6 else max(2, int(round(n * 0.06)))
    hue_cluster_count = sum(1 for _bin, cnt in hue_counts.items() if cnt >= min_bin_frames)

    # Adjacent OKLab delta-E jump across sampled frames
    ok_vecs: list[tuple[float, float, float]] = []
    for s in frame_stats:
        raw_ok = s.get("oklab_mean")
        if isinstance(raw_ok, (list, tuple)) and len(raw_ok) == 3:
            ok_vecs.append((float(raw_ok[0]), float(raw_ok[1]), float(raw_ok[2])))
        else:
            ok_vecs.append((
                float(s.get("luma", 0.5)),
                float(s.get("warmth", 0.0)) * 0.08,
                float(s.get("chroma", 0.0)) * 0.5,
            ))

    deltas: list[float] = []
    sharp_drifts = 0
    for (L1, a1, b1), (L2, a2, b2) in zip(ok_vecs, ok_vecs[1:]):
        de = math.sqrt((L2 - L1) ** 2 + (a2 - a1) ** 2 + (b2 - b1) ** 2)
        deltas.append(de)
        if de > 0.28:
            sharp_drifts += 1
    max_drift = max(deltas) if deltas else 0.0

    warnings: list[str] = []
    if oversat_mean > 0.14:
        warnings.append("oversaturated_ai_slop")
    if hue_cluster_count >= 5:
        warnings.append("hue_clutter")
    if sharp_drifts > 2:
        warnings.append("abrupt_palette_drift")

    return {
        "oversaturated_ratio": round(oversat_mean, 4),
        "oversaturated_ratio_max": round(oversat_max, 4),
        "hue_cluster_count": hue_cluster_count,
        "cross_scene_bg_drift": round(max_drift, 4),
        "warnings": warnings,
    }


def compute_visual_valence_series(frame_stats: list[dict[str, Any]]) -> list[float]:
    """Compute Guardrail #2 unbiased visual valence in [-1, 1].

    Dark/light/monochrome visual worlds stay centered via film-median relative delta
    and chroma-adaptive weighting so dark cyber/noir or monochrome films are never
    unfairly penalized as negative valence.
    """
    if not frame_stats:
        return []
    lumas = np.array([float(s.get("luma", 0.5)) for s in frame_stats], dtype=np.float64)
    warmths = np.array([float(s.get("warmth", 0.0)) for s in frame_stats], dtype=np.float64)
    chromas = np.array([float(s.get("chroma", 0.0)) for s in frame_stats], dtype=np.float64)

    med_L = float(np.median(lumas))
    med_W = float(np.median(warmths))

    # Guardrail #2: center luminance around the film's own median (never raw 2*L - 1) so
    # dark obsidian/noir worlds do not suffer a permanent negative valence bias while warm
    # amber subjects vs cool cyan scenes still separate cleanly across [-1, +1].
    w_chroma = np.clip(np.maximum(chromas / 0.05, np.abs(warmths) * 0.65), 0.0, 1.0)
    luma_centered = np.clip((lumas - med_L) * 2.5, -1.0, 1.0)
    v_abs = w_chroma * (0.75 * warmths + 0.25 * luma_centered) + (1.0 - w_chroma) * luma_centered * 0.55
    dv_rel = (
        w_chroma * (0.65 * (warmths - med_W) * 2.2 + 0.35 * (lumas - med_L) * 2.5)
        + (1.0 - w_chroma) * ((lumas - med_L) * 2.8)
    )
    v_vis = np.clip(0.40 * v_abs + 0.60 * dv_rel, -1.0, 1.0)
    return [round(float(v), 4) for v in v_vis]


def _resample_vectors(vectors: list[list[float]], target_len: int) -> np.ndarray:
    """Linearly resample a sequence of D-dimensional vectors to target_len."""
    arr = np.asarray(vectors, dtype=np.float64)
    if arr.ndim == 1:
        arr = arr[:, None]
    n = arr.shape[0]
    if n == target_len:
        return arr
    if n == 1:
        return np.repeat(arr, target_len, axis=0)
    src_x = np.linspace(0.0, 1.0, n)
    dst_x = np.linspace(0.0, 1.0, target_len)
    cols = [np.interp(dst_x, src_x, arr[:, d]) for d in range(arr.shape[1])]
    return np.stack(cols, axis=1)


def compute_ssm_structure(
    vectors_24: list[list[float]],
    duration_s: float,
    *,
    exempt_steady: bool = False,
) -> dict[str, Any]:
    """24x24 Gaussian RBF Self-Similarity Matrix + Foote Checkerboard novelty + stagnant blocks + bookend echo.

    Each vector in ``vectors_24`` is ``[arousal, (valence+1)/2, cognitive_load, motion]``.
    """
    if not vectors_24 or len(vectors_24) < 2 or duration_s <= 0.0:
        return {
            "physical_turns_s": [],
            "stagnant_block_windows": [],
            "bookend_echo": False,
            "bookend_similarity": 0.0,
        }

    N = 24
    X = _resample_vectors(vectors_24, N)

    # 24x24 Gaussian RBF similarity matrix S[i,j] = exp(-||x_i - x_j||^2 / (2 * 0.35^2))
    diff = X[:, None, :] - X[None, :, :]
    dist2 = np.sum(diff * diff, axis=-1)
    S = np.exp(-dist2 / (2.0 * (0.35 ** 2)))

    # 1. Foote Checkerboard Novelty (half-width L=3, Gaussian-tapered kernel along k=3..20)
    L = 3
    grid = np.arange(-L, L + 1, dtype=np.float64)
    uu, vv = np.meshgrid(grid, grid, indexing="ij")
    sigma_k = L / 1.5
    kernel = np.sign(uu * vv) * np.exp(-(uu * uu + vv * vv) / (2.0 * sigma_k * sigma_k))
    pos_sum = float(np.sum(kernel[kernel > 0]))
    if pos_sum > 0.0:
        kernel = kernel / pos_sum

    k_indices = list(range(3, 21))  # k = 3..20 inclusive
    nov_vals = np.zeros(len(k_indices), dtype=np.float64)
    for idx, k in enumerate(k_indices):
        patch = S[k - L : k + L + 1, k - L : k + L + 1]
        nov_vals[idx] = float(np.sum(patch * kernel))

    nov_mean = float(np.mean(nov_vals))
    nov_std = float(np.std(nov_vals))
    threshold = max(0.08, nov_mean + 1.2 * nov_std)

    physical_turns_s: list[float] = []
    for idx, k in enumerate(k_indices):
        val = float(nov_vals[idx])
        if val <= threshold:
            continue
        left_ok = idx == 0 or val >= float(nov_vals[idx - 1])
        right_ok = idx == len(k_indices) - 1 or val >= float(nov_vals[idx + 1])
        if left_ok and right_ok:
            t_s = round(((k + 0.5) / N) * duration_s, 2)
            physical_turns_s.append(t_s)

    # 2. Mid-Film Stagnant Block Detector
    stagnant_block_windows: list[dict[str, float]] = []
    if not exempt_steady and duration_s >= 14.0:
        dt = duration_s / N
        min_dur_s = max(10.0, duration_s * 0.28)
        min_bins = max(3, int(math.ceil(min_dur_s / dt)))
        # Exclude final 15% outro
        max_end_exclusive = max(min_bins, int(math.floor(N * 0.85)))
        candidates: list[tuple[int, int, float]] = []
        for i in range(0, max_end_exclusive - min_bins + 1):
            for j in range(i + min_bins - 1, max_end_exclusive):
                span = j - i + 1
                sub = S[i : j + 1, i : j + 1]
                # Internal pairwise similarity (off-diagonal mean)
                off_diag_mean = float((np.sum(sub) - span) / max(1, span * (span - 1)))
                arousal_var = float(np.var(X[i : j + 1, 0]))
                if off_diag_mean > 0.92 and arousal_var < 0.015:
                    candidates.append((i, j, off_diag_mean))

        # Keep maximal non-overlapping blocks (longest first)
        candidates.sort(key=lambda item: (-(item[1] - item[0]), -item[2], item[0]))
        occupied = [False] * N
        chosen: list[tuple[int, int, float]] = []
        for i, j, mean_sim in candidates:
            if any(occupied[b] for b in range(i, j + 1)):
                continue
            for b in range(i, j + 1):
                occupied[b] = True
            chosen.append((i, j, mean_sim))
        chosen.sort(key=lambda item: item[0])
        for i, j, mean_sim in chosen[:4]:
            start_s = round(i * dt, 2)
            end_s = round(min(duration_s, (j + 1) * dt), 2)
            stagnant_block_windows.append({
                "start_s": start_s,
                "end_s": end_s,
                "duration_s": round(max(0.0, end_s - start_s), 2),
                "mean_similarity": round(mean_sim, 3),
            })

    # 3. Bookend Echo Detector: max similarity in (i in 0..4, j in 19..23)
    bookend_sub = S[0:5, 19:24]
    bookend_similarity = round(float(np.max(bookend_sub)), 3) if bookend_sub.size else 0.0
    bookend_echo = bool(bookend_similarity > 0.86)

    return {
        "physical_turns_s": physical_turns_s[:8],
        "stagnant_block_windows": stagnant_block_windows,
        "bookend_echo": bookend_echo,
        "bookend_similarity": bookend_similarity,
    }


# Reagan's 6 canonical emotional arc shapes (12-point templates, centered & unit-normalized).
# Include an early-valley variant for man_in_a_hole (Act 2 dip at t~0.2-0.35 before climb)
# and early-peak variant for icarus so short-form 4-6 act explainers classify accurately.
def _build_reagan_templates() -> list[tuple[str, np.ndarray]]:
    raw: list[tuple[str, list[float]]] = [
        ("rags_to_riches", [-1.0, -0.82, -0.64, -0.45, -0.27, -0.09, 0.09, 0.27, 0.45, 0.64, 0.82, 1.0]),
        ("tragedy", [1.0, 0.82, 0.64, 0.45, 0.27, 0.09, -0.09, -0.27, -0.45, -0.64, -0.82, -1.0]),
        ("man_in_a_hole", [0.7, 0.3, -0.2, -0.7, -1.0, -0.9, -0.6, -0.2, 0.2, 0.6, 0.85, 1.0]),
        ("man_in_a_hole", [0.55, -0.25, -1.0, -0.55, -0.1, 0.2, 0.45, 0.7, 0.9, 1.0, 0.9, 0.8]),
        ("icarus", [-0.7, -0.3, 0.2, 0.7, 1.0, 0.9, 0.6, 0.2, -0.2, -0.6, -0.85, -1.0]),
        ("icarus", [-0.55, 0.25, 1.0, 0.55, 0.1, -0.2, -0.45, -0.7, -0.9, -1.0, -0.9, -0.8]),
        ("cinderella", [-0.5, 0.1, 0.65, 0.85, 0.4, -0.35, -0.85, -0.65, -0.1, 0.45, 0.8, 1.0]),
        ("oedipus", [0.5, -0.1, -0.65, -0.85, -0.4, 0.35, 0.85, 0.65, 0.1, -0.45, -0.8, -1.0]),
    ]
    templates: list[tuple[str, np.ndarray]] = []
    for key, vals in raw:
        v = np.asarray(vals, dtype=np.float64)
        vc = v - np.mean(v)
        norm = float(np.linalg.norm(vc))
        templates.append((key, vc / norm if norm > 1e-9 else vc))
    return templates


_REAGAN_TEMPLATES = _build_reagan_templates()


def classify_narrative_arc(
    valence_series: list[float],
    arousal_series: list[float],
) -> dict[str, Any]:
    """Classify an emotional trajectory into Reagan's 6 canonical shapes or 'steady'."""
    if not valence_series:
        return {"id": "steady", "confidence": 0.5}

    v_raw = np.asarray([float(v) for v in valence_series], dtype=np.float64)
    if v_raw.size == 1:
        return {"id": "steady", "confidence": 0.88}

    src_x = np.linspace(0.0, 1.0, v_raw.size)
    dst_x = np.linspace(0.0, 1.0, 12)
    v12 = np.interp(dst_x, src_x, v_raw)

    val_std = float(np.std(v12))
    ar_range = 0.0
    if arousal_series:
        ar_arr = np.asarray([float(a) for a in arousal_series], dtype=np.float64)
        # Tolerate both [0, 1] normalized and [1, 10] raw arousal scales
        if float(np.max(ar_arr)) > 1.5:
            ar_arr = ar_arr / 10.0
        ar_range = float(np.max(ar_arr) - np.min(ar_arr))

    if val_std < 0.14 and ar_range < 0.28:
        return {"id": "steady", "confidence": 0.88}

    vc = v12 - float(np.mean(v12))
    norm = float(np.linalg.norm(vc))
    if norm < 1e-6:
        return {"id": "steady", "confidence": 0.88}
    vn = vc / norm

    best_id = "steady"
    best_sim = -1.0
    for arc_id, tmpl in _REAGAN_TEMPLATES:
        sim = float(np.dot(vn, tmpl))
        if sim > best_sim:
            best_sim = sim
            best_id = arc_id

    conf = max(0.0, min(1.0, best_sim))
    return {"id": best_id, "confidence": round(conf, 2)}


def diagnose_blueprint_beats(arc_beats: list[dict[str, Any]]) -> dict[str, Any]:
    """0ms non-blocking pre-approval diagnostic on DirectorDocument.arc_beats.

    Respects calm/documentary arcs (max_arousal <= 6) without false warnings.
    """
    if not arc_beats:
        return {
            "arc_shape": {"id": "steady", "confidence": 0.0},
            "dynamic_range_arousal": 0,
            "has_breath": False,
        }

    arousals: list[float] = []
    valences: list[float] = []
    has_breath = False
    sustained_high_run = 0
    max_sustained_high_run = 0

    for beat in arc_beats:
        if not isinstance(beat, dict):
            continue
        raw_ar = beat.get("arousal")
        ar = float(raw_ar) if isinstance(raw_ar, (int, float)) and not isinstance(raw_ar, bool) else 5.0
        raw_val = beat.get("valence")
        val = float(raw_val) if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool) else 0.0
        arousals.append(ar)
        valences.append(val)

        breath_s = beat.get("breath_s")
        story_role = str(beat.get("story_role") or "")
        sound_role = str(beat.get("sound_role") or "")
        if (
            (isinstance(breath_s, (int, float)) and float(breath_s) > 0.0)
            or story_role == "breath"
            or sound_role in {"pure_voice", "vacuum"}
        ):
            has_breath = True

        if ar >= 8.0:
            sustained_high_run += 1
            if sustained_high_run > max_sustained_high_run:
                max_sustained_high_run = sustained_high_run
        else:
            sustained_high_run = 0

    if not arousals:
        return {
            "arc_shape": {"id": "steady", "confidence": 0.0},
            "dynamic_range_arousal": 0,
            "has_breath": has_breath,
        }

    max_ar = max(arousals)
    min_ar = min(arousals)
    dynamic_range = round(max_ar - min_ar, 2)
    arc_shape = classify_narrative_arc(valences, [a / 10.0 for a in arousals])
    is_calm_arc = max_ar <= 6.0

    warnings: list[str] = []
    # Respect low-arousal calm arcs (max_arousal <= 6): never nag calm films for peaks or breaths
    if not is_calm_arc:
        if len(arousals) >= 4 and dynamic_range < 2.0:
            warnings.append("flat_high_energy_blueprint")
        if len(arousals) >= 4 and not has_breath:
            warnings.append("no_breath_or_release_beat")
        if max_sustained_high_run >= 4:
            warnings.append("sustained_peak_fatigue")

    return {
        "arc_shape": arc_shape,
        "dynamic_range_arousal": dynamic_range,
        "has_breath": has_breath,
        **({"warnings": warnings} if warnings else {}),
    }


# Krumhansl-Schmuckler tonal hierarchy templates (C..B, 12 pitch classes), zero-mean unit-norm.
_KS_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], dtype=np.float64)
_KS_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17], dtype=np.float64)


def _build_ks_rotation_bank() -> tuple[np.ndarray, np.ndarray]:
    maj_c = _KS_MAJOR - np.mean(_KS_MAJOR)
    maj_n = maj_c / np.linalg.norm(maj_c)
    min_c = _KS_MINOR - np.mean(_KS_MINOR)
    min_n = min_c / np.linalg.norm(min_c)
    maj_bank = np.stack([np.roll(maj_n, shift) for shift in range(12)], axis=0)
    min_bank = np.stack([np.roll(min_n, shift) for shift in range(12)], axis=0)
    return maj_bank, min_bank


_KS_MAJOR_BANK, _KS_MINOR_BANK = _build_ks_rotation_bank()


def analyze_pcm_chroma_valence(
    mono_pcm: np.ndarray,
    sample_rate: int,
    *,
    sample_times: list[float] | None = None,
    step_s: float = 1.0,
) -> dict[str, Any]:
    """Pure-NumPy 12-bin Chroma + Krumhansl-Schmuckler Major/Minor tonal valence in [-1, +1].

    Fast (<15ms), model-agnostic, zero ML dependencies: distinguishes bright major tonality (+1)
    from tense/melancholic minor tonality (-1) independently of loudness/arousal.
    """
    arr = np.asarray(mono_pcm, dtype=np.float32).ravel()
    if arr.size < 512 or sample_rate <= 0:
        return {"step_s": step_s, "values": [], "confidence": []}

    duration_s = arr.size / float(sample_rate)
    if sample_times is not None:
        centers = [float(t) for t in sample_times]
    else:
        n_steps = max(1, int(math.ceil(duration_s / max(0.25, step_s))))
        centers = [(i + 0.5) * step_s for i in range(n_steps)]

    # Pick power-of-2 FFT window (~0.37s at 11025Hz -> 4096 bins, ~2.7Hz resolution)
    target_win = max(1024, min(8192, 1 << int(round(math.log2(max(1024.0, sample_rate * 0.36))))))
    win = np.hanning(target_win).astype(np.float32)
    freqs = np.fft.rfftfreq(target_win, d=1.0 / float(sample_rate))
    # Restrict to musical pitch band 65 Hz (C2) .. 2600 Hz (E7)
    valid = (freqs >= 65.0) & (freqs <= 2600.0)
    valid_freqs = freqs[valid]
    if valid_freqs.size < 12:
        return {"step_s": step_s, "values": [0.0 for _ in centers], "confidence": [0.0 for _ in centers]}

    midi = 69.0 + 12.0 * np.log2(valid_freqs / 440.0)
    pitch_classes = np.mod(np.round(midi).astype(np.int32), 12)
    # Build (12, n_valid_bins) chroma projection matrix with gentle octave rolloff
    proj = np.zeros((12, valid_freqs.size), dtype=np.float64)
    for pc in range(12):
        proj[pc, pitch_classes == pc] = 1.0
    # Normalize each pitch class by sqrt(bin_count) so high octaves don't overwhelm fundamentals
    bin_counts = np.maximum(1.0, np.sum(proj, axis=1, keepdims=True))
    proj = proj / np.sqrt(bin_counts)

    values: list[float] = []
    confidences: list[float] = []
    half = target_win // 2
    sub_offsets = (-half // 2, 0, half // 2)

    for center_t in centers:
        chroma_acc = np.zeros(12, dtype=np.float64)
        total_energy = 0.0
        for off in sub_offsets:
            c_idx = int(round(center_t * sample_rate)) + off
            s0 = c_idx - half
            s1 = s0 + target_win
            if s1 <= 0 or s0 >= arr.size:
                continue
            pad_l = max(0, -s0)
            pad_r = max(0, s1 - arr.size)
            seg = arr[max(0, s0) : min(arr.size, s1)]
            if pad_l or pad_r:
                seg = np.pad(seg, (pad_l, pad_r))
            rms = float(np.sqrt(np.mean(seg * seg)))
            if rms < 1e-4:
                continue
            mag = np.abs(np.fft.rfft(seg * win))[valid].astype(np.float64)
            chroma_acc += proj @ (mag * mag)
            total_energy += float(np.sum(mag * mag))

        if total_energy <= 1e-9 or float(np.sum(chroma_acc)) <= 1e-9:
            values.append(0.0)
            confidences.append(0.0)
            continue

        # Compress dynamic range to reduce single-harmonic dominance, then correlate with 24 KS templates
        chroma_log = np.log1p(10.0 * chroma_acc / float(np.max(chroma_acc)))
        c_zero = chroma_log - float(np.mean(chroma_log))
        c_norm = float(np.linalg.norm(c_zero))
        if c_norm < 1e-6:
            values.append(0.0)
            confidences.append(0.0)
            continue
        c_unit = c_zero / c_norm

        best_major = float(np.max(_KS_MAJOR_BANK @ c_unit))
        best_minor = float(np.max(_KS_MINOR_BANK @ c_unit))
        peak_corr = max(best_major, best_minor)
        # Confidence tracks how strongly pitched/tonal the frame is (vs pure noise/percussion)
        conf = float(np.clip((peak_corr - 0.18) / 0.55, 0.0, 1.0))
        # Difference between best Major and best Minor correlation maps smoothly to [-1, +1]
        raw_val = (best_major - best_minor) * 2.8
        val = float(np.clip(raw_val, -1.0, 1.0)) * conf
        values.append(round(val, 4))
        confidences.append(round(conf, 3))

    return {"step_s": round(float(step_s), 3), "values": values, "confidence": confidences}


def analyze_media_chroma_valence(
    media_bytes: bytes,
    sample_times: list[float],
) -> dict[str, Any] | None:
    """Decode audio stream from MP4/WAV/MP3 bytes at 11025Hz mono and compute 12-bin Chroma valence."""
    if not media_bytes or not sample_times:
        return None
    try:
        import io
        import av

        target_sr = 11025
        chunks: list[np.ndarray] = []
        max_samples = target_sr * 600  # guard 10-min ceiling
        total = 0
        with av.open(io.BytesIO(media_bytes)) as container:
            if not container.streams.audio:
                return None
            stream = container.streams.audio[0]
            resampler = av.AudioResampler(format="flt", layout="mono", rate=target_sr)
            for frame in container.decode(stream):
                for resampled in resampler.resample(frame):
                    arr = resampled.to_ndarray().reshape(-1).astype(np.float32, copy=False)
                    if arr.size:
                        chunks.append(arr)
                        total += arr.size
                if total >= max_samples:
                    break
            for resampled in resampler.resample(None):
                arr = resampled.to_ndarray().reshape(-1).astype(np.float32, copy=False)
                if arr.size:
                    chunks.append(arr)
        if not chunks:
            return None
        mono = np.concatenate(chunks)
        return analyze_pcm_chroma_valence(mono, target_sr, sample_times=sample_times)
    except Exception:
        return None
