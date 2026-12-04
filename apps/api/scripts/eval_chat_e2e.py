"""Layer 3 multi-turn Studio Chat evaluation and offline media probing."""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from scripts.eval_cases import SCENARIOS

INTERNAL_ID_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("clip_id", re.compile(r"\bclp_[a-zA-Z0-9_]+\b")),
    ("object_id", re.compile(r"\bobj_[a-zA-Z0-9_]+\b")),
    ("track_id", re.compile(r"\btrk_[a-zA-Z0-9_]+\b")),
    ("scene_id", re.compile(r"\bscn_[a-zA-Z0-9_]+\b")),
    ("entity_id", re.compile(r"\b(?:snapshot_id|object_id|clip_id|track_id|output_id|asset_id|version_id)\b", re.I)),
    ("composition_id_label", re.compile(r"\bcomposition_id\b", re.IGNORECASE)),
    ("version_id_label", re.compile(r"\bcomposition_version_id\b", re.IGNORECASE)),
    (
        "raw_uuid",
        re.compile(
            r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
            re.IGNORECASE,
        ),
    ),
)



@dataclass
class SSETelemetry:
    event_counts: dict[str, int] = field(default_factory=dict)
    focus_messages: list[str] = field(default_factory=list)
    steps_snapshots: list[list[dict[str, Any]]] = field(default_factory=list)
    activities: list[dict[str, Any]] = field(default_factory=list)
    activity_details: list[str] = field(default_factory=list)
    assistant_chunks: list[str] = field(default_factory=list)
    done_payload: dict[str, Any] | None = None
    error_payload: dict[str, Any] | None = None

    @property
    def assistant_text(self) -> str:
        if self.done_payload:
            reply = self.done_payload["turn"].get("final_reply")
            if reply:
                return reply["text"]
        return "".join(self.assistant_chunks)


@dataclass
class TurnScore:
    turn_index: int
    prompt: str
    elapsed_seconds: float
    assistant_message_id: str | None
    tool_names: list[str]
    tool_call_count: int
    remove_clip_count: int
    model_iterations: int
    focus_count: int
    steps_count: int
    detail_count: int
    internal_id_leaks: list[dict[str, str]]
    checks: dict[str, bool]
    passed: bool


@dataclass
class MediaProbeReport:
    path: str
    exists: bool
    width: int | None = None
    height: int | None = None
    fps: float | None = None
    duration_seconds: float | None = None
    video_codec: str | None = None
    audio_codec: str | None = None
    audio_sample_rate: int | None = None
    audio_rms_dbfs: float | None = None
    audio_peak_dbfs: float | None = None
    non_black_frames: int = 0
    sampled_frames: int = 0
    extracted_pngs: list[str] = field(default_factory=list)
    checks: dict[str, bool] = field(default_factory=dict)
    passed: bool = False
    error: str | None = None


