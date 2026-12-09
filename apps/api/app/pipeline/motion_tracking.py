"""Local OpenCV motion tracking (sparse PyrLK point tracking + planar homography tracking).

Zero external API calls, zero credits. Produces compact, Ramer-Douglas-Peucker simplified
keyframes directly consumable by ``animate_object`` (``transform.position`` or
``transform.corner_tl/tr/br/bl``).
"""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path
from typing import Any

import av
import cv2
import numpy as np


def _decode_sampled_gray_frames(
    source: Path,
    *,
    start_seconds: float,
    end_seconds: float,
    sample_fps: float = 10.0,
    max_side: int = 720,
) -> tuple[list[tuple[float, np.ndarray]], int, int]:
    """Decode display-oriented grayscale frames across [start_seconds, end_seconds] at sample_fps."""
    if end_seconds <= start_seconds:
        raise ValueError("end_seconds must exceed start_seconds.")
    span = end_seconds - start_seconds
    if span > 30.0:
        raise ValueError("track_motion supports windows up to 30 seconds at a time.")
    step = 1.0 / max(2.0, min(24.0, float(sample_fps)))
    start_frac = Fraction(str(max(0.0, float(start_seconds))))
    end_frac = Fraction(str(float(end_seconds)))

    frames: list[tuple[float, np.ndarray]] = []
    orig_w = orig_h = 0
    next_rel = float(start_seconds)

    with av.open(str(source)) as container:
        if not container.streams.video:
            raise ValueError("The source contains no decodable video stream.")
        video = container.streams.video[0]
        origin = (video.start_time or 0) * video.time_base
        if start_frac > 0 and video.time_base:
            try:
                container.seek(int((start_frac + origin) / video.time_base), stream=video, backward=True)
            except av.error.FFmpegError:
                pass
        for frame in container.decode(video):
            if frame.pts is None:
                continue
            rel = float(frame.pts * frame.time_base - origin)
            if rel < float(start_frac) - 1e-4:
                continue
            if rel > float(end_frac) + 1e-4:
                break
            if frames and rel + 1e-4 < next_rel:
                continue
            rgb = frame.to_ndarray(format="rgb24")
            aspect = video.sample_aspect_ratio
            if aspect and aspect != 1:
                rgb = cv2.resize(rgb, (max(1, round(frame.width * aspect)), frame.height))
            if frame.rotation % 360:
                if frame.rotation % 90:
                    raise ValueError("Unsupported video rotation.")
                rgb = np.rot90(rgb, frame.rotation // 90)
            h, w = rgb.shape[:2]
            if not orig_w:
                orig_w, orig_h = w, h
            scale = min(1.0, float(max_side) / float(max(w, h)))
            if scale < 1.0:
                rgb = cv2.resize(rgb, (max(16, round(w * scale)), max(16, round(h * scale))), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
            frames.append((round(rel - float(start_seconds), 4), gray))
            next_rel = rel + step
            if len(frames) >= 180:
                break

    if len(frames) < 2:
        raise ValueError("Not enough decodable video frames in the requested window for motion tracking.")
    return frames, orig_w, orig_h


def _rdp_simplify(points: list[tuple[float, float, float]], epsilon: float) -> list[int]:
    """Return kept indices after Ramer-Douglas-Peucker simplification on (t, x, y) trajectories."""
    n = len(points)
    if n <= 2:
        return list(range(n))

    def _perp_dist(idx: int, a: int, b: int) -> float:
        t0, x0, y0 = points[a]
        t1, x1, y1 = points[b]
        ti, xi, yi = points[idx]
        dt = t1 - t0
        if dt <= 1e-9:
            return float(np.hypot(xi - x0, yi - y0))
        frac = (ti - t0) / dt
        px = x0 + (x1 - x0) * frac
        py = y0 + (y1 - y0) * frac
        return float(np.hypot(xi - px, yi - py))

    keep = {0, n - 1}
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        best_idx = -1
        best_dist = -1.0
        for idx in range(a + 1, b):
            d = _perp_dist(idx, a, b)
            if d > best_dist:
                best_dist = d
                best_idx = idx
        if best_dist > epsilon and best_idx != -1:
            keep.add(best_idx)
            stack.append((a, best_idx))
            stack.append((best_idx, b))
    return sorted(keep)


def _fb_lk_step(
    prev_gray: np.ndarray,
    curr_gray: np.ndarray,
    pts: np.ndarray,
    *,
    fb_thresh_px: float = 2.5,
) -> tuple[np.ndarray, np.ndarray]:
    """Forward-backward pyramidal Lucas-Kanade step returning (next_pts, good_mask)."""
    lk_params = dict(
        winSize=(21, 21),
        maxLevel=3,
        criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01),
    )
    nxt, st1, _ = cv2.calcOpticalFlowPyrLK(prev_gray, curr_gray, pts, None, **lk_params)
    back, st2, _ = cv2.calcOpticalFlowPyrLK(curr_gray, prev_gray, nxt, None, **lk_params)
    fb_err = np.linalg.norm((pts - back).reshape(-1, 2), axis=1)
    h, w = curr_gray.shape[:2]
    nxt_2d = nxt.reshape(-1, 2)
    in_bounds = (nxt_2d[:, 0] >= 0) & (nxt_2d[:, 0] < w) & (nxt_2d[:, 1] >= 0) & (nxt_2d[:, 1] < h)
    good = (st1.reshape(-1) == 1) & (st2.reshape(-1) == 1) & (fb_err <= fb_thresh_px) & in_bounds
    return nxt, good


def track_point_motion(
    source: Path,
    *,
    anchor_xy: tuple[float, float],
    start_seconds: float,
    end_seconds: float,
    sample_fps: float = 10.0,
    canvas_width: int = 1920,
    canvas_height: int = 1080,
    max_keyframes: int = 24,
) -> dict[str, Any]:
    """Track one normalized anchor point across a video window using forward-backward PyrLK."""
    frames, _, _ = _decode_sampled_gray_frames(
        source,
        start_seconds=start_seconds,
        end_seconds=end_seconds,
        sample_fps=sample_fps,
        max_side=640,
    )
    t0, g0 = frames[0]
    gh, gw = g0.shape[:2]
    ax, ay = float(anchor_xy[0]), float(anchor_xy[1])
    seed_x = float(np.clip(ax, 0.0, 1.0) * gw)
    seed_y = float(np.clip(ay, 0.0, 1.0) * gh)

    # Seed local crisp features inside a patch around the requested anchor for robust lock.
    pad_x = max(12, int(gw * 0.08))
    pad_y = max(12, int(gh * 0.08))
    mask = np.zeros_like(g0)
    x0, x1 = max(0, int(seed_x - pad_x)), min(gw, int(seed_x + pad_x))
    y0, y1 = max(0, int(seed_y - pad_y)), min(gh, int(seed_y + pad_y))
    mask[y0:y1, x0:x1] = 255
    feats = cv2.goodFeaturesToTrack(g0, maxCorners=16, qualityLevel=0.05, minDistance=4, mask=mask)
    if feats is not None and len(feats) >= 3:
        pts = feats.astype(np.float32)
    else:
        pts = np.array([[[seed_x, seed_y]]], dtype=np.float32)

    cur_x, cur_y = seed_x, seed_y
    prev_gray = g0
    samples: list[dict[str, Any]] = [
        {
            "at_seconds": round(t0, 4),
            "x": round(ax, 4),
            "y": round(ay, 4),
            "dx_px": 0.0,
            "dy_px": 0.0,
            "confidence": 1.0,
        }
    ]
    lost = 0
    for ts, gray in frames[1:]:
        nxt, good = _fb_lk_step(prev_gray, gray, pts)
        n_good = int(np.count_nonzero(good))
        if n_good >= 1:
            deltas = (nxt[good] - pts[good]).reshape(-1, 2)
            dx = float(np.median(deltas[:, 0]))
            dy = float(np.median(deltas[:, 1]))
            cur_x = float(np.clip(cur_x + dx, 0.0, gw))
            cur_y = float(np.clip(cur_y + dy, 0.0, gh))
            conf = round(min(1.0, n_good / max(1, len(pts))), 3)
            pts = nxt[good].reshape(-1, 1, 2).astype(np.float32)
        else:
            lost += 1
            conf = 0.0
        # Re-seed around current position if feature count thins out
        if len(pts) < 4:
            rmask = np.zeros_like(gray)
            rx0, rx1 = max(0, int(cur_x - pad_x)), min(gw, int(cur_x + pad_x))
            ry0, ry1 = max(0, int(cur_y - pad_y)), min(gh, int(cur_y + pad_y))
            rmask[ry0:ry1, rx0:rx1] = 255
            ref = cv2.goodFeaturesToTrack(gray, maxCorners=16, qualityLevel=0.05, minDistance=4, mask=rmask)
            if ref is not None and len(ref) >= 1:
                pts = ref.astype(np.float32)
            else:
                pts = np.array([[[cur_x, cur_y]]], dtype=np.float32)

        nx = cur_x / gw
        ny = cur_y / gh
        samples.append(
            {
                "at_seconds": round(ts, 4),
                "x": round(nx, 4),
                "y": round(ny, 4),
                "dx_px": round((nx - ax) * canvas_width, 1),
                "dy_px": round((ny - ay) * canvas_height, 1),
                "confidence": conf,
            }
        )
        prev_gray = gray

    traj = [(s["at_seconds"], s["dx_px"], s["dy_px"]) for s in samples]
    eps = 3.0
    kept = _rdp_simplify(traj, epsilon=eps)
    while len(kept) > max_keyframes and eps < 60.0:
        eps *= 1.5
        kept = _rdp_simplify(traj, epsilon=eps)

    keyframes = [
        {
            "at_seconds": samples[i]["at_seconds"],
            "value": [samples[i]["dx_px"], samples[i]["dy_px"]],
            "easing": "linear",
        }
        for i in kept
    ]
    mean_conf = round(float(np.mean([s["confidence"] for s in samples])), 3)
    quality = "high" if mean_conf >= 0.7 else ("medium" if mean_conf >= 0.35 else "low")
    return {
        "mode": "point",
        "window_seconds": [round(start_seconds, 3), round(end_seconds, 3)],
        "sampled_frames": len(samples),
        "lost_frames": lost,
        "mean_confidence": mean_conf,
        "tracking_quality": quality,
        "anchor_start": [round(ax, 4), round(ay, 4)],
        "anchor_end": [samples[-1]["x"], samples[-1]["y"]],
        "position_keyframes": keyframes,
        "usage_hint": "Pass position_keyframes directly into animate_object(clip_id=..., property='transform.position', keyframes=...) to lock a label, callout, or sticker onto the moving subject.",
    }


def track_planar_surface(
    source: Path,
    *,
    initial_corners: list[tuple[float, float]],
    start_seconds: float,
    end_seconds: float,
    sample_fps: float = 10.0,
    max_keyframes: int = 20,
) -> dict[str, Any]:
    """Track a 4-corner planar quad [tl, tr, br, bl] across a video window via PyrLK + RANSAC homography."""
    if len(initial_corners) != 4:
        raise ValueError("Planar tracking requires exactly 4 initial_corners: [tl, tr, br, bl].")
    frames, _, _ = _decode_sampled_gray_frames(
        source,
        start_seconds=start_seconds,
        end_seconds=end_seconds,
        sample_fps=sample_fps,
        max_side=720,
    )
    t0, g0 = frames[0]
    gh, gw = g0.shape[:2]
    corners_px = np.array([[float(c[0]) * gw, float(c[1]) * gh] for c in initial_corners], dtype=np.float32)

    def _seed_quad_features(gray: np.ndarray, quad: np.ndarray) -> np.ndarray:
        mask = np.zeros_like(gray)
        center = quad.mean(axis=0)
        expanded = center + (quad - center) * 1.15
        poly = np.round(expanded).astype(np.int32).reshape(-1, 1, 2)
        cv2.fillConvexPoly(mask, poly, 255)
        feats = cv2.goodFeaturesToTrack(gray, maxCorners=80, qualityLevel=0.02, minDistance=6, mask=mask)
        if feats is not None and len(feats) >= 6:
            return feats.astype(np.float32)
        # Fallback: track globally across frame if quad interior is flat (e.g., blank phone screen)
        feats = cv2.goodFeaturesToTrack(gray, maxCorners=120, qualityLevel=0.02, minDistance=8)
        if feats is not None and len(feats) >= 4:
            return feats.astype(np.float32)
        return quad.reshape(-1, 1, 2).astype(np.float32)

    pts = _seed_quad_features(g0, corners_px)
    prev_gray = g0
    history: list[dict[str, Any]] = [
        {
            "at_seconds": round(t0, 4),
            "corners": [[round(float(c[0]) / gw, 4), round(float(c[1]) / gh, 4)] for c in corners_px],
            "confidence": 1.0,
        }
    ]
    lost = 0
    for ts, gray in frames[1:]:
        nxt, good = _fb_lk_step(prev_gray, gray, pts, fb_thresh_px=3.0)
        n_good = int(np.count_nonzero(good))
        conf = 0.0
        if n_good >= 4:
            src_pts = pts[good].reshape(-1, 1, 2)
            dst_pts = nxt[good].reshape(-1, 1, 2)
            H, inliers = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 3.0)
            if H is not None and np.isfinite(H).all() and inliers is not None and int(inliers.sum()) >= 4:
                warped = cv2.perspectiveTransform(corners_px.reshape(-1, 1, 2), H).reshape(4, 2)
                if np.isfinite(warped).all() and np.all((warped[:, 0] >= -gw) & (warped[:, 0] <= 2 * gw)) and np.all((warped[:, 1] >= -gh) & (warped[:, 1] <= 2 * gh)):
                    corners_px = warped.astype(np.float32)
                    conf = round(float(inliers.sum()) / max(1, n_good), 3)
                    pts = nxt[good].reshape(-1, 1, 2).astype(np.float32)
                else:
                    lost += 1
            else:
                lost += 1
        else:
            lost += 1

        if len(pts) < 16 or conf < 0.4:
            pts = _seed_quad_features(gray, corners_px)

        history.append(
            {
                "at_seconds": round(ts, 4),
                "corners": [[round(float(c[0]) / gw, 4), round(float(c[1]) / gh, 4)] for c in corners_px],
                "confidence": conf,
            }
        )
        prev_gray = gray

    # Simplify using max corner displacement across the 4 corners
    center_traj = [
        (
            h["at_seconds"],
            float(np.mean([c[0] for c in h["corners"]])) * 1000.0,
            float(np.mean([c[1] for c in h["corners"]])) * 1000.0,
        )
        for h in history
    ]
    eps = 2.0
    kept = _rdp_simplify(center_traj, epsilon=eps)
    while len(kept) > max_keyframes and eps < 80.0:
        eps *= 1.5
        kept = _rdp_simplify(center_traj, epsilon=eps)

    prop_names = ("transform.corner_tl", "transform.corner_tr", "transform.corner_br", "transform.corner_bl")
    corner_keyframes = {
        prop: [
            {"at_seconds": history[i]["at_seconds"], "value": history[i]["corners"][ci], "easing": "linear"}
            for i in kept
        ]
        for ci, prop in enumerate(prop_names)
    }
    mean_conf = round(float(np.mean([h["confidence"] for h in history])), 3)
    quality = "high" if mean_conf >= 0.7 else ("medium" if mean_conf >= 0.35 else "low")
    return {
        "mode": "planar",
        "window_seconds": [round(start_seconds, 3), round(end_seconds, 3)],
        "sampled_frames": len(history),
        "lost_frames": lost,
        "mean_confidence": mean_conf,
        "tracking_quality": quality,
        "initial_corners": history[0]["corners"],
        "final_corners": history[-1]["corners"],
        "corner_keyframes": corner_keyframes,
        "usage_hint": "Pass each entry of corner_keyframes into animate_object(clip_id=..., property='transform.corner_tl|tr|br|bl', keyframes=...) to perspective-pin an overlay onto the moving screen/surface.",
    }
