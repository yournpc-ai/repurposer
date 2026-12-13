#!/usr/bin/env python3
"""Produce the native HTML showcase in an isolated database, or publish its verified bundles.

Run with the API Python environment. Build uses Docker (postgres:16-alpine),
the workspace Render dependencies and ROOKIE_FFMPEG, ROOKIE_FFPROBE, ROOKIE_CHROME.
All source fetches, database migrations and renders run in the build sandbox.
"""

# ruff: noqa: E402 -- direct execution adds the API package root before importing app modules.
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
from contextlib import ExitStack, contextmanager
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[3]
API = ROOT / "apps/api"
sys.path[:0] = [str(API), str(API / "scripts")]

# Direct script execution needs the API package on sys.path before these imports.
from app.editing.animation import derive_text_parts
from app.editing.color_grades import color_grade_from_preset
from app.editing.fonts import font_ref_for_id
from app.editing.timing import SOURCE_TIMEBASE
from app.models.schemas import CompositionContent
from app.tools.music.beats import analyze_beat_grid

SLUGS = (
    "visual-craft-motion-showreel",
    "visual-craft-split-match",
    "vlog-cafe-split",
    "explainers-visual-talk",
    "product-promo-flagship-launch",
)
MUSIC_NAMES = (
    "promo-hybrid-anthem",
    "promo-keynote-percussion",
    "promo-editorial-truth",
    "hook-launch-22s",
)
FOLEY_NAMES = (
    "olympus_shutter",
    "finger_snap",
    "page_turn",
    "glass_tick",
    "small_bell",
    "cherry_key",
    "switch",
    "latch_seat",
    "metal",
)


def _json_file(path, value):
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, default=str) + "\n", encoding="utf-8"
    )