def parse_sse_frames(raw_sse: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse an SSE response body into ordered ``(event_name, json_payload)`` pairs."""
    frames: list[tuple[str, dict[str, Any]]] = []
    event_name = "message"
    data_lines: list[str] = []

    def _flush() -> None:
        nonlocal event_name, data_lines
        if not data_lines:
            event_name = "message"
            return
        raw_data = "\n".join(data_lines).strip()
        payload = json.loads(raw_data)
        if not isinstance(payload, dict):
            raise ValueError(f"Expected a JSON object in {event_name}")
        frames.append((event_name, payload))
        event_name = "message"
        data_lines = []

    for line in raw_sse.splitlines():
        if line == "":
            _flush()
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event_name = line.split(":", 1)[1].strip() or "message"
        elif line.startswith("data:"):
            data_lines.append(line.split(":", 1)[1].lstrip())
    _flush()
    return frames


def collect_sse_telemetry(frames: list[tuple[str, dict[str, Any]]]) -> SSETelemetry:
    """Aggregate live SSE frames emitted by ``POST /api/v1/chat`` (production + synthetic forms)."""
    telemetry = SSETelemetry()
    text_by_turn = {}
    for event_name, payload in frames:
        telemetry.event_counts[event_name] = telemetry.event_counts.get(event_name, 0) + 1
        if event_name == "conversation.context_usage" and payload.get("estimated") is True:
            telemetry.event_counts["model_iteration_started"] = telemetry.event_counts.get("model_iteration_started", 0) + 1
        view = payload.get("turn") or payload
        work = view.get("work") or payload.get("work_meta") or {}
        if steps := work.get("steps"):
            if not telemetry.steps_snapshots or telemetry.steps_snapshots[-1] != steps:
                telemetry.steps_snapshots.append(steps)
        for item in work.get("items", []) + ([payload["item"]] if "item" in payload else []):
            if item["kind"] == "note":
                telemetry.assistant_chunks.append(item["text"])
            elif item["kind"] == "action_run":
                if label := item.get("active_label"):
                    if label not in telemetry.focus_messages:
                        telemetry.focus_messages.append(label)
                for call in item["calls"]:
                    telemetry.activities.append(call)
                    if detail := call.get("detail"):
                        rendered = detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False)
                        if rendered not in telemetry.activity_details:
                            telemetry.activity_details.append(rendered)
        if delta := payload.get("reply_delta"):
            key = payload["turn_id"]
            current = text_by_turn.get(key, "")[:delta["offset"]] + delta["text"]
            text_by_turn[key] = current
            telemetry.assistant_chunks.append(current)
        if reply := view.get("final_reply"):
            telemetry.assistant_chunks.append(reply["text"])
        if event_name == "turn.settled":
            if payload.get("error") or view.get("status") == "failed":
                telemetry.error_payload = payload
            if "turn" in payload:
                telemetry.done_payload = payload
    return telemetry


def check_internal_id_leaks(text: str) -> list[dict[str, str]]:
    """Detect raw internal identifiers leaked into user-facing prose, focus, or details.

    Markdown workbench links like ``(#workbench:version/<uuid>)`` are explicitly allowed
    because they are structured UI links, not exposed prose IDs.
    """
    scrubbed = re.sub(r"\(#workbench:[a-z]+/[^)\s]+\)", "(#workbench:redacted)", text)
    leaks: list[dict[str, str]] = []
    for kind, pattern in INTERNAL_ID_PATTERNS:
        for match in pattern.finditer(scrubbed):
            leaks.append({"kind": kind, "match": match.group(0)})
    return leaks


def review_image_deliveries(path: Path, offset: int, conversation: str, opening: str) -> dict:
    """Measure image parts in actual provider requests for this opening and continuation."""
    seen = set()
    duplicates = []
    requests = images = 0
    with path.open("rb") as trace:
        trace.seek(offset)
        for line in trace:
            if opening.encode() not in line or b'"phase": "request"' not in line:
                continue
            record = json.loads(line)
            if record.get("conversation_id") != conversation or record.get("turn_id") != opening:
                continue
            assembly = record.get("assembly") or {}
            if assembly.get("agent") != "intent_router":
                continue
            if assembly["iteration"] == 0:
                # A user decision starts a fresh model context.
                seen.clear()
            requests += 1
            for message in record["payload"]["messages"]:
                parts = message.get("content")
                if not isinstance(parts, list):
                    continue
                for part in parts:
                    if part["type"] != "image_url":
                        continue
                    ref = part["image_url"]["url"]
                    identity = ref["sha256"] if isinstance(ref, dict) else ref
                    images += 1
                    if identity in seen:
                        duplicates.append({"model_call_id": record["model_call_id"], "image": identity})
                    seen.add(identity)
    return {"requests": requests, "images": images, "duplicates": duplicates}


def score_chat_turn(
    *,
    turn_index: int,
    prompt: str,
    telemetry: SSETelemetry,
    elapsed_seconds: float,
    require_steps_or_focus: bool = False,
) -> TurnScore:
    """Score a single Chat-Origin SSE turn deterministically without LLM judgment."""
    tool_names: list[str] = []
    seen_call_ids: set[str] = set()
    for act in telemetry.activities:
        call_id = str(act.get("id") or "")
        tool_name = act.get("tool_name")
        if isinstance(tool_name, str) and tool_name:
            if not call_id or call_id not in seen_call_ids:
                if call_id:
                    seen_call_ids.add(call_id)
                tool_names.append(tool_name)

    remove_clip_count = sum(1 for name in tool_names if name == "remove_clip")
    visible_surface = "\n".join(
        [
            telemetry.assistant_text,
            "\n".join(telemetry.assistant_chunks),
            *(str(step.get("title", "")) for steps in telemetry.steps_snapshots for step in steps),
            *telemetry.focus_messages,
            *telemetry.activity_details,
        ]
    )
    leaks = check_internal_id_leaks(visible_surface)

    checks = {
        "no_sse_error": telemetry.error_payload is None,
        "has_done_frame": telemetry.done_payload is not None,
        "non_empty_reply": bool(telemetry.assistant_text.strip()),
        "zero_internal_id_leaks": len(leaks) == 0,
        "within_turn_deadline": elapsed_seconds <= 720,
    }
    if require_steps_or_focus:
        checks["has_progress_signal"] = (
            len(telemetry.focus_messages) > 0
            or len(telemetry.steps_snapshots) > 0
            or len(telemetry.activity_details) > 0
        )

    meta = {}
    asst_id = None
    if telemetry.done_payload:
        turn = telemetry.done_payload["turn"]
        checks["loop_finished_normally"] = turn.get("status") != "failed"
        raw_id = (turn.get("final_reply") or {}).get("message_id")
        if raw_id is not None:
            asst_id = str(raw_id)

    return TurnScore(
        turn_index=turn_index,
        prompt=prompt,
        elapsed_seconds=round(elapsed_seconds, 2),
        assistant_message_id=asst_id,
        tool_names=tool_names,
        tool_call_count=len(tool_names),
        remove_clip_count=remove_clip_count,
        model_iterations=telemetry.event_counts.get("model_iteration_started", 0),
        focus_count=len(telemetry.focus_messages),
        steps_count=len(telemetry.steps_snapshots),
        detail_count=len(telemetry.activity_details),
        internal_id_leaks=leaks,
        checks=checks,
        passed=all(checks.values()),
    )


def probe_mp4_audiovisual(
    mp4_path: Path,
    *,
    frame_out_dir: Path | None = None,
    sample_fractions: tuple[float, ...] = (0.15, 0.5, 0.85),
    sample_seconds: tuple[float, ...] | None = None,
    expect_hd_1080p: bool = True,
    expect_audio: bool = True,
) -> MediaProbeReport:
    """Inspect a rendered MP4 stream with PyAV + numpy + Pillow.

    Verifies H.264 video stream, resolution, 48 kHz AAC audio stream, non-black visual
    frames, non-silent / non-clipping audio RMS & peak dBFS, and optionally extracts
    mid-act PNG stills.
    """
    report = MediaProbeReport(path=str(mp4_path), exists=mp4_path.exists())
    if not mp4_path.exists() or mp4_path.stat().st_size == 0:
        report.error = "MP4 file missing or empty"
        report.checks = {"file_exists": False}
        report.passed = False
        return report

    import av
    import numpy as np

    try:
        with av.open(str(mp4_path)) as container:
            v_streams = [s for s in container.streams if s.type == "video"]
            a_streams = [s for s in container.streams if s.type == "audio"]
            if not v_streams:
                report.error = "No video stream found"
                report.checks = {"has_video_stream": False}
                return report

            vs = v_streams[0]
            report.width = int(vs.width)
            report.height = int(vs.height)
            report.video_codec = vs.codec_context.name
            if vs.average_rate:
                report.fps = round(float(vs.average_rate), 3)
            if vs.duration is not None:
                report.duration_seconds = round(float(vs.duration * vs.time_base), 3)
            elif container.duration:
                report.duration_seconds = round(float(container.duration) / av.time_base, 3)

            if a_streams:
                aus = a_streams[0]
                report.audio_codec = aus.codec_context.name
                report.audio_sample_rate = int(aus.rate) if aus.rate else None

            # Decode video frames and pick mid-act samples
            # Stream frames so a full-length 1080p cut does not fill memory.
            if sample_seconds is None:
                duration = report.duration_seconds or float(vs.duration * vs.time_base)
                sample_seconds = tuple(duration * frac for frac in sample_fractions)
            targets = iter(sorted(sample_seconds))
            target = next(targets, None)
            if frame_out_dir is not None:
                frame_out_dir.mkdir(parents=True, exist_ok=True)
            for frame_idx, frame in enumerate(container.decode(video=0)):
                if target is None:
                    break
                if frame.time is None or frame.time < target:
                    continue
                rgb = frame.to_ndarray(format="rgb24")
                report.sampled_frames += 1
                if float(rgb.mean()) > 4.0 or float(rgb.std()) > 4.0:
                    report.non_black_frames += 1
                if frame_out_dir is not None:
                    png_path = frame_out_dir / f"act_sample_{report.sampled_frames:02d}_f{frame_idx:04d}.png"
                    frame.to_image().save(png_path)
                    report.extracted_pngs.append(str(png_path))
                target = next(targets, None)

            # Decode audio for RMS / peak checks
            if a_streams:
                container.seek(0)
                chunks: list[np.ndarray] = []
                for aframe in container.decode(audio=0):
                    arr = aframe.to_ndarray().astype(np.float64)
                    if arr.size:
                        if np.issubdtype(aframe.to_ndarray().dtype, np.integer):
                            info = np.iinfo(aframe.to_ndarray().dtype)
                            arr = arr / float(max(abs(info.min), info.max))
                        chunks.append(arr.reshape(-1))
                if chunks:
                    samples = np.concatenate(chunks)
                    rms = float(np.sqrt(np.mean(samples**2)))
                    peak = float(np.max(np.abs(samples)))
                    report.audio_rms_dbfs = round(float(20.0 * np.log10(max(rms, 1e-9))), 2)
                    report.audio_peak_dbfs = round(float(20.0 * np.log10(max(peak, 1e-9))), 2)
    except Exception as exc:
        report.error = f"{type(exc).__name__}: {exc}"
        report.checks = {"readable_mp4": False}
        report.passed = False
        return report

    checks: dict[str, bool] = {
        "readable_mp4": True,
        "video_codec_h264": report.video_codec == "h264",
        "positive_duration": (report.duration_seconds or 0.0) > 0.5,
        "non_black_visuals": bool(sample_seconds) and report.non_black_frames == len(sample_seconds),
    }
    if expect_hd_1080p:
        dims = sorted([report.width or 0, report.height or 0])
        checks["resolution_1080p"] = dims == [1080, 1920]
    if expect_audio:
        checks["audio_codec_aac"] = bool(report.audio_codec == "aac")
        checks["audio_48khz"] = bool(report.audio_sample_rate == 48000)
        checks["audio_audible"] = bool((report.audio_rms_dbfs or -120.0) > -60.0)
        checks["audio_no_clipping"] = bool((report.audio_peak_dbfs or 0.0) <= -0.1)

    report.checks = checks
    report.passed = all(checks.values())
    return report


def render_eval_report(scorecard: dict[str, Any]) -> str:
    """Render a concise human-readable Markdown eval report from ``eval_scorecard.json``."""
    lines = [
        f"# Chat-Origin Eval Report — `{scorecard['scenario']}`",
        "",
        f"- **Status**: {scorecard.get('status') or ('PASS' if scorecard['passed'] else 'FAIL')}",
        f"- **Title**: {scorecard.get('title', '')}",
        f"- **Elapsed**: {scorecard.get('total_elapsed_seconds', 0):.2f}s",
        f"- **Scored turns**: {len(scorecard.get('turns', []))}",
        f"- **Feedback Snapshot Verified**: `{scorecard.get('feedback_snapshot_verified', False)}`",
        "",
        "## Turn Summary",
        "",
        "| Turn | Elapsed | Model iterations | Tools | `remove_clip` | Focus / Steps / Detail | Leaks | Status |",
        "|---:|---:|---:|---|---:|---|---:|---|",
    ]
    for t in scorecard.get("turns", []):
        tools = ", ".join(t.get("tool_names", [])) or "(none)"
        signals = f"{t.get('focus_count', 0)} / {t.get('steps_count', 0)} / {t.get('detail_count', 0)}"
        status = "PASS" if t.get("passed") else "FAIL"
        lines.append(
            f"| {t['turn_index']} | {t['elapsed_seconds']}s | {t.get('model_iterations', 0)} | `{tools}` | "
            f"{t['remove_clip_count']} | {signals} | {len(t.get('internal_id_leaks', []))} | **{status}** |"
        )
    media = scorecard.get("media_probe")
    if media:
        lines.extend(
            [
                "",
                "## Rendered Media Probe",
                "",
                f"- **File**: `{media['path']}`",
                f"- **Video**: `{media.get('video_codec')}` {media.get('width')}x{media.get('height')} @ {media.get('fps')} fps ({media.get('duration_seconds')}s)",
                f"- **Audio**: `{media.get('audio_codec')}` {media.get('audio_sample_rate')} Hz (RMS {media.get('audio_rms_dbfs')} dBFS, Peak {media.get('audio_peak_dbfs')} dBFS)",
                f"- **Frames Non-Black**: {media.get('non_black_frames')}/{media.get('sampled_frames')}",
                f"- **Media Status**: {'PASS' if media.get('passed') else 'FAIL'}",
                *(f"- {name} — {'PASS' if passed else 'FAIL'}" for name, passed in media.get("checks", {}).items()),
            ]
        )
    if checks := scorecard.get("overall_checks"):
        lines.extend(["", "## Checks", ""])
        lines.extend(f"- {key} — {'PASS' if passed else 'FAIL'}" for key, passed in checks.items())
    if first := scorecard.get("evidence", {}).get("first_delivery"):
        lines.extend(["", "## First delivered cut", "",
                      f"{first['width']} × {first['height']} · {first['audio_sample_rate']} Hz · "
                      f"{first['duration_seconds']} s · [MP4](before/film.mp4) · [Contact sheet](before/contact-sheet.jpg)"])
    if scorecard.get("error"):
        lines.extend(["", "## Blocking evidence", "", scorecard["error"]])
    if media and media.get("output_id"):
        lines.extend(["", "[1080p probe input](film.mp4) · [Contact sheet](contact-sheet.jpg)"])
    if scorecard.get("turns"):
        lines.extend(["", "自动分数覆盖可测契约。叙事、节奏与边界解释需要对照对话和成片复核。"])
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rookie Cut Layer 3 Chat-Origin Audiovisual Eval Harness")
    parser.add_argument("--list-scenarios", action="store_true", help="Print registered eval scenarios and exit.")
    parser.add_argument("--scenario", default="CASE-01", help="Scenario key to execute.")
    parser.add_argument("--out-dir", default="scratch/eval-chat", help="Directory for scorecard, report, and traces.")
    parser.add_argument("--probe-mp4", default=None, help="Offline mode: probe an existing rendered MP4 and write report.")
    parser.add_argument("--fixtures", type=Path, help="JSON manifest of source paths and owner library asset IDs")
    args = parser.parse_args(argv)

    if args.list_scenarios:
        for key, sc in SCENARIOS.items():
            print(f"{key:28s} — {sc.title} ({len(sc.turns)} turns)")
        return 0

    out_dir = Path(args.out_dir)
    if args.probe_mp4:
        mp4 = Path(args.probe_mp4)
        probe = probe_mp4_audiovisual(mp4, frame_out_dir=out_dir / "frames")
        scorecard = {
            "scenario": "offline_media_probe",
            "title": f"Media Probe ({mp4.name})",
            "total_elapsed_seconds": 0.0,
            "turns": [],
            "feedback_snapshot_verified": False,
            "media_probe": asdict(probe),
            "passed": probe.passed,
        }
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "eval_scorecard.json").write_text(
            json.dumps(scorecard, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (out_dir / "EVAL_REPORT.md").write_text(render_eval_report(scorecard), encoding="utf-8")
        print(json.dumps(asdict(probe), indent=2, ensure_ascii=False))
        return 0 if probe.passed else 1

    selected = list(SCENARIOS) if args.scenario == "all" else [args.scenario]
    if any(key not in SCENARIOS for key in selected):
        parser.error("Unknown scenario. Run --list-scenarios.")
    import os
    from dotenv import dotenv_values, load_dotenv
    from scripts.run_pytest import _find_env_file
    if env_file := _find_env_file():
        load_dotenv(env_file)
    private_env = dotenv_values(API_ROOT / ".env")
    for key in ("EVAL_STUDIO_TOKEN", "EVAL_STUDIO_STATE"):
        if private_env.get(key):
            os.environ.setdefault(key, private_env[key])
    from scripts.eval_chat_runtime import run, write_json
    fixtures = json.loads(args.fixtures.read_text()) if args.fixtures else {}

    async def evaluate():
        results = []
        for key in selected:
            folder = out_dir / key if args.scenario == "all" else out_dir
            card = await run(SCENARIOS[key], fixtures, folder.resolve())
            results.append(card)
            print(f"{key} {card['status']} {card.get('error', '')}", flush=True)
        return results

    results = asyncio.run(evaluate())
    passed = all(card["passed"] for card in results)
    if args.scenario == "all":
        write_json(out_dir / "eval_scorecard.json", {"passed": passed, "cases": results})
        (out_dir / "EVAL_REPORT.md").write_text("# WS-3A 多轮 Chat 评测\n\n" + "\n".join(
            f"- [{c['scenario']}]({c['scenario']}/EVAL_REPORT.md) · {c['status']} · {c.get('error', '')}"
            for c in results) + "\n")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