def _port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _check_output(args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def _stop_owned_process(proc):
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


class _StorageHandler(SimpleHTTPRequestHandler):
    # Keep TLS connections alive while undici drains large fixed-length media responses.
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def list_directory(self, _path):
        self.send_error(403)
        return None


@contextmanager
def build_environment(out):
    """Launch only services owned by this invocation. App settings load in a fresh child."""
    import shutil
    from datetime import UTC, datetime, timedelta
    from ipaddress import ip_address

    import httpx
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    binaries = {}
    for key, command in (
        ("ROOKIE_FFMPEG", "ffmpeg"),
        ("ROOKIE_FFPROBE", "ffprobe"),
        ("ROOKIE_CHROME", "chrome-headless-shell"),
    ):
        binary = os.environ.get(key) or shutil.which(command)
        if not binary or not os.access(binary, os.X_OK):
            raise ValueError(f"Set {key} to the executable path")
        binaries[key] = str(Path(binary).resolve())

    with ExitStack() as stack:
        run = Path(stack.enter_context(TemporaryDirectory(prefix="run-", dir=out)))
        objects = run / "objects"
        objects.mkdir()
        tmp = run / "tmp"
        tmp.mkdir()
        # Preview's CSP only accepts canonical HTTPS origins. Give the local static
        # server a per-run loopback certificate and trust it in this Render child.
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Phase 4D isolated storage")])
        now = datetime.now(UTC)
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(days=2))
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
            .add_extension(
                x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]),
                critical=False,
            )
            .sign(key, hashes.SHA256())
        )
        (run / "cert.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        (run / "key.pem").write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(run / "cert.pem", run / "key.pem")
        server = ThreadingHTTPServer(
            ("127.0.0.1", 0), partial(_StorageHandler, directory=str(objects))
        )
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        stack.callback(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        stack.callback(server.shutdown)
        origin = f"https://127.0.0.1:{server.server_port}"
        password = uuid4().hex
        container = _check_output(
            [
                "docker",
                "run",
                "--rm",
                "-d",
                "--label",
                "rookie.phase=4d",
                "-p",
                "127.0.0.1::5432",
                "-e",
                f"POSTGRES_PASSWORD={password}",
                "-e",
                "POSTGRES_DB=phase4d",
                "postgres:16-alpine",
            ]
        )
        stack.callback(
            subprocess.run, ["docker", "stop", "-t", "1", container], stdout=subprocess.DEVNULL
        )
        address = _check_output(["docker", "port", container, "5432/tcp"])
        if not re.fullmatch(r"127\.0\.0\.1:\d+", address):
            raise RuntimeError("Temporary PostgreSQL did not bind to loopback")
        render_port = _port()
        render_url = f"http://127.0.0.1:{render_port}"
        env = {
            **os.environ,
            **binaries,
            "DATABASE_URL": f"postgresql+asyncpg://postgres:{password}@{address}/phase4d",
            "S3_ENDPOINT_URL": f"local://{objects}",
            "S3_PUBLIC_URL": origin,
            "S3_BUCKET_NAME": "phase4d",
            "S3_ACCESS_KEY_ID": "local",
            "S3_SECRET_ACCESS_KEY": "local",
            "S3_REGION": "local",
            "MINIMAX_API_KEY": "",
            "MINIMAX_GENERATION_API_KEY": "",
            "MINIMAX_WARMUP_ENABLED": "false",
            "LLM_TRACE_PATH": "",
            "MINIMAX_JOURNEY_TRACE": "",
            "PEXELS_API_KEY": "",
            "TMPDIR": str(tmp),
            "NODE_EXTRA_CA_CERTS": str(run / "cert.pem"),
            "RENDER_PORT": str(render_port),
            "ROOKIE_PREVIEW_MEDIA_ORIGINS": origin,
            "RENDER_URL": render_url + "/render",
            "JWT_SECRET_KEY": uuid4().hex,
            "PHASE4D_BUILD_ROOT": str(run),
        }
        import psycopg2

        for attempt in range(80):
            try:
                with psycopg2.connect(
                    env["DATABASE_URL"].replace("+asyncpg", ""), connect_timeout=1
                ) as db:
                    with db.cursor() as cursor:
                        cursor.execute("SELECT 1")
                break
            except psycopg2.OperationalError:
                if attempt == 79:
                    raise
                time.sleep(0.25)
        with (out / "migration.log").open("w") as log:
            subprocess.run(
                [sys.executable, "-m", "alembic", "upgrade", "head"],
                cwd=API,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
                check=True,
            )
        log = stack.enter_context((out / "render.log").open("w"))
        proc = subprocess.Popen(
            [str(ROOT / "apps/render/node_modules/.bin/tsx"), "src/server.ts"],
            cwd=ROOT / "apps/render",
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        stack.callback(_stop_owned_process, proc)
        with httpx.Client(trust_env=False) as client:
            for attempt in range(80):
                if proc.poll() is not None:
                    raise RuntimeError(f"Isolated Render exited. See {log.name}")
                try:
                    if client.get(render_url + "/health", timeout=3).is_success:
                        break
                except httpx.RequestError:
                    pass
                if attempt == 79:
                    raise RuntimeError(f"Isolated Render readiness timeout. See {log.name}")
                time.sleep(0.25)
        yield env


async def seed_sound_library(db):
    from import_library_music import _import_one

    from app.catalog.sfx_ingest import Recording, ingest_recording
    from app.pipeline.music import CURATED_MUSIC_CATALOG, seed_default_music
    from app.tools.video.preparation import ensure_font_resources

    for entry in CURATED_MUSIC_CATALOG:
        if entry["mood"] in MUSIC_NAMES:
            await _import_one(API / "assets/music", entry)
    await seed_default_music(db)
    for raw in json.loads((API / "assets/sfx/manifest.json").read_text()):
        if raw["slug"].removeprefix("foley_") in FOLEY_NAMES:
            await ingest_recording(db, Recording.model_validate(raw), API / "assets/sfx")
    await db.commit()
    await ensure_font_resources()


def _audio_edit_ticks(data, catalog_ticks):
    from fractions import Fraction
    from io import BytesIO

    import av

    from app.editing.timing import SOURCE_TIMEBASE, quantize_ticks

    # A filled template reopens the stream, while the source catalog may store milliseconds.
    with av.open(BytesIO(data)) as container:
        stream = container.streams.audio[0]
        seconds = (
            stream.duration * stream.time_base
            if stream.duration is not None
            else Fraction(container.duration, av.time_base)
        )
    return min(catalog_ticks, quantize_ticks(seconds * SOURCE_TIMEBASE))


async def load_sound_facts(db, project):
    from uuid import UUID

    from app.models.tables import Music, SourceSnapshot
    from app.pipeline.music import default_music_id
    from app.providers import storage
    from app.tools.video.library_sfx import freeze_library_sfx
    from app.tools.video.preparation import snapshot_music_track
    from app.tools.video.sfx_synthesis import synthesize_project_sfx

    async def fact(snap):
        ticks = _audio_edit_ticks(await storage.read(snap.storage_key), snap.duration_ticks)
        return {
            "snapshot_id": str(snap.id),
            "snapshot_digest": snap.digest,
            "digest": snap.digest,
            "duration_ticks": ticks,
            "beat_grid": snap.meta.get("beat_grid", {}),
        }

    result = {}
    for mood in MUSIC_NAMES:
        song = await db.get(Music, default_music_id(mood))
        result[mood] = await fact(await snapshot_music_track(db, song, owner_id=project.user_id))
    for name in FOLEY_NAMES:
        slug = "foley_" + name
        result[slug] = await fact(await freeze_library_sfx(db, project, slug))
    await db.commit()
    for index, recipe in enumerate(("swoosh_cut", "velvet_pass", "deep_hit"), 1):
        synth = await synthesize_project_sfx(
            owner_id=project.user_id, project_id=project.id, recipe_id=recipe, seed=400 + index
        )
        result[recipe] = await fact(await db.get(SourceSnapshot, UUID(synth["audio_snapshot_id"])))
    return result


_FILM_TICK = SOURCE_TIMEBASE // 30
_FILM_SCORE = {
    "visual-craft-motion-showreel": ("promo-hybrid-anthem", 18, "institutional_dark", "#142126"),
    "visual-craft-split-match": ("promo-keynote-percussion", 15, "swiss_paper", "#10252A"),
    "vlog-cafe-split": ("promo-editorial-truth", 15, "swiss_paper", "#EEE8D9"),
    "explainers-visual-talk": ("promo-editorial-truth", 15, "vox_editorial", "#F5EEDF"),
    "product-promo-flagship-launch": ("hook-launch-22s", 15, "institutional_dark", "#0F1618"),
}


@lru_cache(maxsize=4)
def _showcase_beats(music):
    from app.editing import fonts

    api_dir = Path(fonts.__file__).resolve().parents[2]
    data = (api_dir / "assets" / "music" / f"{music}.mp3").read_bytes()
    grid = analyze_beat_grid(data)
    if not grid or not grid["beats"]:
        raise ValueError(f"Beat analysis failed for {music}")
    return [round(seconds * 30) for seconds in grid["beats"]]


def _layout(x, y, w, h):
    return {"x": x, "y": y, "width": w, "height": h}


def _source_frame_count(item):
    duration = item.get("duration_ticks")
    if duration is None:
        duration = float(item["duration_seconds"]) * SOURCE_TIMEBASE
    # The exclusive source endpoint must stay within the measured snapshot.
    return int(duration // _FILM_TICK)


def _animation(clip, prop, points, *, part=None):
    anim = {
        "animation_id": f"{clip['clip_id']}-{prop.replace('.', '-')}",
        "target_object_id": clip["object"]["object_id"],
        "property": prop,
        "keyframes": [{"at": frame * _FILM_TICK, "value": value} for frame, value in points],
    }
    if part:
        anim["text_part"] = part
    clip.setdefault("animations", []).append(anim)


def _fit_inside(box, item):
    x, y, w, h = box
    aspect = item["width"] / item["height"]
    width, height = min(w, round(h * aspect)), min(h, round(w / aspect))
    return (x + (w - width) // 2, y + (h - height) // 2, width, height)


class _ShowcaseFilm:
    """Author in output frames, then hand native, validated fields to CompositionContent."""

    def __init__(self, slug, media, sounds):
        music, seconds, style, background = _FILM_SCORE[slug]
        self.media, self.sounds = media, sounds
        self.end = seconds * 30
        self.w, self.h = (
            (1080, 1920) if slug in {"vlog-cafe-split", "explainers-visual-talk"} else (1920, 1080)
        )
        self.settings = {
            "width": self.w,
            "height": self.h,
            "background": background,
            "style": {"preset_id": style, "canvas_bg": background},
        }
        self.sources, self.tracks = {}, {}
        self.scenes, self.transitions = [], []
        self.music = music
        beats = _showcase_beats(music)
        # Begin on a measured attack. Choose a developed phrase of the long tracks.
        desired = {
            "promo-hybrid-anthem": 64,
            "promo-editorial-truth": 24,
            "promo-keynote-percussion": 32,
            "hook-launch-22s": 8,
        }[music] * 30
        available = _source_frame_count(sounds[music]) - self.end
        if available < 0:
            raise ValueError(f"Music too short for {slug}")
        start = min((b for b in beats if b <= available), key=lambda b: abs(b - desired), default=0)
        self.beats = [b - start for b in beats if start <= b < start + self.end]
        if len(self.beats) < 8:
            raise ValueError(f"Insufficient beats for {slug}")
        bed = self.sound(
            music,
            0,
            -18 if slug == "explainers-visual-talk" else -5,
            "music",
            duration=self.end,
            offset=start,
        )
        _animation(bed, "audio.gain", [(0, 0.72), (3, 1.0), (self.end - 20, 1.0), (self.end, 0.01)])

    def beat(self, target_seconds):
        return min(self.beats, key=lambda f: abs(f - 30 * target_seconds))

    def scene(self, name, start, end):
        self.scenes.append({"scene_id": name, "range": self.window(start, end)})

    @staticmethod
    def window(start, end):
        return {"start": start * _FILM_TICK, "end": end * _FILM_TICK}

    def reference(self, item):
        digest = item.get("snapshot_digest") or item.get("sha256") or item["digest"]
        binding = {"snapshot_id": item["snapshot_id"], "snapshot_digest": digest}
        self.sources[str(item["snapshot_id"])] = binding
        return dict(binding)

    def clip(self, name, start, end, role, order, obj, scene=None, **fields):
        kind = "audio" if role in {"voice", "music", "sfx", "foley"} else "visual"
        track = self.tracks.setdefault(
            (kind, order),
            {
                "track_id": f"{role}-{order}",
                "kind": kind,
                "role": role,
                "order": order,
                "clips": [],
            },
        )
        if track["role"] != role:
            raise ValueError(f"Track {order} already assigned to {track['role']}")
        clip = {
            "clip_id": name,
            "range": self.window(start, end),
            "scene_id": scene,
            "object": {"object_id": name, **obj},
            **fields,
        }
        track["clips"].append(clip)
        return clip

    def picture(
        self,
        name,
        key,
        start,
        end,
        box,
        *,
        order=0,
        scene=None,
        offset=None,
        raw_frames=None,
        grade=None,
        primitives=None,
        fit="cover",
        voice=False,
        main=False,
        mask_start=0.0,
    ):
        item = self.media[key]
        kind = item["kind"]
        source = self.reference(item)
        obj = {"kind": kind, "layout": _layout(*box), "fit": fit}
        if grade:
            obj["color_grade"] = color_grade_from_preset(grade, intensity=0.58).model_dump(
                mode="json"
            )
        duration = end - start
        fields = {}
        if kind == "video":
            obj["muted"] = not voice
            if offset is None:
                offset = round(item.get("usable_start_seconds", 0) * 30)
            available = _source_frame_count(item)
            used = duration if raw_frames is None else min(raw_frames, available - offset)
            if used < 2 or offset + used > available:
                raise ValueError(f"{key}: need {offset + used} source frames, have {available}")
            source["source_range"] = self.window(offset, offset + used)
            if raw_frames is not None:
                fields["source_time_curve"] = [
                    {"out_frame": 0, "source_ticks": offset * _FILM_TICK, "easing": "ease_out"},
                    {
                        "out_frame": duration // 3,
                        "source_ticks": (offset + round(used * 0.53)) * _FILM_TICK,
                        "easing": "ease_in_out",
                    },
                    {
                        "out_frame": 2 * duration // 3,
                        "source_ticks": (offset + round(used * 0.66)) * _FILM_TICK,
                        "easing": "ease_in",
                    },
                    {"out_frame": duration, "source_ticks": (offset + used) * _FILM_TICK},
                ]
        if primitives:
            fields["primitives"] = primitives
        if primitives and "mask" in primitives:
            obj["mask"] = {"shape": "rect", "size": [2.0, 2.0]}
        clip = self.clip(
            name,
            start,
            end,
            "main" if main or order == 0 else "overlay",
            order,
            obj,
            scene,
            source=source,
            **fields,
        )
        if primitives and "mask" in primitives:
            _animation(clip, "mask.progress", [(0, mask_start), (min(16, duration), 1.0)])
        return clip

    def text(
        self,
        name,
        value,
        start,
        end,
        box,
        size,
        color,
        *,
        font="inter",
        weight=700,
        tracking=-0.035,
        leading=1.05,
        order=50,
        graphemes=False,
        typography=False,
        align="left",
    ):
        obj = {
            "kind": "text",
            "layout": _layout(*box),
            "text": value,
            "style": {
                "font_size": size,
                "color": color,
                "font": font_ref_for_id(font),
                "weight": weight,
                "align": align,
                "letter_spacing": tracking,
                "line_height": leading,
            },
        }
        clip = self.clip(name, start, end, "title", order, obj)
        if graphemes:
            ids = [p.part_id for p in derive_text_parts(value, "grapheme")]
            _animation(
                clip,
                "opacity",
                [(0, 0.0), (5, 1.0)],
                part={"kind": "grapheme", "part_ids": ids, "stagger": _FILM_TICK},
            )
        _animation(clip, "transform.position", [(0, [0, 15]), (12, [0, 0])])
        if typography:
            clip["primitives"] = {
                "typography": {
                    "position_px": [[0.0, 0.0], [0.0, 0.0]],
                    "wght": [480.0, 760.0],
                    "letter_spacing_px": [0.5, 2.5],
                    "line_height": [1.05, 1.05],
                    "reveal": [0.94, 1.0],
                    "stroke_length_px": 0.0,
                    "word_windows": [],
                }
            }
        return clip

    def shape(
        self,
        name,
        start,
        end,
        box,
        fill,
        *,
        order,
        shape="rect",
        stroke=None,
        weight=1,
        opacity=1.0,
        radius=0,
    ):
        return self.clip(
            name,
            start,
            end,
            "overlay",
            order,
            {
                "kind": "shape",
                "shape": shape,
                "layout": _layout(*box),
                "fill": fill,
                "stroke": stroke,
                "stroke_width": weight if stroke else 0,
                "opacity": opacity,
                "corner_radius": radius,
            },
        )

    def progress(self, box, ink, *, order=36):
        x, y, w, h = box
        path = self.clip(
            "reading-progress",
            0,
            self.end,
            "overlay",
            order,
            {
                "kind": "shape",
                "shape": "path",
                "layout": _layout(x, y, w, h),
                "path": f"M1 {h / 2} L{w - 1} {h / 2}",
                "fill": None,
                "stroke": ink,
                "stroke_width": h,
            },
        )
        _animation(path, "path.reveal", [(0, 0.02), (self.end, 1.0)])
        # A moving playhead stays legible over both footage and still slot cards.
        diameter = 2 * h + 2
        start_x = round(w * 0.02)
        head = self.shape(
            "reading-playhead",
            0,
            self.end,
            (x + start_x - diameter // 2, y + (h - diameter) // 2, diameter, diameter),
            ink,
            order=order + 1,
            shape="ellipse",
        )
        _animation(head, "transform.position", [(0, [0, 0]), (self.end, [w - start_x - 1, 0])])

    def sound(self, key, start, gain, role, *, duration=None, offset=0):
        item = self.sounds[key]
        source = self.reference(item)
        frames = (
            duration
            if duration is not None
            else min(self.end - start, _source_frame_count(item) - offset)
        )
        if frames < 1:
            raise ValueError(f"{key} is missing decoded audio samples")
        source["source_range"] = self.window(offset, offset + frames)
        # Each one-shot owns a lane, so long natural tails survive adjacent hits.
        order = 0 if role == "music" else 1 + len([k for k in self.tracks if k[0] == "audio"])
        return self.clip(
            f"{key}-{start}",
            start,
            start + frames,
            role,
            order,
            {"kind": "audio", "gain_db": gain},
            source=source,
        )

    def finish(self):
        return CompositionContent.model_validate(
            {
                "settings": self.settings,
                "sources": list(self.sources.values()),
                "scenes": self.scenes,
                "timeline": {
                    "tracks": list(self.tracks.values()),
                    "transitions": self.transitions,
                },
            }
        )


def _scrim(f, name, start, end, box, *, opacity=0.88, feather=100, order=28):
    """Feather a local black backing while keeping an opaque core under the type."""
    layer = f.shape(name, start, end, box, "#05090C", order=order, opacity=opacity, radius=90)
    _animation(layer, "filter.blur", [(0, feather / 2), (end - start, feather / 2)])
    return layer


def _push(shot, frames, start=1.0, end=1.055):
    _animation(shot, "transform.scale", [(0, start), (frames, end)])


def _showcase_showreel(f):
    a, b, handle = 180, 360, 20
    full = (0, 0, f.w, f.h)
    white, amber = "#FCF8EB", "#FFAC74"
    f.scene("matter", 0, a)
    f.scene("repeat", a, b)
    for name, start, end, body in [
        ("matter", 0, a, """c.fillStyle="#FF8344";
          for(let i=0;i<192;i++){
            const t=i*Math.PI/96+frame*.01,r=height*(.23+.08*Math.sin(i*4+frame*Math.PI/49));
            c.fillRect(width/2+r*Math.cos(t),height/2+r*Math.sin(t),4,4);
          }"""),
        ("repeat", a, b, """c.fillStyle="#6DECD1";
          for(let y=0;y<height;y+=61) for(let x=(frame*1.8)%61;x<width;x+=61)c.fillRect(x,y,2,2);"""),
    ]:
        source = "export function render({ctx2d:c,frame,width,height}){" + body + "}"
        f.clip("drawing-" + name, start, end, "overlay", 9, {
            "kind":"program", "program_kind":"canvas2d", "source":source,
            "sha256":hashlib.sha256(source.encode()).hexdigest(),
            "layout":{"x":0, "y":0, "width":f.w, "height":f.h},
        }, scene=name)
    f.scene("release", b, f.end)
    # Distinct main lanes keep the outgoing photograph underneath both reveals.
    # The scene change follows the start of the incoming shot, not its handle.
    opening = f.picture(
        "moving-material",
        "showreel_architecture",
        0,
        a + handle,
        full,
        scene="matter",
        grade="cinema_teal_orange",
    )
    opening["object"].update(opacity=0.77, blend_mode="screen")
    _push(opening, a + handle, 1.0, 1.065)
    # The escalator and curved ceiling are real photographic material. A second
    # WebGL pass follows those vanishing lines across the width of the frame.
    lights = f.shape("architecture-light", 0, a, full, None, order=10)
    lights["primitives"] = {
        "particles": {
            "kind": "particle_transition",
            "seed": 38,
            "count": 260,
            "from_path": "M110 978L545 213L646 222L310 1010Z",
            "to_path": "M530 208L1825 80L1753 140L591 241Z",
            "turns": 0.85,
            "spread": 115,
            "depth": 75,
            "radius": 4.5,
            "focus_z": 0,
            "aperture": 0.065,
            "color": "#FFD5A0",
        }
    }
    _animation(lights, "filter.bloom", [(0, 0.62), (100, 0.86), (a, 0.38)])
    _animation(lights, "opacity", [(0, 0.70), (a - 16, 0.78), (a, 0.0)])
    design = f.picture(
        "moving-print",
        "showreel_design",
        a,
        b + handle,
        full,
        order=2,
        main=True,
        scene="repeat",
        grade="fuji_classic",
        primitives={
            "mask": {"kind": "inset_pill", "radius_px": 410},
            "motion_blur": {
                "kind": "directional",
                "samples": 5,
                "velocity_px": [9.0, -2.5],
                "shutter_angle_deg": 125,
            },
        },
    )
    design["object"].update(opacity=0.88, blend_mode="screen")
    design["object"]["mask"] = {"shape": "linear_wipe", "angle_deg": -21, "size": [2, 2]}
    _push(design, b + handle - a, 1.025, 1.095)
    _animation(design, "filter.blur", [(0, 9), (10, 4), (18, 0)])
    earth = f.picture(
        "moving-surface",
        "showreel_orbit",
        b,
        f.end,
        full,
        order=3,
        main=True,
        scene="release",
        primitives={"mask": {"kind": "diagonal_wipe", "angle_deg": -19}},
    )
    _push(earth, f.end - b, 1, 1.025)
    _animation(earth, "filter.blur", [(0, 8), (10, 2), (18, 0)])
    # The first act centres a bold title over the vanishing point. Let the camera
    # breathe before the cut so the architecture and the template plate read on their own.
    centre = _scrim(
        f, "architecture-vignette", 0, a, (180, 333, 1560, 408), opacity=0.91, feather=145
    )
    lead = f.text(
        "matter-heading",
        "Form in flux.",
        0,
        a,
        (122, 425, 1676, 240),
        177,
        white,
        font="inter",
        weight=800,
        align="center",
        graphemes=True,
        typography=True,
    )
    _animation(lead, "opacity", [(0, 0), (15, 1), (a - 42, 1), (a - 23, 0)])
    lead["animations"][-1]["animation_id"] += "-whole-title"
    _animation(centre, "opacity", [(0, 0), (12, 0.93), (a - 42, 0.93), (a - 23, 0)])
    _scrim(f, "print-vignette", a, f.end, (-240, 672, 1430, 560), opacity=0.93, feather=140)
    for name, copy, start, stop, size in (
        ("repeat-heading", "Find the rhythm.", a, b, 106),
        ("release-heading", "Into orbit.", b, f.end, 129),
    ):
        f.text(
            name,
            copy,
            start,
            stop,
            (100, 785, 1140, 190),
            size,
            white,
            font="inter",
            weight=800,
            tracking=-0.035,
            graphemes=True,
            typography=True,
        )
    f.progress((100, 1018, 1720, 6), amber)
    f.sound("foley_finger_snap", 0, -8, "foley")
    f.sound("swoosh_cut", a, -11, "sfx")
    f.sound("foley_olympus_shutter", b, -9, "foley")
    f.sound("deep_hit", b, -10, "sfx")


def _showcase_match(f):
    a, b, handle = 150, 300, 16
    full = (0, 0, f.w, f.h)
    for name, start, end in (("approach", 0, a), ("aperture", a, b), ("return", b, f.end)):
        f.scene(name, start, end)
    approach = f.picture(
        "approaching",
        "match_motion",
        0,
        a + handle,
        full,
        scene="approach",
        grade="cinema_teal_orange",
    )
    # Crop both photographs proportionally. The windmill hub (.484, .444)
    # and left rotor (405/1920, 525/1080) meet at the centre of the iris.
    approach["object"]["crop"] = {"x": 0.059, "y": 0.019, "width": 0.85, "height": 0.85}
    if f.media["match_aperture"]["kind"] != "video":
        raise ValueError("The circular match shot needs real motion for its variable-speed edit")
    aperture = f.picture(
        "aperture-match",
        "match_aperture",
        a,
        b + handle,
        full,
        order=2,
        main=True,
        scene="aperture",
        grade="cinema_teal_orange",
        raw_frames=b + handle - a,
        primitives={"mask": {"kind": "iris_circle", "center": [0.5, 0.5]}},
    )
    aperture["object"]["crop"] = {"x": 0.00094, "y": 0.2761, "width": 0.42, "height": 0.42}
    _push(aperture, b + handle - a, 1.0, 1.018)
    f.picture(
        "return-motion",
        "match_exit",
        b,
        f.end,
        full,
        order=3,
        main=True,
        scene="return",
        grade="cinema_teal_orange",
        primitives={
            "mask": {"kind": "stepped_blinds", "bands": 9, "stagger": 0.24},
            "mirror_tile": {
                "translation_px": [8.0, 0.0],
                "rotation_deg": 0,
                "scale": [0.98, 0.98],
                "expansion": 1.1,
            },
        },
    )
    for name, value, start, stop in (
        ("orbit-title", "IN ORBIT", 0, 75),
        ("orbit-exit", "Another revolution.", 360, f.end),
    ):
        plate = _scrim(
            f, name + "-lightfall", start, stop, (-160, 702, 1260, 500), opacity=0.89, feather=120
        )
        title = f.text(
            name,
            value,
            start,
            stop,
            (104, 826, 1000, 154),
            96,
            "#FAF7E9",
            font="oswald" if start == 0 else "inter",
            weight=600,
            tracking=0.006,
        )
        if start == 0:
            _animation(title, "opacity", [(0, 1.0), (54, 1.0), (74, 0.0)])
            _animation(plate, "opacity", [(0, 0.89), (54, 0.89), (74, 0.0)])
    f.progress((100, 1018, 1720, 5), "#D7AE8E")
    f.sound("foley_olympus_shutter", a, -8, "foley")
    f.sound("foley_finger_snap", b, -6, "foley")
    sweep = f.sound("velvet_pass", b, -13, "sfx")
    # Start the air movement gently, then lift its pitch as the shutter opens.
    # Only the synthetic accent changes speed. The scored music stays on its beat grid.
    source_range = sweep["source"]["source_range"]
    span = source_range["end"] - source_range["start"]
    frames = span // _FILM_TICK
    sweep["preserve_pitch"] = False
    sweep["source_time_curve"] = [
        {"out_frame": 0, "source_ticks": source_range["start"], "easing": [0.25, 0.20, 0.75, 0.69]},
        {
            "out_frame": frames // 3,
            "source_ticks": source_range["start"] + round(span * 0.24),
            "easing": [0.25, 0.20, 0.75, 0.69],
        },
        {
            "out_frame": 2 * frames // 3,
            "source_ticks": source_range["start"] + round(span * 0.58),
            "easing": [0.25, 0.20, 0.75, 0.69],
        },
        {"out_frame": frames, "source_ticks": source_range["end"]},
    ]


def _cover_focus(shot, item, box, *, center_x=0.5, center_y=0.5):
    """Frame a photographed subject by its measured position in source coordinates."""
    width, height = box[2:]
    ratio = width * item["height"] / (height * item["width"])
    crop_w, crop_h = min(1.0, ratio), min(1.0, 1.0 / ratio)
    cx = item.get("focus_x", center_x)
    cy = item.get("focus_y", center_y)
    shot["object"]["crop"] = {
        "x": max(0.0, min(1 - crop_w, cx - crop_w / 2)),
        "y": max(0.0, min(1 - crop_h, cy - crop_h / 2)),
        "width": crop_w,
        "height": crop_h,
    }


def _showcase_cafe(f):
    a, b = 150, 300
    paper, milk = "#FDF7EA", "#F8DDB7"
    full = (0, 0, f.w, f.h)
    f.scene("coffee-journal", 0, a)
    f.scene("cafe-table", a, b)
    f.scene("cafe-counter", b, f.end)
    first = f.picture(
        "brew-film", "cafe_motion", 0, a, full, scene="coffee-journal", grade="kodak_warm"
    )
    _cover_focus(first, f.media["cafe_motion"], full)
    _push(first, a, 1, 1.025)
    # Allocate a 16-pixel horizontal gutter between the bands and the same
    # space between the photographs. No colour field surrounds the three shots.
    top = (0, 0, 1080, 1106)
    media = f.media["cafe_motion"]
    offset = round(media.get("process_start_seconds", 0.70) * 30)
    used = min(
        round(media.get("process_source_seconds", 3.50) * 30),
        _source_frame_count(media) - offset - 1,
    )
    middle = f.picture(
        "brew-process",
        "cafe_motion",
        a,
        b,
        top,
        scene="cafe-table",
        grade="kodak_warm",
        offset=offset,
        raw_frames=used,
    )
    # The measured macro first shows the tamper descending, rotating, then dwelling
    # under the hand. Keep every section of this insert below normal playback speed.
    middle["source_time_curve"] = [
        {
            "out_frame": frame,
            "source_ticks": (offset + delta) * _FILM_TICK,
            "easing": [0.33, 0.33, 0.67, 0.67],
        }
        for frame, delta in (
            (0, 0),
            (40, round(used * 0.30)),
            (110, round(used * 0.70)),
            (b - a, used),
        )
    ]
    _cover_focus(middle, media, top)
    for name, key, rect, order in (
        ("coffee-texture", "cafe_still", (0, 1122, 532, 798), 4),
        ("coffee-detail", "cafe_detail", (548, 1122, 532, 798), 5),
    ):
        tile = f.picture(name, key, a, b, rect, order=order, grade="fuji_classic")
        _cover_focus(tile, f.media[key], rect)
    counter = f.media["cafe_bar"]
    bar_offset = round(counter.get("usable_start_seconds", 13.47) * 30)
    duration = f.end - b
    captured = min(duration, _source_frame_count(counter) - bar_offset - 1)
    bar = f.picture(
        "cafe-outro",
        "cafe_bar",
        b,
        f.end,
        full,
        scene="cafe-counter",
        grade="kodak_warm",
        offset=bar_offset,
        raw_frames=captured,
    )
    # This counter cut is 2.65 seconds in the source. Draw its natural action
    # out to five seconds without cutting back to the preceding tamping shot.
    bar["source_time_curve"] = [
        {
            "out_frame": frame,
            "source_ticks": (bar_offset + delta) * _FILM_TICK,
            "easing": [0.33, 0.33, 0.67, 0.67],
        }
        for frame, delta in (
            (0, 0),
            (45, round(captured * 0.34)),
            (105, round(captured * 0.72)),
            (duration, captured),
        )
    ]
    _cover_focus(bar, counter, full, center_x=0.32)
    _push(bar, duration, 1.0, 1.055)
    for name, english, chinese, start, end in (
        ("morning", "Morning, slowly.", "咖啡馆手记", 0, a),
        ("counter", "At the counter.", "吧台的日常", b, f.end),
    ):
        title_y = 276 if start == 0 else 134
        scrim_box = (-170, -206, 1420, 848) if start == 0 else (-195, -302, 1480, 785)
        _scrim(f, name + "-gradient", start, end, scrim_box, opacity=0.90, feather=190)
        headline = f.text(
            name + "-journal",
            english,
            start,
            end,
            (76, title_y, 944, 145),
            91,
            paper,
            font="editorial-serif",
            weight=400,
            leading=1.2,
            tracking=-0.038,
        )
        _animation(
            headline,
            "opacity",
            [(0, 0.0), (9, 1.0)],
            part={
                "kind": "word",
                "part_ids": [p.part_id for p in derive_text_parts(english, "word")],
                "stagger": 3 * _FILM_TICK,
            },
        )
        f.text(
            name + "-note",
            chinese,
            start,
            end,
            (82, title_y + 153, 910, 93),
            49,
            milk,
            font="lxgw-wenkai",
            weight=500,
            tracking=0.05,
            graphemes=True,
            leading=1.2,
            order=51,
        )
    f.progress((64, 1825, 952, 6), "#F6CFA4")
    f.sound("foley_small_bell", 0, -13, "foley")
    f.sound("foley_glass_tick", a, -12, "foley")
    f.sound("foley_page_turn", f.beat(8.5), -12, "foley")
    f.sound("velvet_pass", b, -15, "sfx")


def _showcase_talk(f):
    a, b = 135, 315
    f.scene("conversation", 0, f.end)
    speaker = f.media["talk"]
    full = (0, 0, f.w, f.h)
    # Keep a single, normal-speed source and an unbroken embedded audio stream.
    # Move the existing portrait under the cutaway rather than splitting its slot.
    face = f.picture("speaker-original", "talk", 0, f.end, full, scene="conversation", voice=True)
    _cover_focus(face, speaker, full)
    bottom_offset = round(1224 - speaker.get("face_height", 0.41) * f.h)
    bottom_offset = min(920, max(300, bottom_offset))
    _animation(
        face,
        "transform.position",
        [
            (0, [0, 0]),
            (a - 1, [0, 0]),
            (a, [0, bottom_offset]),
            (b - 1, [0, bottom_offset]),
            (b, [0, 0]),
            (f.end, [0, 0]),
        ],
    )
    inset = (0, 0, f.w, f.h // 2)
    broll = f.picture("talk-card", "talk_card", a, b, inset, order=6)
    _cover_focus(broll, f.media["talk_card"], inset)
    # Ease the still into the frame while holding the half-screen seam fixed.
    broll["object"]["mask"] = {"shape": "rect", "size": [1.0, 1.0]}
    _animation(broll, "transform.scale", [(0, 1.045), (5, 1.016), (12, 1.0)])
    _animation(
        broll,
        "mask.size",
        [(0, [1 / 1.045, 1 / 1.045]), (5, [1 / 1.016, 1 / 1.016]), (12, [1.0, 1.0])],
    )
    f.shape("conversation-seam", a, b, (0, 957, 1080, 6), "#DDD4BA", order=20)
    title = speaker["film_title"]
    note = speaker["film_note"]
    conclusion = speaker["film_conclusion"]
    for name, value, start, stop in (
        ("speaker-title", title, 0, a),
        ("speaker-keyword", note, a, b),
        ("speaker-conclusion", conclusion, b, f.end),
    ):
        # The source manifest supplies short, verbatim phrases and their cue times.
        # A two-line capsule clears the centre of the face in both layouts.
        if not value.strip():
            raise ValueError(f"{name} requires a source-grounded phrase")
        lines = value.count(chr(10)) + 1
        longest = max(len(line) for line in value.splitlines())
        size = min(73, round(900 / max(1, longest * 0.57)))
        height = round(size * (1.23 * lines + 0.50))
        top = 1660 - height
        caption_width = min(954, max(326, round(longest * size * 0.63) + 108))
        caption_x = (f.w - caption_width) // 2
        capsule = f.shape(
            name + "-capsule",
            start,
            stop,
            (caption_x, top - 29, caption_width, height + 63),
            "#111B21",
            radius=55,
            order=30,
            opacity=0.93,
        )
        caption = f.text(
            name,
            value,
            start,
            stop,
            (caption_x + 25, top, caption_width - 50, height),
            size,
            "#FFF8E8",
            weight=700,
            leading=1.23,
            align="center",
            tracking=-0.012,
        )
        parts = derive_text_parts(value, "word")
        words = [p.part_id for p in parts]
        cues = speaker.get("word_cues", {}).get(name)
        if cues is None:
            cues = [0.13 * i for i in range(len(words))]
        if len(cues) != len(words):
            raise ValueError(f"{name} needs a source cue for each spoken word")
        if cues and min(cues) >= 0.25:
            first_word = min(stop - start - 5, round(min(cues) * 30))
            _animation(capsule, "opacity", [(0, 0), (first_word - 4, 0), (first_word + 2, 0.93)])
        # Word windows keep the recording's timing and redistribute when a viewer
        # replaces a caption with fewer or more words.
        caption["primitives"] = {
            "typography": {
                "position_px": [[0, 0], [0, 0]],
                "wght": [700, 700],
                "letter_spacing_px": [-0.012 * size, -0.012 * size],
                "line_height": [1.23, 1.23],
                "reveal": [1, 1],
                "stroke_length_px": 0,
                "word_windows": [
                    {"start_s": start / 30 + cue, "end_s": start / 30 + cue + 0.11} for cue in cues
                ],
            }
        }
        accent_words = speaker.get("keywords", {}).get(
            name, ("joy", "patients", "staff", "massages")
        )
        accents = [i for i, part in enumerate(parts) if part.text.casefold() in accent_words]
        if not accents:
            accents = [i for i, part in enumerate(parts) if any(c.isalnum() for c in part.text)][
                -1:
            ]
        # A single selection remains well-defined even when several old words
        # map to the same short replacement. Hidden words reveal their colour on cue.
        _animation(
            caption,
            "text.color",
            [(0, "#FFC978"), (stop - start - 1, "#FFC978")],
            part={"kind": "word", "part_ids": [words[i] for i in accents], "stagger": 0},
        )
    f.progress((68, 1813, 944, 6), "#E8B867")
    f.sound("foley_cherry_key", a, -17, "foley")
    f.sound("foley_switch", b, -17, "foley")
    f.sound("velvet_pass", b, -21, "sfx")


def _showcase_product(f):
    a, b = f.beat(4.5), f.beat(10.1)
    f.scene("introduction", 0, a)
    f.scene("in-action", a, b)
    f.scene("detail", b, f.end)
    hero = f.media["product_hero"]
    motion = f.media["product_motion"]
    full = (0, 0, 1920, 1080)
    portrait = f.picture(
        "product-portrait", "product_hero", 0, a, full, scene="introduction", grade="clean_studio"
    )
    # Frame the pitch control and keep the 4:3 numbered plate's legend below the caption card.
    portrait["object"]["crop"] = {"x": 0, "y": 0.21, "width": 1, "height": 0.75}
    f.picture(
        "product-mechanism",
        "product_motion",
        a,
        b,
        full,
        scene="in-action",
        grade="clean_studio",
        offset=max(12, round(motion.get("usable_start_seconds", 0) * 30)),
    )
    f.transitions.append(
        {
            "transition_id": "product-crossfade",
            "from_clip_id": "product-portrait",
            "to_clip_id": "product-mechanism",
            "kind": "crossfade",
            "duration": 12 * _FILM_TICK,
            "alignment": "center",
        }
    )
    # Closing plate goes to an inlaid photograph, leaving room for the product name and figures.
    closing = f.picture(
        "product-closeup",
        "product_detail",
        b,
        f.end,
        _fit_inside((812, 100, 985, 880), f.media["product_detail"]),
        scene="detail",
        grade="clean_studio",
        primitives={"mask": {"kind": "diagonal_wipe", "angle_deg": -22.0}},
        mask_start=0.52,
    )
    _animation(closing, "transform.scale", [(0, 1.015), (f.end - b, 1.055)])
    f.shape(
        "launch-caption-plate",
        0,
        a,
        (78, 705, 425, 250),
        "#101C1E",
        order=22,
        opacity=0.88,
        radius=24,
    )
    f.shape(
        "detail-caption-plate",
        a,
        b,
        (102, 96, 647, 145),
        "#101C1E",
        order=22,
        opacity=0.84,
        radius=20,
    )
    f.shape("launch-mark", 0, a, (112, 727, 88, 8), "#BCCFC0", order=23)
    f.shape("detail-mark", a, b, (132, 124, 64, 5), "#BCCFC0", order=23)
    f.shape("closing-rule", b, f.end, (100, 755, 577, 2), "#879995", order=24)
    f.text(
        "launch-name",
        hero["film_title"],
        0,
        a,
        (108, 750, 373, 178),
        63,
        "#F6F1E3",
        font="inter",
        weight=700,
        leading=1.09,
    )
    f.text(
        "launch-feature",
        hero["film_feature"],
        a,
        b,
        (132, 153, 593, 80),
        40,
        "#E9EEDF",
        font="inter",
        weight=600,
        tracking=-0.026,
    )
    f.text(
        "launch-figure",
        hero["film_figure"],
        b,
        f.end,
        (98, 433, 702, 148),
        100,
        "#F4EFDF",
        font="inter",
        weight=600,
        leading=1.12,
        tracking=0.014,
    )
    # The title and opus number are legible on the photographed record's red label.
    f.text(
        "label-caption",
        f.media["product_detail"]["record_label"],
        b,
        f.end,
        (102, 595, 660, 75),
        42,
        "#B9C9BA",
        font="inter",
        weight=400,
        tracking=0.023,
        leading=1.15,
        order=51,
    )
    f.progress((100, 1048, 1718, 4), "#C5CFAB")
    f.sound("foley_latch_seat", 0, -9, "foley")
    f.sound("foley_metal", a, -11, "foley")
    f.sound("deep_hit", b, -9, "sfx")


def build_flagship_content(slug, media, sounds):
    """Return editable native content. Video audio survives only on the replaceable speaker."""
    film = _ShowcaseFilm(slug, media, sounds)
    {
        "visual-craft-motion-showreel": _showcase_showreel,
        "visual-craft-split-match": _showcase_match,
        "vlog-cafe-split": _showcase_cafe,
        "explainers-visual-talk": _showcase_talk,
        "product-promo-flagship-launch": _showcase_product,
    }[slug](film)
    return film.finish()


# The stock catalogue pins the provider record and the independently decoded original bytes.
# Each tuple contains provider, stable id, kind, media SHA-256, and credit-record SHA-256.
_FLAGSHIP_STOCK = {
    "showreel_architecture": (
        "internet_archive",
        "mall-escalator-2022/MallEscalator2022.mov",
        "video",
        "266f36723a5ae138a63dab9ed800e0bb4af0de1985c1aafd2a16365fad37ddd6",
        "5517e25972fc4d16e7d9a369dd16e94d79b44f01816976dd90f5d9e2e1543b15",
    ),
    "showreel_design": (
        "internet_archive",
        "shadow-of-the-window/Shadow of the Window.mov",
        "video",
        "2cc8c8ba60679ab371bfe3a624616933f732369663eebe1ae9d0d638b6bf1cfd",
        "9a3e5d0947a50f6c9b0d94489366f5a95785720e800d6c3f75104b671cd068f1",
    ),
    "match_motion": (
        "internet_archive",
        "windmill_201501/windmill.mp4",
        "video",
        "963764863424f1ca5ee0c6a2efcbf8f355c6a549a41c68fb75b3158b64bca5d4",
        "4279bfa5876360ff490ee37d79f38d862944c7f36e6a24fe82e26c7fba5638a3",
    ),
    "match_aperture": (
        "wikimedia",
        "151956010",
        "video",
        "2d3fe5649bfa0b26df13f54bec49cdfbc736c033d498325b22d10596982d3f69",
        "5389598625054d2b734dd8646bae874b1ee70c583d9542ed108672ceb637c3c6",
    ),
    "match_exit": (
        "internet_archive",
        "f-n-mv-ev-wind-turbine-mountain-0001-16-9/f n mv ev wind turbine mountain_0001 16-9.webm",
        "video",
        "119073f01f748f25abf971bfed7b78aaa9b8089ca3aea184bbfe8f801b84f179",
        "0a7a09815b82d95d7036b483c6e785ed20560a2bc7f2a467236ebd2e5b761200",
    ),
    "product_motion": (
        "internet_archive",
        "RecordPlayer/RecordPlayer.webm",
        "video",
        "202e3624b25cfd0da8339362f2e8a5288d2b3c84bb2f5631d717a3c928cea54b",
        "1188d92befb973d55d1b32e5f107180d6e6b1d2defd7514ffb1fd0dbfa2f5339",
    ),
    "talk": (
        "internet_archive",
        "walter-reeds-facility-dogs-make-an-impact/23-0006-120 (DOD_109734741).mp4",
        "video",
        "4749e379bfb8ce9c63266a7f659973484b8dce0c405c57bc08aaa584e0f0eda6",
        "a821564988b72335e0ecf9eef39f29b8758f4b2abeb808c4dbcfbd567f11df5e",
    ),
    "talk_replacement": (
        "internet_archive",
        "21-0003-735-force-master-chief-director-of-the-hospital-corps-"
        "delta-variant-update/"
        "21-0003-735 Force Master Chief Director of the Hospital Corps DELTA Variant Update.mp4",
        "video",
        "161f3245a7510b12971305414ec07f038b39ac6903995b95fa7ccd718a4d4804",
        "5cc0f8cd2106a37baa65d2c76338fd8a6992f43d6c8f44eea9cc76a7c5764edf",
    ),
    "talk_card": (
        "internet_archive",
        "walter-reeds-facility-dogs-make-an-impact/23-0006-122 (7885638).jpg",
        "image",
        "6cec4e70e7c4f854c484095d2e795d6db0fe163fa09b4d5fa8a0b629c2140ce1",
        "fea26e872afa6456a9e137bba85c964795859d065d51bf9bbce3b8bf01ec19a4",
    ),
    "showreel_orbit": (
        "internet_archive",
        "Time-lapseAstronautPhotographyOfEarth/TimeLapse_AfricaAndMideast_720p.mov",
        "video",
        "8f37d0320c83497e36b134579f63208fd6e64a363d91334b3cb6ff23da4dce2f",
        "1f4938eb8013ef6d8bdf0bdfaadde4505fa9a11a2b4238e79dc286ad3c3b40fc",
    ),
    "cafe_motion": (
        "wikimedia",
        "39846123",
        "video",
        "86a047248b8d61968150fdc9afc4295fafbec2245d1ea5dc7cf3b6d577fe86f1",
        "b2349c999b8829eeaae57bee417348dc6d1f6ab563249f413009a9fbbd5c321f",
    ),
    "cafe_bar": (
        "wikimedia",
        "39845880",
        "video",
        "6834a4d56758f17c4c16e9523b17087635eb5883a933de08d4b08e47da7e390c",
        "1e4e42a813927a9f5411f0992b32911dfc0b36035346f242465d4900a449e994",
    ),
    "product_hero": (
        "internet_archive",
        "msurmaturntable/IMG_2608.jpg",
        "image",
        "4d8910e02a153b932bd426d0db77b8df37b9896de2b3b1aa70d68078e7d0ebd9",
        "ca2d43a14b798595c3e2baf8b4ba1a680fe1259452a18eb974e0083469285864",
    ),
    "cafe_still": (
        "wikimedia",
        "41936",
        "image",
        "12bfeec57d828c4f60c619a9a7bfdfed3e62773b455b9ce84788492524030653",
        "5a3a136820705781b631dc935c3559c0d5bb4363bb00d7cd6ce075c9131733e0",
    ),
    "cafe_detail": (
        "internet_archive",
        "3192-001/3192-008.JPG",
        "image",
        "935737c6669ebb93a753fab8624e57ab0bb7d67ad05dc0557f0fc39deecfdc8e",
        "a3ec0ea22206ac936e36e6755f5561147676cc8830728e48cb642ebe3d202236",
    ),
    "product_detail": (
        "internet_archive",
        "VinylRecordLP10inch/Vinyl_record_LP_10inch.png",
        "image",
        "d64435b19d6460255a7461bf3803f4dfba1c4ff07e31ccc5875398739b3eba9b",
        "b0972145fa03755a2227f51493f81dfc0c7d80fcf672c916224d90fe31fe66c7",
    ),
}

_FLAGSHIP_EDITORIAL = {
    "match_motion": {"usable_start_seconds": 3},
    "match_aperture": {},
    "product_motion": {"usable_start_seconds": 0.5},
    "talk": {
        "usable_start_seconds": 32.733333,
        "focus_x": 0.4256,
        "face_height": 0.2418,
        "film_title": "A lot of joy",
        "film_note": "To the patients\nbut also the staff",
        "film_conclusion": "Look for massages",
        "word_cues": {
            "speaker-title": [1.71, 2.37, 2.55, 2.69],
            "speaker-keyword": [0.81, 1.45, 1.91, 2.17, 2.41, 2.57, 2.75],
            "speaker-conclusion": [0.01, 2.11, 2.43],
        },
    },
    "talk_replacement": {"usable_start_seconds": 97.9},
    "talk_card": {"focus_x": 0.55},
    "showreel_orbit": {"usable_start_seconds": 15.75},
    "cafe_motion": {
        "usable_start_seconds": 17.7,
        "process_start_seconds": 0.7,
        "process_source_seconds": 3.5,
        "focus_x": 0.50,
    },
    "cafe_bar": {"usable_start_seconds": 13.47, "focus_x": 0.32},
    "product_hero": {
        "film_title": "Analog,\nin motion.",
        "film_feature": "A stylus reads the groove.",
        "film_figure": "10-INCH LP",
        "figure_source": {
            "field": "metadata.title",
            "value": "Vinyl Record LP 10inch",
            "source_url": "https://archive.org/details/VinylRecordLP10inch",
        },
    },
    "cafe_still": {},
    "cafe_detail": {},
    "product_detail": {"record_label": "Capriccio italien, Op. 45"},
}


def _stock_evidence_sha(member):
    import hashlib
    import json
    from dataclasses import asdict

    record = json.dumps(asdict(member), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(record.encode()).hexdigest()


async def _fetch_stock_attempt(cache, pin):
    """Re-resolve the reviewed provider identity and freeze its exact bytes and credits."""
    import hashlib
    import json
    from dataclasses import asdict

    from app.providers import stock_media as stock
    from app.tools.video.stock_media import _media_format

    provider, provider_id, kind, digest, credit_sha = pin
    if provider == "wikimedia":
        pages = await stock._commons_pages(pageids=provider_id)
        if len(pages) != 1:
            raise ValueError(f"Commons record {provider_id} is no longer available")
        member = stock._commons_member(pages[0])
    elif provider == "internet_archive":
        item_id, filename = provider_id.split("/", 1)
        member = stock._archive_member(await stock._archive_record(item_id), kind, filename)
    else:
        raise ValueError(f"Unsupported stock provider {provider}")
    if (
        member.kind != kind
        or member.provider_id != provider_id
        or _stock_evidence_sha(member) != credit_sha
    ):
        raise ValueError(f"Source identity or rights have changed for {provider_id}")
    data = await stock.download_candidate(member)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Source bytes have changed for {provider_id}")
    suffix, _ = _media_format(data, kind)
    original = cache / (digest + suffix)
    _write_stock_cache_file(original, data)
    evidence = cache / (digest + ".json")
    _write_stock_cache_file(
        evidence, (json.dumps(asdict(member), ensure_ascii=False, indent=2) + "\n").encode()
    )
    return original, member


def _write_stock_cache_file(path, data):
    import tempfile
    from pathlib import Path

    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".stock-", delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


async def _fetch_stock_original(cache, pin):
    import asyncio
    import sys

    from app.providers.stock_media import StockMediaError

    for attempt in range(3):
        try:
            return await _fetch_stock_attempt(cache, pin)
        except StockMediaError as exc:
            if "HTTP 429" not in str(exc) or attempt == 2:
                raise
            # The existing provider reports status but strips headers. The media CDN's observed
            # Retry-After for this acquisition is 600 seconds, longer than the search API's wait.
            print(
                f"{pin[0]} is rate limiting the download. Retrying {pin[1]} in 600 seconds.",
                file=sys.stderr,
                flush=True,
            )
            await asyncio.sleep(600)


def _read_stock_cache(cache, pin):
    import hashlib
    import json

    from app.providers.stock_media import StockCandidate
    from app.tools.video.stock_media import _media_format

    provider, provider_id, kind, digest, credit_sha = pin
    evidence = cache / (digest + ".json")
    if evidence.is_file():
        member = StockCandidate(**json.loads(evidence.read_text()))
        if (member.provider, member.provider_id, member.kind) != (
            provider,
            provider_id,
            kind,
        ) or _stock_evidence_sha(member) != credit_sha:
            raise ValueError(f"Cached rights evidence is invalid for {provider_id}")
        for path in cache.glob(digest + ".*"):
            if path == evidence:
                continue
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(
                    f"Cached bytes differ from the reviewed original for {provider_id}"
                )
            suffix, _ = _media_format(data, kind)
            if path.suffix == suffix:
                return path, member
    return None


async def _cached_stock_original(cache, pin):
    original = _read_stock_cache(cache, pin)
    if original is not None:
        return original
    return await _stock_cold_download(cache, pin)


async def _stock_public_dns_worker(cache, pin):
    """Isolated child: use DNS over HTTPS for the selected stock provider only."""
    import asyncio
    import ipaddress
    from pathlib import Path

    import httpx

    from app.providers import stock_media
    from app.tools.research.capture import _ip_allowed

    async def public_records(host):
        async with httpx.AsyncClient(
            trust_env=False, follow_redirects=False, timeout=8
        ) as resolver:
            replies = await asyncio.gather(
                *(
                    resolver.get(
                        "https://dns.google/resolve", params={"name": host, "type": family}
                    )
                    for family in ("A", "AAAA")
                )
            )
        addresses = []
        for response, record_type in zip(replies, (1, 28), strict=True):
            response.raise_for_status()
            packet = response.json()
            question = packet.get("Question") or []
            if (
                packet.get("Status") != 0
                or packet.get("TC") is not False
                or len(question) != 1
                or question[0].get("type") != record_type
                or question[0].get("name", "").rstrip(".") != host
            ):
                raise ValueError(f"Incomplete public DNS response for {host}")
            addresses.extend(
                ipaddress.ip_address(row["data"])
                for row in packet.get("Answer", [])
                if row.get("type") in {1, 28}
            )
        if not addresses or not all(_ip_allowed(address) for address in addresses):
            raise ValueError(f"Public DNS returned an unauthorized address for {host}")
        return [str(address) for address in dict.fromkeys(addresses)]

    # The child performs exactly one acquisition. The parent/API process and the system resolver
    # retain their normal DNS configuration. The provider still validates and pins every TLS hop.
    stock_media._resolve_verified_ips = public_records
    await _fetch_stock_original(Path(cache), pin)


async def _stock_cold_download(cache, pin):
    import asyncio
    import json
    import os
    import sys
    from pathlib import Path

    from app.providers.stock_media import StockMediaError

    mode = os.environ.get("ROOKIE_FLAGSHIP_STOCK_DNS", "auto")
    if mode not in {"auto", "system", "public"}:
        raise ValueError("ROOKIE_FLAGSHIP_STOCK_DNS must be auto, system, or public")
    if mode != "public":
        try:
            return await _fetch_stock_original(cache, pin)
        except StockMediaError as exc:
            if mode == "system" or "dns resolved to internal address:" not in str(exc):
                raise
    child_code = (
        "import asyncio,json,runpy,sys; scope=runpy.run_path(sys.argv[1]); "
        "asyncio.run(scope['_stock_public_dns_worker'](sys.argv[2],json.loads(sys.argv[3])))"
    )
    child = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        child_code,
        str(Path(__file__).resolve()),
        str(cache),
        json.dumps(pin),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    _, err = await child.communicate()
    if child.returncode:
        raise RuntimeError(
            f"Stock download failed for {pin[1]}: {err.decode(errors='replace')[-1600:]}"
        )
    return _read_stock_cache(cache, pin)


async def register_flagship_media(db, project, conversation, out_dir, keys=None):
    """Bind reviewed stock originals to owned project Assets and immutable SourceSnapshots."""
    from dataclasses import asdict
    from pathlib import Path
    from uuid import uuid5

    from app.chat.service import record_candidates_log
    from app.editing.timing import SOURCE_TIMEBASE
    from app.models.schemas import AssetStatus, AssetType
    from app.models.tables import Asset, now_utc
    from app.providers import storage
    from app.tools.video.preparation import (
        snapshot_image_asset,
        snapshot_video_asset,
        store_source_bytes,
    )
    from app.tools.video.stock_media import _media_format

    if (
        not storage.is_local_storage()
        or conversation.project_id != project.id
        or conversation.user_id != project.user_id
    ):
        raise ValueError("Stock imports require local storage and the owning build conversation")
    cache = Path(out_dir).resolve() / "media-cache"
    cache.mkdir(parents=True, exist_ok=True)
    media = {}
    for key in dict.fromkeys(keys if keys is not None else _FLAGSHIP_STOCK):
        pin = _FLAGSHIP_STOCK[key]
        original, member = await _cached_stock_original(cache, pin)
        digest = pin[3]
        set_id = uuid5(conversation.id, f"{member.provider}:{member.provider_id}")
        asset_id = uuid5(project.id, f"stock:{set_id}:0")
        record = asdict(member)
        origin = {
            **record,
            "kind": "stock_media",
            "media_kind": member.kind,
            "attribution": member.attribution,
            "candidate_set_id": str(set_id),
            "member_index": 0,
            "sha256": digest,
        }
        event = {
            "kind": "stock_set",
            "candidate_set_id": str(set_id),
            "topic": member.title,
            "asset_id": None,
            "members": [{**record, "attribution": member.attribution, "member_index": 0}],
            "unavailable_providers": {},
        }
        await record_candidates_log(db, conversation.id, [event], ref=f"stock:{set_id}")
        data = original.read_bytes()
        suffix, mime = _media_format(data, member.kind)
        storage_key = (
            f"{project.user_id}/projects/{project.id}/uploads/stock-{asset_id}-{digest}{suffix}"
        )
        asset = await db.get(Asset, asset_id)
        if asset is None:
            await storage.save(storage_key, data, content_type=mime)
            asset = Asset(
                id=asset_id,
                project_id=project.id,
                user_id=project.user_id,
                title=member.title[:255],
                type=AssetType(member.kind),
                file_url=storage_key,
                processing_status=AssetStatus.COMPLETED,
                processed_at=now_utc(),
                meta={
                    "origin": origin,
                    "size_bytes": len(data),
                    "content_type": mime,
                    "content_sha256": digest,
                },
            )
            db.add(asset)
            await db.flush()
        elif asset.meta.get("origin") != origin or asset.file_url != storage_key:
            raise ValueError(f"Conflicting project asset for {key}")
        if member.kind == "video":
            if suffix in {".webm", ".ogv"}:
                await store_source_bytes(data, suffix, mime, directory=storage.snapshot_dir(project.user_id, project.id))
            snapshot = await snapshot_video_asset(db, asset, owner_id=project.user_id)
        else:
            snapshot = await snapshot_image_asset(db, asset, owner_id=project.user_id)
        if snapshot.digest != digest or snapshot.meta.get("origin") != origin:
            raise ValueError(f"Immutable stock snapshot mismatch for {key}")
        size = snapshot.meta.get("media") or snapshot.meta
        width, height = size["width"], size["height"]
        # Square record photography spends all its pixels on the displayed square. The closing
        # frame is 880px tall and its largest scale is 1.055, below the original's 959px.
        hd_pixels = width * height >= 1280 * 720
        if (
            min(width, height) < 720
            or not hd_pixels
            or (member.kind == "video" and max(width, height) < 1280)
        ):
            raise ValueError(f"Stock original below HD for {key}: {width} x {height}")
        seconds = snapshot.duration_ticks / SOURCE_TIMEBASE if snapshot.duration_ticks else None
        media[key] = {
            "path": str(original),
            "kind": member.kind,
            "asset_id": str(asset.id),
            "snapshot_id": str(snapshot.id),
            "sha256": digest,
            "snapshot_digest": digest,
            "duration_seconds": seconds,
            "duration_ticks": snapshot.duration_ticks,
            "origin": origin,
            "width": width,
            "height": height,
            "has_audio": bool(size.get("has_audio")),
            **_FLAGSHIP_EDITORIAL.get(key, {}),
        }
        if member.kind == "video":
            asset.duration_seconds = round(seconds)
    await db.commit()
    return media


# Local export and release metadata for the five curated Home sections.
FLAGSHIP_ROWS = {
    "visual-craft-motion-showreel": (
        "motion-design",
        "16:9",
        "Motion Studies",
        "动态字形实验",
        "Animate my [headline] over the uploaded footage.",
        "用上传的镜头编排动态标题：[主标题]。",
    ),
    "visual-craft-split-match": (
        "visual-effects",
        "16:9",
        "Circles in Motion",
        "圆形之间",
        "Match the circular details in my [two shots].",
        "把[两个镜头]里的圆形细节剪成匹配转场。",
    ),
    "vlog-cafe-split": (
        "everyday",
        "9:16",
        "The Café Diary",
        "咖啡馆手记",
        "Cut a split-screen café diary about [place or moment].",
        "围绕[地点或瞬间]剪一支竖屏咖啡馆日记。",
    ),
    "explainers-visual-talk": (
        "visual-talks",
        "9:16",
        "One Idea, Illustrated",
        "一个观点的图解",
        "Illustrate [one idea] from my speaker's original recording.",
        "为原声讲解中的[一个核心观点]配上图解。",
    ),
    "product-promo-flagship-launch": (
        "beat-launch",
        "16:9",
        "Hardware in Focus",
        "设计细部发布",
        "Introduce [product] through its details and verified specifications.",
        "用细节特写与真实参数发布[产品名称]。",
    ),
}


def _file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _release_draft(slug, blueprint, spec, template_composition=None):
    from types import SimpleNamespace
    from uuid import UUID

    from app.skills.templatize import _draft_for_template, load_composition_template

    provenance = spec["provenance"]
    version = SimpleNamespace(
        composition_id=UUID(provenance["composition_id"]),
        id=UUID(provenance["composition_version_id"]),
    )
    draft = _draft_for_template(version, blueprint, spec, template_composition)
    # Stable owner/name keeps revised releases on one Skill. The source hashes
    # and revision still identify the exact immutable package being published.
    draft.name = f"showcase-{slug}"
    draft.description = FLAGSHIP_ROWS[slug][2]
    draft.source_uri = f"showcase://{slug}"
    load_composition_template(
        SimpleNamespace(
            references=[item.model_dump(mode="json") for item in draft.references],
            source_hash=draft.source_hash,
        )
    )
    return draft


def _font_credits(spec):
    from app.editing.fonts import DISPLAY_FONTS, FONT_FILES

    pinned = {font["digest"]: font for font in (*FONT_FILES, *DISPLAY_FONTS.values())}
    entries = []
    for digest in dict.fromkeys(font["digest"] for font in spec["fonts"]):
        font = pinned[digest]
        family = font["family"]
        license_file = "NotoEmoji-OFL.txt" if family == "Noto Emoji" else "OFL.txt"
        license_name = "SIL Open Font License 1.1"
        if family.startswith("DejaVu"):
            license_file = "LICENSE_DEJAVU"
            license_name = "Bitstream Vera / DejaVu"
        entries.append(
            {
                "category": "bundled_font",
                "kind": "font",
                "attribution": family,
                "font_file": font["filename"],
                "sha256": digest,
                "license": license_name,
                "license_file": f"licenses/{license_file}",
            }
        )
    return entries


async def _frame_cropped_slot_plates(result, files):
    """Keep the real source framing editable and its neutral artwork inside the visible crop."""
    import io
    from fractions import Fraction
    from pathlib import PurePosixPath

    from PIL import Image, ImageChops, ImageDraw, ImageOps

    from app.providers import storage
    from app.skills.templatize import _movie_frames, _still_movie

    blueprint, spec = result["blueprint"], result["demo_video_spec"]
    manifest = {entry["path"]: entry for entry in blueprint["assets"]}
    clips = {clip["clip_id"]: clip for track in spec["tracks"] for clip in track["clips"]}
    fps = Fraction(spec["fps"]["num"], spec["fps"]["den"])

    async def replace_asset(key, pixels):
        old = manifest.pop(key)
        digest = hashlib.sha256(pixels).hexdigest()
        path = f"assets/{digest}{PurePosixPath(key).suffix}"
        entry = dict(
            old,
            path=path,
            sha256=digest,
            byte_size=len(pixels),
            storage_key=f"template-media/{PurePosixPath(path).name}",
        )
        manifest[path] = entry
        # The same numbered plate is referenced by both the preview and the editable timeline.
        for source in blueprint.get("template_sources", []):
            if source["path"] != key:
                continue
            source.update(path=path, sha256=digest)
            composition = result["template_composition"]
            for binding in composition["sources"]:
                if binding["snapshot_id"] == source["snapshot_id"]:
                    binding["snapshot_digest"] = digest
            for track in composition["timeline"]["tracks"]:
                for clip in track["clips"]:
                    ref = clip.get("source")
                    if ref and ref["snapshot_id"] == source["snapshot_id"]:
                        ref["snapshot_digest"] = digest
        files.pop(key)
        files[path] = pixels
        await storage.save(entry["storage_key"], pixels, content_type=entry["mime_type"])
        return path, digest

    for slot in result["slots"]:
        if slot["kind"] not in {"video", "image"}:
            continue
        clip = clips[slot["clip_id"]]
        obj = clip["object"]
        layout = obj.get("layout")
        if not layout or obj.get("fit") != "cover":
            continue
        with Image.open(io.BytesIO(files[slot["preview_key"]])) as plate:
            width, height = plate.size
            crop = obj.get("crop") or {"x": 0, "y": 0, "width": 1, "height": 1}
            cw, ch = crop["width"] * width, crop["height"] * height
            aspect = layout["width"] / layout["height"]
            vw, vh = min(cw, ch * aspect), min(ch, cw / aspect)
            centred_title = slot["clip_id"] == "moving-material"
            lower_caption = slot["clip_id"] in {
                "product-portrait",
                "moving-print",
                "moving-surface",
                "approaching",
                "return-motion",
            }
            if vw >= width * 0.92 and vh >= height * 0.92 and not (centred_title or lower_caption):
                continue
            x = round(crop["x"] * width + (cw - vw) / 2)
            y = round(crop["y"] * height + (ch - vh) / 2)
            vw, vh = round(vw), round(vh)
            bg = plate.getpixel((0, 0))
            safe = Image.new("RGB", plate.size, bg)
            short = min(width, height)
            # Re-use both pieces of the original raster, including its licensed type
            # and its source-aspect label. Neither the canvas nor the crop changes.
            inset = short // 24
            border = max(2, short // 650 + 2)
            centre = plate.crop(
                (inset + border, round(height * 0.18), width - inset - border, round(height * 0.82))
            )
            footer = plate.crop(
                (
                    2 * inset - 1,
                    round(height - 2 * inset - short * 0.064),
                    width - 2 * inset,
                    height - 2 * inset + 1,
                )
            )

            def trim(picture):
                bounds = ImageChops.difference(
                    picture, Image.new("RGB", picture.size, bg)
                ).getbbox()
                return picture.crop(bounds) if bounds else picture

            centre, footer = trim(centre), trim(footer)
            ink = min(
                (color for _, color in centre.getcolors(centre.width * centre.height)), key=sum
            )
            unit = min(vw, vh)
            margin = max(2, round(unit * 0.07))
            draw = ImageDraw.Draw(safe)
            draw.rectangle(
                (x + margin, y + margin, x + vw - margin, y + vh - margin),
                outline=ink,
                width=max(1, round(unit / 400)),
            )
            number_width = 0.44 if slot["clip_id"] == "speaker-original" else 0.58
            number_height = 0.26 if centred_title else 0.35
            number = ImageOps.contain(
                centre,
                (round(vw * number_width), round(vh * number_height)),
                Image.Resampling.LANCZOS,
            )
            cy = (
                0.225 if centred_title else 0.215 if slot["clip_id"] == "speaker-original" else 0.47
            )
            safe.paste(
                number, (x + (vw - number.width) // 2, y + round(vh * cy - number.height / 2))
            )
            label = ImageOps.contain(
                footer, (round(vw * 0.55), max(1, round(unit * 0.034))), Image.Resampling.LANCZOS
            )
            baseline = round(vh * 0.60) if lower_caption else vh - margin * 2
            safe.paste(label, (x + margin * 2, y + baseline - label.height))
            stream = io.BytesIO()
            safe.save(stream, format="PNG", compress_level=9)
            png = stream.getvalue()
        old_media = slot["media_key"]
        preview, png_sha = await replace_asset(slot["preview_key"], png)
        media, digest = preview, png_sha
        if slot["kind"] == "video":
            total = _movie_frames(clip, clip["source"], fps)
            media, digest = await replace_asset(old_media, _still_movie(png, total, fps))
        slot.update(preview_key=preview, png_sha256=png_sha, media_key=media, media_sha256=digest)
        clip["source"].update(url=media, digest=digest)
    blueprint["assets"] = result["assets"] = [manifest[k] for k in sorted(manifest)]


async def export_flagship_template(db, *, owner_id, version_id, slug, output_dir, render_url):
    import shutil
    from tempfile import TemporaryDirectory

    import httpx

    from app.config import settings
    from app.skills.templatize import resolve_template_media, run_templatize
    from scripts.templatize_composition import write_bundle

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    bundle = output_dir / "template-bundle"
    previous = output_dir / ".previous-template-bundle"
    # A completed render carries its gate through the directory swap. Finish
    # installing it if a previous process stopped before the last atomic rename.
    if (bundle / ".pending-audit.json").is_file():
        (bundle / ".pending-audit.json").replace(output_dir / "template-audit.json")
    if previous.exists():
        if bundle.exists():
            shutil.rmtree(previous)
        else:
            previous.rename(bundle)
    result, files = await run_templatize(
        db,
        owner_id=owner_id,
        composition_version_id=version_id,
        publish_ready_check=True,
        save=True,
        resolve_asset_urls=False,
    )
    if result["public_eligible"] is not True or result["blocking_issues"]:
        raise ValueError(f"{slug}: template rights check failed")
    await _frame_cropped_slot_plates(result, files)
    spec = result["demo_video_spec"]
    draft = _release_draft(slug, result["blueprint"], spec, result.get("template_composition"))
    endpoint = render_url.rstrip("/").removesuffix("/render") + "/render-mp4"
    render_spec = resolve_template_media(spec, result["assets"])
    with TemporaryDirectory(prefix=".template-export-", dir=output_dir) as temp:
        stage = Path(temp) / "template-bundle"
        stage.mkdir()
        write_bundle(stage, result, files)
        (stage / "licenses").mkdir()
        for entry in _font_credits(spec):
            source = API / "assets/fonts" / Path(entry["license_file"]).name
            shutil.copyfile(source, stage / entry["license_file"])
        async with httpx.AsyncClient(
            timeout=settings.render_timeout_seconds, trust_env=False
        ) as http:
            async with http.stream(
                "POST", endpoint, json={"engine": "html", "spec": render_spec}
            ) as res:
                if res.status_code != 200:
                    raise ValueError(
                        f"{slug}: template render {res.status_code}: {(await res.aread())[:2000]!r}"
                    )
                with (stage / "demo.mp4").open("wb") as video:
                    async for chunk in res.aiter_bytes():
                        video.write(chunk)
        if not (stage / "demo.mp4").stat().st_size:
            raise ValueError(f"{slug}: empty template render")
        audit = stage / ".pending-audit.json"
        _json_file(
            audit,
            {
                "slug": slug,
                "public_eligible": result["public_eligible"],
                "blocking_issues": result["blocking_issues"],
                "source_hash": draft.source_hash,
                "skill_version_id": result["skill_version_id"],
                "composition_version_id": str(version_id),
            },
        )
        if bundle.exists():
            bundle.rename(previous)
        try:
            stage.rename(bundle)
        except OSError:
            if previous.exists():
                previous.rename(bundle)
            raise
        (bundle / ".pending-audit.json").replace(output_dir / "template-audit.json")
        if previous.exists():
            shutil.rmtree(previous)
    return result


def _prepare_flagship_release(root):
    """Validate all five packages and local bytes before allowing destination I/O."""
    packages = {}
    objects = {}
    for slug in FLAGSHIP_ROWS:
        directory = root / slug
        bundle = directory / "template-bundle"
        gate = json.loads((directory / "template-audit.json").read_text())
        blueprint = json.loads((bundle / "blueprint.json").read_text())
        spec = json.loads((bundle / "demo_video_spec.json").read_text())
        editable = None
        if blueprint.get("template_composition") == "template_composition.json":
            editable = json.loads((bundle / "template_composition.json").read_text())
        draft = _release_draft(slug, blueprint, spec, editable)
        if (
            gate.get("slug") != slug
            or gate.get("public_eligible") is not True
            or gate.get("blocking_issues") != []
            or gate.get("source_hash") != draft.source_hash
            or gate.get("composition_version_id") != spec["provenance"]["composition_version_id"]
        ):
            raise ValueError(f"{slug}: template does not match its public eligibility audit")
        files = {}
        for item in blueprint["assets"]:
            path = bundle / item["path"]
            digest = item["sha256"]
            if path.stat().st_size != item["byte_size"] or _file_digest(path) != digest:
                raise ValueError(f"{slug}: corrupted template asset {path.name}")
            objects[item["storage_key"]] = (path, digest, item["mime_type"])
        measurements = json.loads((directory / "specifications.json").read_text())
        if measurements.get("slug") != slug:
            raise ValueError(f"{slug}: media specifications belong to a different film")
        expected = {
            "flagship.mp4": measurements.get("flagship", {}).get("sha256"),
            "poster.webp": measurements.get("poster_sha256"),
        }
        for name, mime in (("flagship.mp4", "video/mp4"), ("poster.webp", "image/webp")):
            path = directory / name
            if not path.is_file() or not path.stat().st_size:
                raise ValueError(f"{slug}: missing or empty {name}")
            digest = _file_digest(path)
            if digest != expected[name]:
                raise ValueError(f"{slug}: {name} differs from the inspected media specifications")
            key = f"showcase/phase-4d/{slug}/{digest}{path.suffix}"
            objects[key] = (path, digest, mime)
            files[name] = key
        packages[slug] = (draft, files)
    return packages, objects


async def publish_flagships(bundle_dir, curator_email, *, dry_run=False, session_factory=None):
    """Import one complete, immutable release, optionally planning it entirely offline."""
    from sqlalchemy import func, or_, select
    from sqlalchemy.dialects.postgresql import insert

    from app.catalog.showcase import showcase_seed_row
    from app.models.tables import ShowcaseDemo, User
    from app.providers import storage
    from app.skills.store import import_external_skill

    if not curator_email or not curator_email.strip():
        raise ValueError("A curator email is required")
    packages, objects = _prepare_flagship_release(Path(bundle_dir))
    result = {
        "dry_run": dry_run,
        "object_count": len(objects),
        "objects_uploaded": 0,
        "films": {
            slug: {"source_hash": draft.source_hash, **files}
            for slug, (draft, files) in packages.items()
        },
    }
    if dry_run:
        result["object_keys"] = sorted(objects)
        return result
    if session_factory is None:
        from app.models.database import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    async with session_factory() as db, db.begin():
        curator = (
            await db.execute(
                select(User).where(
                    func.lower(User.email) == curator_email.strip().lower(),
                )
            )
        ).scalar_one_or_none()
        if curator is None:
            raise ValueError("Curator email has no account in the target database")
        # Serialize exactly these five curated slugs, including first-ever imports by two callers.
        await db.execute(
            select(func.pg_advisory_xact_lock(func.hashtextextended("showcase/phase-4d", 0)))
        )
        for key, (path, digest, mime) in sorted(objects.items()):
            if await storage.exists(key):
                if hashlib.sha256(await storage.read(key)).hexdigest() != digest:
                    raise ValueError(
                        f"Destination object does not match its content address: {key}"
                    )
                continue
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"Source changed during publish: {path}")
            await storage.save(key, data, content_type=mime)
            result["objects_uploaded"] += 1
        for order, (slug, (draft, files)) in enumerate(packages.items(), 1):
            version, reused = await import_external_skill(db, owner_id=curator.id, draft=draft)
            section, aspect, title, title_zh, prompt, prompt_zh = FLAGSHIP_ROWS[slug]
            values = showcase_seed_row(
                dict(
                    slug=slug,
                    section=section,
                    aspect=aspect,
                    title=title,
                    title_zh=title_zh,
                    prompt=prompt,
                    prompt_zh=prompt_zh,
                    video_url=storage.public_url(files["flagship.mp4"]),
                    poster_url=storage.public_url(files["poster.webp"]),
                    sort_order=order,
                    featured=False,
                    published=True,
                    template_reference={"kind": "external", "skill_version_id": str(version.id)},
                )
            )
            change = insert(ShowcaseDemo).values(**values)
            fields = {k: getattr(change.excluded, k) for k in values if k != "slug"}
            await db.execute(
                change.on_conflict_do_update(
                    index_elements=[ShowcaseDemo.slug],
                    set_=fields,
                    where=or_(
                        *(getattr(ShowcaseDemo, k).is_distinct_from(v) for k, v in fields.items())
                    ),
                )
            )
            result["films"][slug].update(
                skill_version_id=str(version.id),
                skill_version=version.version,
                reused=reused,
                showcase_id=str(
                    await db.scalar(select(ShowcaseDemo.id).where(ShowcaseDemo.slug == slug))
                ),
            )
    return result


def _source_audio_levels(path, start_s, length_s):
    """Measure decoded PCM only over the window used by the replacement speaker."""
    import os
    import re
    import subprocess

    probe = subprocess.run(
        [
            os.environ["ROOKIE_FFMPEG"],
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "info",
            "-ss",
            str(start_s),
            "-i",
            str(path),
            "-t",
            str(length_s),
            "-map",
            "0:a:0",
            "-af",
            "volumedetect",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    names = ("mean_volume", "max_volume")
    levels = {}
    for name in names:
        match = re.search(rf"{name}: ([-0-9.]+) dB", probe.stderr)
        if match is None:
            raise ValueError(f"Missing {name} from decoded narration")
        levels[name + "_dbfs"] = float(match[1])
    if levels["max_volume_dbfs"] < -60:
        raise ValueError("Narration window is silent")
    return levels


async def verify_flagship_fill(client, *, slug, skill_version_id, output_dir, media_for_slot):
    from uuid import UUID

    from app.models.database import AsyncSessionLocal
    from app.models.tables import CompositionVersion

    def require(response, expected):
        if response.status_code != expected:
            route = response.request.url.path.split("runtime-bundle/")[0]
            raise ValueError(
                f"{slug} {response.request.method} {route} "
                f"returned {response.status_code}: {response.text[:1500]}"
            )
        return response

    root = Path(output_dir)
    report = {"slug": slug, "skill_version_id": str(skill_version_id), "requests": [], "slots": {}}
    preview_url = f"/api/v1/skills/{skill_version_id}/slot-preview"
    preview = require(await client.get(preview_url), 200).json()
    report["requests"].append({"method": "GET", "path": preview_url, "status": 200})
    reviewed = json.loads((root / "template-bundle/blueprint.json").read_text())["slots"]
    if [(s["code"], s["kind"]) for s in preview["slots"]] != [
        (s["code"], s["kind"]) for s in reviewed
    ]:
        raise ValueError(f"{slug}: preview slot manifest differs from the audited package")
    project = require(
        await client.post("/api/v1/projects", json={"title": FLAGSHIP_ROWS[slug][2]}), 201
    ).json()
    project_url = f"/api/v1/projects/{project['id']}"
    report["project_id"] = project["id"]
    values, uploads, paths = {}, {}, {}
    edits = ("New light", "Look closer", "A second look", "Details", "In focus")
    for slot in reviewed:
        code, kind = slot["code"], slot["kind"]
        if kind == "text":
            values[code] = {"text": edits[(slot["slot_number"] - 1) % len(edits)]}
            report["slots"][code] = {"kind": kind, **values[code]}
            continue
        path = Path(media_for_slot(slot))
        paths[code] = path
        cache_key = (kind, path)
        if cache_key not in uploads:
            with path.open("rb") as content:
                response = await client.post(
                    project_url + "/assets/upload",
                    data={"type": kind},
                    files={"file": (path.name, content)},
                )
            asset_id = require(response, 201).json()["id"]
            uploads[cache_key] = {"kind": kind, "asset_id": asset_id, "sha256": _file_digest(path)}
        evidence = uploads[cache_key]
        values[code] = {"asset_id": evidence["asset_id"]}
        report["slots"][code] = evidence
    require(
        await client.post(
            "/api/v1/chat",
            json={
                "project_id": project["id"],
                "first_message": True,
                "message": f"Apply {FLAGSHIP_ROWS[slug][2]}",
                "skill": {"kind": "external", "skill_version_id": str(skill_version_id)},
                "template_slots": values,
            },
        ),
        201,
    )
    report["requests"].append(
        {"method": "POST", "path": "/api/v1/chat", "status": 201, "template_slots": len(values)}
    )
    bench = require(await client.get(project_url + "/workbench"), 200).json()
    heads = [v for comp in bench["compositions"] for v in comp["versions"]]
    if len(heads) != 1 or heads[0]["version"] != 1 or heads[0]["supports_html_runtime"] is not True:
        raise ValueError(f"{slug}: Workbench did not produce a single HTML v1")
    head = heads[0]
    report["requests"].append(
        {
            "method": "GET",
            "path": project_url + "/workbench",
            "status": 200,
            "version": 1,
            "version_id": head["version_id"],
            "supports_html_runtime": True,
        }
    )
    version_id = head["version_id"]
    async with AsyncSessionLocal() as db:
        saved = await db.get(CompositionVersion, UUID(version_id))
        tracks = saved.timeline["tracks"]
        clips = {c["clip_id"]: (t, c) for t in tracks for c in t["clips"]}
        for slot in reviewed:
            code = slot["code"]
            _, clip = clips[slot["clip_id"]]
            if slot["kind"] == "text":
                matches = clip["object"]["text"] == values[code]["text"]
            else:
                matches = clip["source"]["snapshot_digest"] == report["slots"][code]["sha256"]
            if not matches:
                raise ValueError(f"{slug} {code}: saved v1 differs from the replacement")
        if slug == "explainers-visual-talk":
            track, speaker = clips[reviewed[0]["clip_id"]]
            if (
                reviewed[0]["kind"] != "video"
                or speaker["object"].get("muted", False)
                or speaker.get("audio_override")
                or track["role"] not in {"main", "overlay", "voice", "dialogue"}
            ):
                raise ValueError("Slot [01] must supply the original unmuted voice")
            overlaps_music = any(
                t["role"] == "music"
                and c["range"]["start"] < speaker["range"]["end"]
                and c["range"]["end"] > speaker["range"]["start"]
                for t in tracks
                for c in t["clips"]
            )
            if not overlaps_music:
                raise ValueError("Narration does not overlap the music bus")
            window = speaker["source"]["source_range"]
            report["speaker"] = {
                "slot": "[01]",
                "source_sha256": speaker["source"]["snapshot_digest"],
                "muted": False,
                "voice_bus_track_role": track["role"],
                "music_overlap": True,
                "audio_override": None,
                **_source_audio_levels(
                    paths["[01]"],
                    window["start"] / 90000,
                    (window["end"] - window["start"]) / 90000,
                ),
            }
    runtime_url = project_url + f"/compositions/{version_id}/runtime-bundle"
    runtime = require(await client.post(runtime_url), 201).json()
    manifest, events = runtime["manifest"], runtime["audio_events"]
    if (
        {b["bus"] for b in manifest["audio_buses"]} != {"voice", "music", "sfx", "foley"}
        or manifest["mode"] != "preview_live"
        or not events
    ):
        raise ValueError(f"{slug}: incomplete runtime audio contract")
    report["requests"].append({"method": "POST", "path": runtime_url, "status": 201})
    require(await client.get(runtime["entry_url"]), 200)
    report["iframe_entry_status"] = 200
    report["runtime_digest"] = manifest["provenance"]["runtime_digest"]
    report["audio_buses"] = [b["bus"] for b in manifest["audio_buses"]]
    report["audio_events"] = events
    baked = None
    if len(events) == 1:
        e = events[0]
        candidate = f"assets/{e['source_sha256']}.m4a"
        if any(a["path"] == candidate for a in manifest["assets"]):
            served = require(
                await client.get(runtime["entry_url"].rsplit("/", 1)[0] + "/" + candidate), 200
            )
            if hashlib.sha256(served.content).hexdigest() != e["source_sha256"]:
                raise ValueError("Served premix does not match its manifest digest")
            output = manifest["output"]
            frames = manifest["duration_frames"]
            duration = round(frames * 48000 * output["fps"]["den"] / output["fps"]["num"])
            if (
                e["bus"] != "sfx"
                or e["start_sample"]
                or e["duration_samples"] != duration
                or e["gain_db"] != 0
                or e["ducking"]
            ):
                raise ValueError("Invalid baked preview audio event")
            baked = {"sha256": e["source_sha256"], "samples": duration, "http_status": 200}
    if slug in {"explainers-visual-talk", "visual-craft-split-match"} and baked is None:
        raise ValueError(
            f"{slug}: the audible time curve or voice ducking requires a verified preview premix"
        )
    report["baked_four_bus_mix"] = baked
    _json_file(root / "use-template.json", report)
    return report


def _credit_text(credits):
    lines = []
    for entry in credits:
        parts = (
            entry.get("title"),
            entry.get("attribution"),
            entry.get("license"),
            entry.get("source_url"),
            entry.get("license_url"),
            entry.get("changes"),
        )
        lines.append(" | ".join(dict.fromkeys(p for p in parts if p)))
    return "\n".join(lines)


def attach_flagship_credits(movie, credits):
    """Embed the attribution in the published film."""
    target = movie.with_suffix(".credits.mp4")
    try:
        subprocess.run(
            [
                os.environ["ROOKIE_FFMPEG"],
                "-nostdin",
                "-v",
                "error",
                "-y",
                "-i",
                str(movie),
                "-map",
                "0",
                "-c",
                "copy",
                "-metadata",
                "comment=" + _credit_text(credits),
                "-movflags",
                "+faststart",
                str(target),
            ],
            check=True,
        )
        target.replace(movie)
    finally:
        target.unlink(missing_ok=True)


def _poster_xmp(directory):
    from xml.sax.saxutils import escape

    rights = _credit_text(json.loads((directory / "attributions.json").read_text()))
    return (
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:rights>'
        '<rdf:Alt><rdf:li xml:lang="x-default">'
        + escape(rights)
        + "</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>"
    ).encode()


def inspect_movie(movie, directory, *, template, slug):
    """Decode the entire film; sample the same decoded frames used for the contact sheet."""
    from fractions import Fraction

    import av
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    probe = json.loads(
        _check_output(
            [
                os.environ["ROOKIE_FFPROBE"],
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                str(movie),
            ]
        )
    )
    video = next(s for s in probe["streams"] if s["codec_type"] == "video")
    audio = next(s for s in probe["streams"] if s["codec_type"] == "audio")
    w, h = (1080, 1920) if FLAGSHIP_ROWS[slug][1] == "9:16" else (1920, 1080)
    fps = Fraction(video["avg_frame_rate"])
    total = int(video["nb_frames"])
    seconds = float(probe["format"]["duration"])
    low, high = (16, 20) if slug == SLUGS[0] else (14, 16)
    if (
        (video["width"], video["height"], fps, video["codec_name"]) != (w, h, 30, "h264")
        or not low <= total / fps <= high
        or abs(seconds - float(total / fps)) > 0.08
        or (audio["codec_name"], int(audio["sample_rate"]), audio["channels"]) != ("aac", 48000, 2)
    ):
        raise ValueError(f"{movie}: unexpected audiovisual specification")
    fixed_spec = json.loads((directory / "flagship-spec.json").read_text())
    if slug == SLUGS[3]:
        first_cut, last_cut = 135, 315
    else:
        main_clips = sorted(
            (
                clip
                for track in fixed_spec["tracks"]
                if track["role"] == "main"
                for clip in track["clips"]
            ),
            key=lambda clip: clip["start_frame"],
        )
        first_cut, last_cut = (clip["start_frame"] for clip in main_clips[1:])
    if template:
        selected = [36, first_cut + 8, first_cut + 44, last_cut + 10, last_cut + 46, total - 17]
        if slug == SLUGS[4]:
            dissolve = next(t for t in fixed_spec["transitions"] if t["kind"] == "crossfade")
            selected[1] = dissolve["end_frame"] + 1
    else:
        selected = [
            36,
            first_cut - 24,
            first_cut + 8,
            first_cut + 44,
            last_cut - 20,
            last_cut + 8,
            last_cut + 54,
            total - 17,
        ]
    if slug == SLUGS[3]:
        selected = (
            [106, 141, 237, 311, 390, total - 12]
            if template
            else [18, 106, 141, 237, 292, 323, 391, total - 12]
        )
    targets = set(selected)
    cell_w, cell_h = (360, 640) if h > w else (640, 360)
    gap, label = 12, 34
    sheet = Image.new(
        "RGB", (2 * cell_w + 3 * gap, len(targets) // 2 * (cell_h + label + gap) + gap), "#1c2023"
    )
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.truetype(str(API / "assets/fonts/DejaVuSansMono.ttf"), 19)
    previous = None
    frozen_start = 0
    stills = []
    count = 0
    poster_frame = (
        selected[1] if slug == SLUGS[3] else selected[0] if slug in SLUGS[:3] else selected[3]
    )
    still_run = max_still_run = 0
    black_frames, white_frames, repeated_frames = [], [], []
    seen_frames = {}
    previous_digest = None
    with av.open(str(movie)) as src:
        for i, frame in enumerate(src.decode(video=0)):
            count += 1
            pixels = frame.to_ndarray(format="yuv420p")
            frame_digest = hashlib.sha256(pixels).digest()
            if frame_digest in seen_frames:
                repeated_frames.append({"frame": i, "matches": seen_frames[frame_digest]})
            else:
                seen_frames[frame_digest] = i
            still_run = still_run + 1 if frame_digest == previous_digest else 1
            max_still_run = max(still_run, max_still_run)
            previous_digest = frame_digest
            small = frame.reformat(width=96, height=96, format="gray").to_ndarray()
            if np.quantile(small, 0.995) <= 9:
                black_frames.append(i)
            if np.quantile(small, 0.005) >= 248:
                white_frames.append(i)
            if previous is not None and np.mean(np.abs(small.astype(np.int16) - previous)) > 0.23:
                if i - frozen_start >= 30:
                    stills.append([frozen_start, i - 1])
                frozen_start = i
            previous = small.astype(np.int16)
            if i in targets:
                pic = frame.to_image()
                if not template and i == poster_frame:
                    pic.save(
                        directory / "poster.webp", quality=92, method=6, xmp=_poster_xmp(directory)
                    )
                index = sorted(targets).index(i)
                x = gap + (index % 2) * (cell_w + gap)
                y = gap + (index // 2) * (cell_h + gap + label)
                pic.thumbnail((cell_w, cell_h), Image.Resampling.LANCZOS)
                sheet.paste(pic, (x + (cell_w - pic.width) // 2, y + (cell_h - pic.height) // 2))
                stamp = f"{i // 30:02d}s + {i % 30:02d}f   /   frame {i:03d}"
                draw.text((x + 2, y + cell_h + 4), stamp, font=font, fill="#f0eee9")
    if count - frozen_start >= 30:
        stills.append([frozen_start, count - 1])
    blanks = sorted(black_frames + white_frames)
    stem = "template" if template else "flagship"
    sheet.save(directory / f"{stem}-contact.jpg", quality=93, subsampling=0)
    loudness = subprocess.run(
        [
            os.environ["ROOKIE_FFMPEG"],
            "-nostdin",
            "-hide_banner",
            "-nostats",
            "-i",
            str(movie),
            "-vn",
            "-af",
            "loudnorm=print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    stats = json.loads(re.search(r'\{[^{}]*"input_i"[^{}]*\}', loudness.stderr)[0])
    integrated, peak = float(stats["input_i"]), float(stats["input_tp"])
    if count != total or blanks or repeated_frames or not -70 < integrated < 0 or peak > 0:
        raise ValueError(
            f"{movie}: frame count {count}/{total}, blank frames {blanks[:20]}, "
            f"repeat positions {repeated_frames[:25]}, audio {integrated} LUFS / {peak} dBTP"
        )
    return {
        "width": w,
        "height": h,
        "fps": str(fps),
        "frames": count,
        "duration": seconds,
        "video_codec": video["codec_name"],
        "audio_codec": audio["codec_name"],
        "audio_rate": int(audio["sample_rate"]),
        "channels": audio["channels"],
        "integrated_lufs": integrated,
        "true_peak_dbtp": peak,
        "blank_frames": blanks,
        "black_frames": black_frames,
        "white_frames": white_frames,
        "repeated_frames": repeated_frames,
        "longest_repeated_frame_run": max_still_run,
        "low_motion_intervals": stills,
        "contact_frames": sorted(targets),
        "sha256": _file_digest(movie),
    }


async def render_flagship(spec, target):
    from copy import deepcopy

    import httpx

    from app.config import settings
    from app.pipeline.rendering import absolutize_video

    endpoint = settings.render_url.rstrip("/").removesuffix("/render") + "/render-mp4"
    temp = target.with_suffix(".partial.mp4")
    try:
        async with httpx.AsyncClient(
            trust_env=False, timeout=settings.render_timeout_seconds
        ) as http:
            async with http.stream(
                "POST", endpoint, json={"spec": absolutize_video(deepcopy(spec)), "engine": "html"}
            ) as r:
                if r.status_code != 200:
                    raise ValueError(
                        f"HTML render failed {r.status_code}: {(await r.aread())[:1600]!r}"
                    )
                with temp.open("wb") as output:
                    async for chunk in r.aiter_bytes():
                        output.write(chunk)
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)


async def _stock_and_sound_credits(db, slug, version):
    from app.models.tables import Composition
    from app.skills.templatize import _catalog_evidence, _owned_facts, _source_credit

    composition = await db.get(Composition, version.composition_id)
    facts = await _owned_facts(db, composition.owner_id, version)
    credits = []
    for record in facts.values():
        await _catalog_evidence(db, record)
        credit = _source_credit(record)
        if not credit:
            raise ValueError(f"{slug}: missing permission evidence for {record['digest']}")
        entry = {**credit, "sha256": record["digest"], "kind": record["kind"]}
        origin = record["meta"].get("origin", {})
        if credit["category"] == "stock_media":
            entry.update(
                {
                    k: origin[k]
                    for k in (
                        "provider",
                        "provider_id",
                        "title",
                        "author",
                        "source_url",
                        "media_url",
                        "license",
                        "license_url",
                    )
                    if k in origin
                }
            )
            entry["changes"] = "Excerpt or still, resized, composed and color graded for this edit."
        elif credit["category"] == "library_foley":
            row = next(
                r
                for r in json.loads((API / "assets/sfx/manifest.json").read_text())
                if r["slug"] == origin["slug"]
            )
            entry.update(
                {k: row[k] for k in ("slug", "file", "attribution", "license", "source_url")}
            )
        elif credit["category"] == "platform_music":
            entry["title"] = record["meta"]["music"]["title"]
        else:
            entry.update({k: origin[k] for k in ("engine", "recipe_id", "seed", "spec_sha256")})
        credits.append(entry)
    return sorted(credits, key=lambda x: (x["category"], x["sha256"]))


def _fill_media(directory, stock, slug):
    """Stage different, real uploads for a new user's project, including synced on-camera audio."""
    from app.editing.timing import SOURCE_TIMEBASE

    blueprint = json.loads((directory / "template-bundle/blueprint.json").read_text())
    spec = json.loads((directory / "flagship-spec.json").read_text())
    originals = {
        c["clip_id"]: c["source"]["digest"]
        for t in spec["tracks"]
        for c in t["clips"]
        if c["source"]
    }
    windows = {
        c["clip_id"]: c.get("source_range", {})
        for t in blueprint["edit_timing"]["tracks"]
        for c in t["clips"]
    }
    cache = directory.parent / "fill-media"
    cache.mkdir(exist_ok=True)
    provenance = {}
    selected_sources = set()

    def select_upload(slot):
        kind = slot["kind"]
        index = slot["slot_number"] - 1
        source_digest = originals[slot["clip_id"]]
        if kind == "image":
            alternatives = [
                m for m in stock.values() if m["kind"] == "image" and m["sha256"] != source_digest
            ]
            chosen = alternatives[index % len(alternatives)]
            provenance[slot["code"]] = {
                "kind": kind,
                "sha256": chosen["sha256"],
                "origin": chosen["origin"],
            }
            _json_file(directory / "refill-sources.json", provenance)
            return Path(chosen["path"])
        voice = slug == "explainers-visual-talk" and slot["code"] == "[01]"
        window = windows[slot["clip_id"]]
        seconds = (window["end"] - window["start"]) / SOURCE_TIMEBASE
        candidates = [
            m
            for m in stock.values()
            if m["kind"] == "video"
            and m["duration_seconds"] >= seconds + 0.5
            and (not voice or m["has_audio"])
        ]
        candidates = [m for m in candidates if m["sha256"] != source_digest]
        if voice:
            replacement = stock["talk_replacement"]["sha256"]
            candidates = [m for m in candidates if m["sha256"] == replacement]
        candidates.sort(key=lambda m: (m["sha256"] in selected_sources, -m["duration_seconds"]))
        if not candidates:
            raise ValueError(
                f"{slug} {slot['code']}: no alternate footage with sufficient edit handles"
            )
        chosen = candidates[0]
        selected_sources.add(chosen["sha256"])
        # Supply browser-compatible uploads and keep source audio on the replacement interview.
        length = min(chosen["duration_seconds"], max(seconds + 1, 16.0))
        preferred = chosen.get("usable_start_seconds", 0)
        start = min(max(0, chosen["duration_seconds"] - length), preferred)
        ident = f"{chosen['sha256'][:20]}-{start:.3f}-{length:.3f}-{'voice' if voice else 'silent'}"
        target = cache / (ident + ".mp4")
        checksum_file = target.with_suffix(".sha256")
        if not (
            target.is_file()
            and checksum_file.is_file()
            and checksum_file.read_text().strip() == _file_digest(target)
        ):
            temp = target.with_suffix(".partial.mp4")
            command = [
                os.environ["ROOKIE_FFMPEG"],
                "-nostdin",
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-ss",
                str(start),
                "-i",
                str(chosen["path"]),
                "-t",
                str(length),
                "-map",
                "0:v:0",
                "-vf",
                "scale='min(1920,iw)':-2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-crf",
                "19",
                "-preset",
                "veryfast",
                "-threads",
                "4",
            ]
            command += (
                ["-map", "0:a:0", "-c:a", "aac", "-ar", "48000", "-ac", "2"] if voice else ["-an"]
            )
            subprocess.run([*command, "-movflags", "+faststart", str(temp)], check=True)
            temp.replace(target)
            checksum_file.write_text(_file_digest(target) + "\n")
        provenance[slot["code"]] = {
            "kind": kind,
            "origin": chosen["origin"],
            "original_sha256": chosen["sha256"],
            "in_seconds": start,
            "length_seconds": length,
            "uploaded_sha256": _file_digest(target),
        }
        _json_file(directory / "refill-sources.json", provenance)
        return target

    return select_upload


async def build_one_film(db, project, stock, sounds, slug, out):
    from collections import Counter

    from app.config import settings
    from app.editing.store import apply_composition_edits
    from app.tools.video.export import fixed_export_spec

    directory = out / slug
    directory.mkdir(exist_ok=True)
    content = build_flagship_content(slug, stock, sounds)
    composition, version, _ = await apply_composition_edits(
        db,
        owner_id=project.user_id,
        origin_project_id=project.id,
        name=FLAGSHIP_ROWS[slug][2],
        content=content,
    )
    spec, missing = await fixed_export_spec(db, project, composition, version)
    if missing:
        raise ValueError(f"{slug}: missing fixed inputs {missing}")
    videos = [
        {"clip_id": clip["clip_id"], "track": track["role"], "muted": clip["object"]["muted"]}
        for track in spec["tracks"]
        for clip in track["clips"]
        if clip["object"]["kind"] == "video"
    ]
    audible = [video for video in videos if not video["muted"]]
    if len(audible) != int(slug == "explainers-visual-talk") or any(
        v["track"] != "main" for v in audible
    ):
        raise ValueError(f"{slug}: unexpected embedded video audio routing")
    credits = await _stock_and_sound_credits(db, slug, version)
    if slug == "product-promo-flagship-launch":
        figure = stock["product_hero"]["figure_source"]
        record = next(row for row in credits if row.get("source_url") == figure["source_url"])
        if record["title"] != figure["value"]:
            raise ValueError("Product specification differs from the reviewed archive catalogue")
        record["featured_specification"] = {"text": stock["product_hero"]["film_figure"], **figure}
        record["photographed_record_label"] = stock["product_detail"]["record_label"]
    credits.extend(_font_credits(spec))
    _json_file(directory / "attributions.json", credits)
    _json_file(directory / "flagship-spec.json", spec)
    print(f"HTML render: {slug}", flush=True)
    await render_flagship(spec, directory / "flagship.mp4")
    attach_flagship_credits(directory / "flagship.mp4", credits)
    result = await export_flagship_template(
        db,
        owner_id=project.user_id,
        version_id=version.id,
        slug=slug,
        output_dir=directory,
        render_url=settings.render_url,
    )
    movie, demo = await asyncio.gather(
        *(
            asyncio.to_thread(
                inspect_movie, directory / path, directory, template=is_demo, slug=slug
            )
            for path, is_demo in (("flagship.mp4", False), ("template-bundle/demo.mp4", True))
        )
    )
    _json_file(
        directory / "specifications.json",
        {
            "slug": slug,
            "flagship": movie,
            "template_demo": demo,
            "poster_sha256": _file_digest(directory / "poster.webp"),
            "embedded_video_audio": videos,
            "slots": dict(Counter(s["kind"] for s in result["slots"])),
            "public_eligible": result["public_eligible"],
            "blocking_issues": result["blocking_issues"],
        },
    )


def write_review_page(out):
    """Build a portable review from the same decoded files and HTTP receipts as the release."""
    from html import escape

    from app.skills.templatize import _plate_aspect_label

    seen, films, cards = {}, [], []
    for slug in SLUGS:
        directory = out / slug
        metrics = json.loads((directory / "specifications.json").read_text())
        credits = json.loads((directory / "attributions.json").read_text())
        receipt = json.loads((directory / "use-template.json").read_text())
        blueprint = json.loads((directory / "template-bundle/blueprint.json").read_text())
        demo = json.loads((directory / "template-bundle/demo_video_spec.json").read_text())
        texts = [
            clip["object"]["text"]
            for track in demo["tracks"]
            for clip in track["clips"]
            if clip["object"]["kind"] == "text"
        ]
        if any("]" in re.sub(r"\[\d+\]", "", text) for text in texts):
            raise ValueError(f"{slug}: unmatched bracket in the packaged title")
        labels = {
            slot["code"]: _plate_aspect_label(**slot["dimensions"])
            for slot in blueprint["slots"]
            if slot["kind"] in {"image", "video"}
        }
        if any(re.search(r"\d{4}", value) for value in labels.values()):
            raise ValueError(f"{slug}: four-digit plate aspect label")
        photos = [credit for credit in credits if credit["category"] == "stock_media"]
        for credit in photos:
            for identifier in (credit["sha256"], (credit["provider"], credit["provider_id"])):
                if identifier in seen and seen[identifier] != slug:
                    raise ValueError(
                        f"{slug} and {seen[identifier]} share visual stock {identifier}"
                    )
                seen[identifier] = slug
        movie = metrics["flagship"]
        slots = " / ".join(
            str(metrics["slots"].get(kind, 0)) for kind in ("video", "image", "text")
        )
        statuses = [step["status"] for step in receipt["requests"]]
        films.append(
            {
                "slug": slug,
                "stock_sources": [r["provider_id"] for r in photos],
                "redacted_text": texts,
                "plate_labels": labels,
                "slot_count": len(blueprint["slots"]),
                "http_statuses": statuses,
                "slots_by_kind": metrics["slots"],
                "video_sha256": movie["sha256"],
                "template_sha256": metrics["template_demo"]["sha256"],
            }
        )
        cards.append(f"""<article id="{slug}"><h2>{escape(FLAGSHIP_ROWS[slug][3])}</h2>
          <p>{escape(slug)} · {movie["width"]} × {movie["height"]} · {movie["fps"]} fps ·
          {movie["duration"]:.2f} s · {movie["integrated_lufs"]} LUFS ·
          {movie["true_peak_dbtp"]} dBTP</p>
          <div class="pair"><figure><figcaption>旗舰成片</figcaption><video controls playsinline
          preload="none" poster="{slug}/poster.webp" src="{slug}/flagship.mp4"></video>
          <a href="{slug}/flagship-contact.jpg">
          <img loading="lazy" alt="八帧原片接触表"
          src="{slug}/flagship-contact.jpg"></a></figure>
          <figure><figcaption>脱敏模板</figcaption><video controls playsinline preload="none"
          src="{slug}/template-bundle/demo.mp4"></video><a href="{slug}/template-contact.jpg">
          <img loading="lazy" alt="六帧模板接触表" src="{slug}/template-contact.jpg">
          </a></figure></div>
          <p>视频 / 图片 / 文案槽位　{slots} · 回填 HTTP　{" → ".join(map(str, statuses))}</p>
          <nav><a href="{slug}/attributions.json">版权清单</a>
          <a href="{slug}/use-template.json">回填日志</a>
          <a href="{slug}/specifications.json">规格与逐帧检查</a>
          <a href="{slug}/template-bundle/blueprint.json">模板蓝图</a></nav></article>""")
    _json_file(out / "visual-verification.json", {"films": films, "shared_visual_sources": []})
    html = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>首页旗舰片审片</title>
    <style>*{box-sizing:border-box}
    body{margin:0 auto;padding:28px;max-width:1440px;
    font:16px/1.55 system-ui,sans-serif;background:#15191a;color:#edeae1}
    article{border-top:1px solid #62635d;padding:20px 0 36px}h1,h2{line-height:1.2}p{color:#d6d4c6}
    .pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}
    figure{min-width:0;margin:0}figcaption{margin:8px 0}
    video{width:100%;height:clamp(170px,30vw,380px);background:#0d1010}
    img{width:100%;height:auto;display:block;margin-top:8px}
    nav{display:flex;flex-wrap:wrap;gap:16px}a{color:#aee1dd}
    @media(max-width:680px){body{padding:16px}.pair{grid-template-columns:1fr}}</style>
    <h1>首页旗舰片审片</h1><nav><a href="visual-verification.json">素材与模板核验</a>
    <a href="publish-rehearsal.json">本地发布演练</a>
    <a href="home-catalog.json">首页回读</a></nav>"""
    (out / "review.html").write_text(html + "\n".join(cards) + "</html>\n", encoding="utf-8")


async def build_all(out):
    from urllib.parse import urlsplit

    import httpx

    from app.catalog.showcase import ensure_showcase_demos
    from app.config import settings
    from app.main import app
    from app.models.database import AsyncSessionLocal, engine
    from app.models.tables import Conversation, Project, User
    from app.platform.auth import create_access_token
    from app.providers import storage

    sandbox = Path(os.environ["PHASE4D_BUILD_ROOT"]).resolve()
    if (
        not sandbox.is_relative_to(out)
        or not storage.is_local_storage()
        or storage.local_storage_root() != sandbox / "objects"
        or urlsplit(settings.database_url).hostname != "127.0.0.1"
        or urlsplit(settings.database_url).path != "/phase4d"
    ):
        raise RuntimeError("Build environment does not belong to this isolated invocation")
    try:
        async with AsyncSessionLocal() as db:
            await seed_sound_library(db)
            await ensure_showcase_demos(db)
            owner = User(name="Phase 4D Studio", email=f"studio-{uuid4().hex}@example.test")
            curator = User(
                name="Local showcase curator", email=f"curator-{uuid4().hex}@example.test"
            )
            viewer = User(name="Template viewer", email=f"viewer-{uuid4().hex}@example.test")
            db.add_all([owner, curator, viewer])
            await db.flush()
            project = Project(user_id=owner.id, title="Phase 4D stock and sound library")
            db.add(project)
            await db.flush()
            conversation = Conversation(user_id=owner.id, project_id=project.id)
            db.add(conversation)
            await db.commit()
            stock = await register_flagship_media(db, project, conversation, out)
            sounds = await load_sound_facts(db, project)
            for slug in SLUGS:
                await build_one_film(db, project, stock, sounds, slug, out)
            await db.commit()
            dry = await publish_flagships(out, curator.email, dry_run=True)
            first = await publish_flagships(out, curator.email)
            replay = await publish_flagships(out, curator.email)
            if replay["objects_uploaded"] or any(
                not item["reused"]
                or any(
                    item[key] != first["films"][slug][key]
                    for key in ("showcase_id", "skill_version_id")
                )
                for slug, item in replay["films"].items()
            ):
                raise ValueError(
                    "Replaying the release changed its immutable versions or showcase rows"
                )
            _json_file(
                out / "publish-rehearsal.json", {"dry_run": dry, "first": first, "replay": replay}
            )
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                trust_env=False,
                base_url="http://phase4d.test",
                headers={"Authorization": "Bearer " + create_access_token(viewer.id)},
            ) as client:
                response = await client.get("/api/v1/catalog/showcase-demos")
                response.raise_for_status()
                items = {row["slug"]: row for row in response.json()["items"]}
                for slug, entry in first["films"].items():
                    row = items[slug]
                    if (
                        row["template_reference"]
                        != {"kind": "external", "skill_version_id": entry["skill_version_id"]}
                        or row["featured"] is not False
                        or row["section"] != FLAGSHIP_ROWS[slug][0]
                        or row["id"] != entry["showcase_id"]
                    ):
                        raise ValueError(
                            f"{slug}: homepage catalog differs from the rehearsed release"
                        )
                _json_file(
                    out / "home-catalog.json",
                    {
                        "status": response.status_code,
                        "count": len(items),
                        "flagships": [items[slug] for slug in SLUGS],
                    },
                )
                for slug, entry in first["films"].items():
                    directory = out / slug
                    await verify_flagship_fill(
                        client,
                        slug=slug,
                        skill_version_id=entry["skill_version_id"],
                        output_dir=directory,
                        media_for_slot=_fill_media(directory, stock, slug),
                    )
            write_review_page(out)
    finally:
        await engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument(
        "--build",
        action="store_true",
        help="Produce and verify all five films in isolation (default).",
    )
    modes.add_argument(
        "--publish",
        action="store_true",
        help="Publish the verified local bundles to the configured target.",
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="Plan a release from local files only."
    )
    parser.add_argument("--out-dir", type=Path, default=ROOT / "scratch/phase-4d")
    parser.add_argument("--bundle-dir", type=Path)
    parser.add_argument("--curator-email")
    args = parser.parse_args()
    if args.publish:
        if not args.curator_email or args.bundle_dir is None:
            parser.error("--publish requires --bundle-dir and --curator-email")
        if args.dry_run:
            # Validation imports the application's models. Supply inert offline
            # settings when inspecting a bundle on a workstation without .env.
            for key, value in {
                "S3_ENDPOINT_URL": "local:///unused",
                "S3_PUBLIC_URL": "http://127.0.0.1:9",
                "S3_BUCKET_NAME": "unused",
                "S3_ACCESS_KEY_ID": "unused",
                "S3_SECRET_ACCESS_KEY": "unused",
            }.items():
                os.environ.setdefault(key, value)
        print(
            json.dumps(
                asyncio.run(
                    publish_flagships(
                        args.bundle_dir.resolve(), args.curator_email, dry_run=args.dry_run
                    )
                ),
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    if args.dry_run or args.bundle_dir or args.curator_email:
        parser.error("--dry-run, --bundle-dir and --curator-email apply to --publish")
    out = args.out_dir.resolve()
    if not out.is_relative_to(ROOT / "scratch/phase-4d"):
        parser.error("Build outputs must stay inside this worktree's scratch/phase-4d")
    out.mkdir(parents=True, exist_ok=True)
    import fcntl

    with (out / ".build.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with build_environment(out) as env:
            # A new interpreter binds every app settings/engine singleton exclusively to this run.
            subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "from pathlib import Path; "
                    "from produce_flagship_showcase import asyncio, build_all; "
                    "import sys; asyncio.run(build_all(Path(sys.argv[1])))",
                    str(out),
                ],
                env=env,
                cwd=API / "scripts",
                check=True,
            )


if __name__ == "__main__":
    main()
