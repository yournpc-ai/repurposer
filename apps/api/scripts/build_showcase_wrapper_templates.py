#!/usr/bin/env python3
"""Build, audit, persist, and visually verify the 7 standalone S1–S7 showcase wrapper CompositionTemplates.

Design standard (zero AI slop — crisp #F4F4F6 / #FFFFFF gallery canvas, real media only, zero progress bars):
- S1 (tpl-s1-studio-split, 9:16, public): Left rough + right hero final + single clean CTA line + 3D-tilted real bottom workspace recording slot (safe-zone cleared).
- S2 (tpl-s2-clean-dual-compare, 9:16, private): Symmetrical A/B dual compare + clean editorial prompt card (no dock, no progress bar).
- S3 (tpl-s3-landscape-dual-frame, 16:9, public): Pure white landscape dual-frame Rough vs Final showcase (no dock, no progress bar).
- S4 (tpl-s4-media-prompt-reveal, 9:16, public): Pure white 4 raw assets fan + clean input box -> pure white hero film reveal with top mini thumbs.
- S5 (tpl-s5-prompt-film-reveal, 9:16, private): Pure white clean prompt/URL input box + floating 16:9 hero film + subtle caption (zero waveform/progress).
- S6 (tpl-s6-split-input-cta, 9:16, public): Left rough + right hero final + signature white rounded Input Box with circular ↑ button + subtitle.
- S7 (tpl-s7-vertical-prompt-reveal, 9:16, public): Centered elevated 9:16 vertical hero film + signature rounded Prompt Input Box below (ideal for prompt-only explainers & zodiac/MBTI shorts).

Usage:
    cd apps/api
    .venv/bin/python scripts/build_showcase_wrapper_templates.py --persist --render-dir /path/to/out
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import http.server
import json
import mimetypes
import subprocess
import sys
import threading
from copy import deepcopy
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid5

import av
import httpx
from sqlalchemy import select

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app.config import settings
from app.editing.scenes import derive_scenes
from app.editing.schemas import Clip, CompositionContent, ProgramObject, TimeRange, Track
from app.editing.sources import register_snapshot
from app.editing.timing import DEFAULT_TIMEBASE
from app.editing.video_spec import compile_video_spec
from app.models.database import AsyncSessionLocal
from app.models.schemas import ProjectStatus
from app.models.tables import Composition, CompositionTemplate, CompositionVersion, Conversation, Project, User
from app.providers import storage
from app.skills.templatize import (
    COMPOSITION_TEMPLATE_CAPABILITY,
    apply_template_slot_bindings,
    audit_template,
    build_template,
    build_template_composition,
    edit_timing,
    resolve_duration_sync_slot_id,
    resolve_slot_bindings,
    sync_template_duration,
)
from app.templates.service import (
    _aspect_label,
    _enrich_slot_semantics_and_pages,
    _template_content_hash,
    instantiate_template_record,
)

SECOND = DEFAULT_TIMEBASE  # 90_000 ticks/s
NAMESPACE = UUID("3b9f7e12-5a4c-4d8e-9f21-6c8b4e2a1d09")


def _sha_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha_text(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _probe_video(path: Path) -> dict[str, Any]:
    with av.open(str(path)) as container:
        v = container.streams.video[0]
        dur_s = float(container.duration) / 1_000_000.0 if container.duration else 4.0
        return {
            "width": int(v.width),
            "height": int(v.height),
            "duration_s": dur_s,
            "duration_ticks": max(1, int(round(dur_s * SECOND))),
            "has_audio": len(container.streams.audio) > 0,
        }


def _probe_image(path: Path) -> dict[str, Any]:
    from PIL import Image

    with Image.open(path) as img:
        return {"width": int(img.width), "height": int(img.height)}


def _audit_program_live(render_base: str, source: str, template_vars: dict[str, str] | None = None) -> str:
    body: dict[str, Any] = {"source": source}
    if template_vars:
        body["template_vars"] = template_vars
    with httpx.Client(timeout=30, trust_env=False) as client:
        resp = client.post(f"{render_base}/audit-program", json=body)
        if resp.status_code != 200:
            raise RuntimeError(f"/audit-program failed ({resp.status_code}): {resp.text}")
        data = resp.json()
        expected = _sha_text(source)
        if data.get("sha256") != expected:
            raise RuntimeError(f"Audit sha256 mismatch: {data.get('sha256')} != {expected}")
        return expected


def _zod_validate(spec: dict[str, Any]) -> None:
    script = (
        "import {readFileSync} from 'node:fs';"
        "import {videoSpecSchema} from './packages/video-spec/src/schema.ts';"
        "videoSpecSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
    )
    res = subprocess.run(
        [str(REPO_ROOT / "packages/video-spec/node_modules/.bin/tsx"), "-e", script],
        cwd=REPO_ROOT,
        input=json.dumps(spec),
        text=True,
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Zod VideoSpec validation failed:\n{res.stderr}")


# ============================================================================
# Pure White, Real-Media-Only ProgramObject Sources for S1–S6
# (Zero dark-tech glow, zero fake progress bars, zero fake timelines/waveforms)
# ============================================================================

S1_SHELL_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const leftBadge = esc(ctx.vars.left_badge || "Before");
  const rightBadge = esc(ctx.vars.right_badge || "Rookie");
  const ctaLine = esc(ctx.vars.cta_line || "");

  const enterL = ctx.spring(0.0, { stiffness: 260, damping: 28 });
  const enterR = ctx.spring(0.05, { stiffness: 250, damping: 27 });
  const enterW = ctx.spring(0.10, { stiffness: 230, damping: 26 });

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#F4F4F6;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Left compact dark pill badge above rough_video (x=32, y=224, w=430, h=764) -->
      ${leftBadge ? `
      <div style="position:absolute;left:32px;top:164px;display:inline-flex;align-items:center;gap:8px;padding:8px 18px;border-radius:12px;background:#1C1C1E;color:#FFFFFF;font-size:21px;font-weight:600;letter-spacing:-0.01em;transform:translateY(${((1 - enterL) * 10).toFixed(1)}px);opacity:${enterL.toFixed(3)};">
        <span style="width:8px;height:8px;border-radius:999px;background:#A1A1AA;display:inline-block;"></span>
        <span>${leftBadge}</span>
      </div>` : ""}

      <!-- Natural soft shadow bed for left rough card -->
      <div style="position:absolute;left:32px;top:224px;width:430px;height:764px;border-radius:26px;background:#E8E8EC;box-shadow:0 18px 46px rgba(0,0,0,0.12);"></div>

      <!-- Right compact pill badge above elevated final_video (x=492, y=132, w=556, h=988) -->
      ${rightBadge ? `
      <div style="position:absolute;left:492px;top:72px;display:inline-flex;align-items:center;gap:8px;padding:8px 20px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:22px;font-weight:600;letter-spacing:-0.01em;transform:translateY(${((1 - enterR) * 10).toFixed(1)}px);opacity:${enterR.toFixed(3)};">
        <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
        <span>${rightBadge}</span>
      </div>` : ""}

      <!-- Natural soft elevated shadow bed for right hero card -->
      <div style="position:absolute;left:492px;top:132px;width:556px;height:988px;border-radius:28px;background:#E8E8EC;box-shadow:0 28px 68px rgba(0,0,0,0.18), 0 6px 18px rgba(0,0,0,0.08);"></div>

      <!-- Single clean editorial CTA / credit line (zero clutter) -->
      ${ctaLine ? `
      <div style="position:absolute;left:48px;right:48px;top:1148px;text-align:center;font-size:28px;font-weight:500;color:#27272A;letter-spacing:-0.015em;line-height:1.25;opacity:${enterW.toFixed(3)};">${ctaLine}</div>` : ""}

      <!-- Grounded ambient floor shadow beneath 3D-tilted workspace deck (y=1200..1670, clears bottom 250px HUD safe zone) -->
      <div style="position:absolute;left:110px;top:1624px;width:860px;height:44px;border-radius:999px;background:radial-gradient(ellipse at center, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.08) 52%, rgba(0,0,0,0) 78%);opacity:${enterW.toFixed(3)};"></div>
    </div>
  `;
}
""".strip()


S2_BG_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const headline = esc(ctx.vars.headline || "AI vs Human Editing");
  const noteTag = esc(ctx.vars.note_tag || "Prompt");
  const promptText = esc(ctx.vars.prompt || "");
  const enterHead = ctx.spring(0.0, { stiffness: 250, damping: 26 });

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#FFFFFF;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Clean editorial headline -->
      ${headline ? `
      <div style="position:absolute;left:48px;right:48px;top:150px;text-align:center;transform:translateY(${((1 - enterHead) * 10).toFixed(1)}px);opacity:${enterHead.toFixed(3)};">
        <div style="font-size:52px;font-weight:700;letter-spacing:-0.025em;color:#111111;line-height:1.15;">${headline}</div>
      </div>` : ""}

      <!-- Natural shadows for symmetrical dual vertical cards (y=256, w=486, h=864) -->
      <div style="position:absolute;left:40px;top:256px;width:486px;height:864px;border-radius:26px;background:#F4F4F5;box-shadow:0 18px 44px rgba(0,0,0,0.11);"></div>
      <div style="position:absolute;left:554px;top:256px;width:486px;height:864px;border-radius:26px;background:#F4F4F5;box-shadow:0 22px 54px rgba(0,0,0,0.15);"></div>

      <!-- Pure clean paper prompt / script card (zero progress bar, zero timecode) -->
      <div style="position:absolute;left:40px;top:1168px;width:1000px;min-height:360px;border-radius:26px;background:#FAFAFA;border:1.5px solid #EAEAEA;box-shadow:0 12px 34px rgba(0,0,0,0.05);padding:36px 40px;">
        ${noteTag ? `
        <div style="display:inline-flex;align-items:center;padding:7px 16px;border-radius:10px;background:#E07A5F;color:#FFFFFF;font-size:20px;font-weight:700;margin-bottom:20px;">${noteTag}</div>` : ""}
        <div style="font-size:32px;font-weight:500;line-height:1.56;color:#1C1C1E;letter-spacing:-0.01em;word-break:break-word;">${promptText}</div>
      </div>
    </div>
  `;
}
""".strip()


S2_FG_BADGES_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const labelA = esc(ctx.vars.label_a || "A");
  const labelB = esc(ctx.vars.label_b || "B");
  const pop = ctx.spring(0.04, { stiffness: 280, damping: 26 });

  return `
    <div style="position:relative;width:1080px;height:1920px;pointer-events:none;font-family:'Inter','Noto Sans SC',sans-serif;">
      ${labelA ? `
      <div style="position:absolute;left:30px;top:230px;min-width:52px;height:52px;padding:0 18px;border-radius:14px;background:#E07A5F;color:#FFFFFF;border:2.5px solid #FFFFFF;display:inline-flex;align-items:center;justify-content:center;font-size:25px;font-weight:800;box-shadow:0 8px 20px rgba(0,0,0,0.16);transform:scale(${(0.88 + 0.12 * pop).toFixed(3)});opacity:${pop.toFixed(3)};">${labelA}</div>` : ""}
      ${labelB ? `
      <div style="position:absolute;left:544px;top:230px;min-width:52px;height:52px;padding:0 18px;border-radius:14px;background:#18181B;color:#FFFFFF;border:2.5px solid #FFFFFF;display:inline-flex;align-items:center;justify-content:center;font-size:25px;font-weight:800;box-shadow:0 8px 20px rgba(0,0,0,0.22);transform:scale(${(0.88 + 0.12 * pop).toFixed(3)});opacity:${pop.toFixed(3)};">${labelB}</div>` : ""}
    </div>
  `;
}
""".strip()


S3_LANDSCAPE_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const leftBadge = esc(ctx.vars.left_badge || "Before");
  const rightBadge = esc(ctx.vars.right_badge || "Rookie");
  const caption = esc(ctx.vars.caption || "");

  const enterL = ctx.spring(0.0, { stiffness: 260, damping: 28 });
  const enterR = ctx.spring(0.05, { stiffness: 250, damping: 27 });

  return `
    <div style="position:relative;width:1920px;height:1080px;overflow:hidden;background:#FFFFFF;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Left compact badge above rough_video (x=56, y=282, w=720, h=405) -->
      ${leftBadge ? `
      <div style="position:absolute;left:56px;top:224px;display:inline-flex;align-items:center;gap:8px;padding:8px 18px;border-radius:12px;background:#1C1C1E;color:#FFFFFF;font-size:20px;font-weight:600;transform:translateY(${((1 - enterL) * 8).toFixed(1)}px);opacity:${enterL.toFixed(3)};">
        <span style="width:8px;height:8px;border-radius:999px;background:#A1A1AA;display:inline-block;"></span>
        <span>${leftBadge}</span>
      </div>` : ""}

      <!-- Natural soft shadow bed for left rough video -->
      <div style="position:absolute;left:56px;top:282px;width:720px;height:405px;border-radius:22px;background:#F4F4F5;box-shadow:0 20px 50px rgba(0,0,0,0.12);"></div>

      <!-- Right compact badge above elevated final_video (x=816, y=184, w=1048, h=590) -->
      ${rightBadge ? `
      <div style="position:absolute;left:816px;top:124px;display:inline-flex;align-items:center;gap:8px;padding:8px 20px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:21px;font-weight:600;transform:translateY(${((1 - enterR) * 8).toFixed(1)}px);opacity:${enterR.toFixed(3)};">
        <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
        <span>${rightBadge}</span>
      </div>` : ""}

      <!-- Natural elevated shadow bed for right hero video -->
      <div style="position:absolute;left:816px;top:184px;width:1048px;height:590px;border-radius:24px;background:#F4F4F5;box-shadow:0 30px 76px rgba(0,0,0,0.18), 0 8px 22px rgba(0,0,0,0.08);"></div>

      <!-- Clean minimal caption line below (zero progress bar, zero waveform, zero box) -->
      ${caption ? `
      <div style="position:absolute;left:80px;right:80px;top:874px;text-align:center;font-size:30px;font-weight:500;color:#27272A;letter-spacing:-0.015em;">${caption}</div>` : ""}
    </div>
  `;
}
""".strip()


def _build_s4_photo_split_source(raw_sids: list[str]) -> str:
    sid_literals = ", ".join(f'"{sid}"' for sid in raw_sids)
    return f"""
export function render(ctx) {{
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const leftBadge = esc(ctx.vars.left_badge || "Before");
  const rightBadge = esc(ctx.vars.right_badge || "After");
  const inputText = esc(ctx.vars.input_text || "Turn these 4 photos into a cinema film");
  const subCaption = esc(ctx.vars.sub_caption || "4 raw photos + 1 prompt");

  const enterL = ctx.spring(0.0, {{ stiffness: 260, damping: 28 }});
  const enterR = ctx.spring(0.05, {{ stiffness: 250, damping: 27 }});
  const enterBox = ctx.spring(0.10, {{ stiffness: 230, damping: 26 }});

  const explicitIds = [{sid_literals}];
  const urls = explicitIds.map((id) => ctx.assets && ctx.assets[id]).filter(Boolean);
  const fallback = Object.values(ctx.assets || {{}});
  const imgs = urls.length ? urls : fallback;

  // 4 raw photos cascading cleanly inside the exact left column (x=36..446, y=428..1156)
  const cards = [
    {{ x: 38,  y: 438, w: 228, h: 294, rot: -6.5, delay: 0.00 }},
    {{ x: 204, y: 534, w: 228, h: 294, rot:  5.5, delay: 0.05 }},
    {{ x: 42,  y: 726, w: 228, h: 294, rot:  4.2, delay: 0.10 }},
    {{ x: 200, y: 834, w: 232, h: 298, rot: -5.2, delay: 0.15 }},
  ];
  let pileHtml = "";
  for (let i = 0; i < 4; i++) {{
    const c = cards[i];
    const sp = ctx.spring(c.delay, {{ stiffness: 240, damping: 25 }});
    const yOff = (1 - sp) * 32;
    const src = imgs[i % Math.max(1, imgs.length)] || "";
    pileHtml += `
      <div style="position:absolute;left:${{c.x}}px;top:${{(c.y + yOff).toFixed(1)}}px;width:${{c.w}}px;height:${{c.h}}px;padding:8px;border-radius:20px;background:#FFFFFF;border:1px solid rgba(0,0,0,0.06);box-shadow:0 18px 42px rgba(0,0,0,0.14);transform:rotate(${{c.rot}}deg) scale(${{(0.92 + 0.08 * sp).toFixed(3)}});opacity:${{sp.toFixed(3)}};">
        <div style="width:100%;height:100%;border-radius:13px;overflow:hidden;background:#F4F4F5;">
          ${{src ? `<img src="${{src}}" style="width:100%;height:100%;object-fit:cover;display:block;" />` : ""}}
        </div>
      </div>`;
  }}

  const isShort = inputText.length <= 16;

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#FFFFFF;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Left badge centered cleanly over the 4-photo column (x=36..446) -->
      ${{leftBadge ? `
      <div style="position:absolute;left:36px;top:366px;width:410px;display:flex;justify-content:center;transform:translateY(${{((1 - enterL) * 10).toFixed(1)}}px);opacity:${{enterL.toFixed(3)}};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 20px;border-radius:12px;background:#1C1C1E;color:#FFFFFF;font-size:22px;font-weight:600;">
          <span style="width:8px;height:8px;border-radius:999px;background:#A1A1AA;display:inline-block;"></span>
          <span>${{leftBadge}}</span>
        </div>
      </div>` : ""}}

      <!-- Left pile of 4 real raw photos / PDF pages -->
      ${{pileHtml}}

      <!-- Right badge centered cleanly over hero video (x=474..1044) -->
      ${{rightBadge ? `
      <div style="position:absolute;left:474px;top:174px;width:570px;display:flex;justify-content:center;transform:translateY(${{((1 - enterR) * 10).toFixed(1)}}px);opacity:${{enterR.toFixed(3)}};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 22px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:23px;font-weight:600;">
          <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
          <span>${{rightBadge}}</span>
        </div>
      </div>` : ""}}

      <!-- Right hero video natural elevated shadow bed (matches final_video at x=474, y=238, w=570, h=1014) -->
      <div style="position:absolute;left:474px;top:238px;width:570px;height:1014px;border-radius:30px;background:#F4F4F5;box-shadow:0 32px 74px rgba(0,0,0,0.19), 0 8px 20px rgba(0,0,0,0.08);"></div>

      <!-- Identical Bottom Rounded Input Box (supports both short CTA & full prompt cleanly) -->
      <div style="position:absolute;left:84px;top:1326px;width:912px;min-height:104px;border-radius:52px;background:#FFFFFF;border:1.5px solid #E4E4E7;box-shadow:0 14px 36px rgba(0,0,0,0.08);padding:15px 16px 15px 38px;display:flex;align-items:center;justify-content:space-between;gap:20px;transform:translateY(${{((1 - enterBox) * 18).toFixed(1)}}px);opacity:${{enterBox.toFixed(3)}};">
        <div style="flex:1;text-align:${{isShort ? "center" : "left"}};font-size:${{isShort ? 38 : 30}}px;font-weight:500;line-height:1.35;color:#1C1C1E;letter-spacing:-0.015em;${{isShort ? "padding-left:48px;" : ""}}">${{inputText}}</div>
        <div style="width:74px;height:74px;flex-shrink:0;border-radius:999px;background:#0A84FF;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-size:36px;font-weight:700;box-shadow:0 6px 18px rgba(10,132,255,0.30);">↑</div>
      </div>

      <!-- Subtle grey caption underneath -->
      ${{subCaption ? `
      <div style="position:absolute;left:80px;right:80px;top:1468px;text-align:center;font-size:27px;font-weight:400;color:#71717A;letter-spacing:-0.01em;opacity:${{enterBox.toFixed(3)}};">${{subCaption}}</div>` : ""}}
    </div>
  `;
}}
""".strip()


S5_PROMPT_REVEAL_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const badge = esc(ctx.vars.badge || "Rookie");
  const promptRaw = String(ctx.vars.prompt || "granola.ai — Turn this website into a launch film.");
  const subNote = esc(ctx.vars.sub_note || "");

  const t = ctx.localTime;
  const enterTop = ctx.spring(0.0, { stiffness: 250, damping: 27 });
  const enterBox = ctx.spring(0.08, { stiffness: 230, damping: 26 });
  const typeFrac = Math.max(0, Math.min(1, t / 1.4));
  const shown = esc(promptRaw.slice(0, Math.max(1, Math.round(promptRaw.length * typeFrac))));
  const caret = typeFrac < 0.99 || Math.floor(t * 4) % 2 === 0;

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#FFFFFF;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Centered compact badge above 16:9 hero video (x=48, y=460, w=984, h=554) -->
      ${badge ? `
      <div style="position:absolute;left:48px;top:396px;width:984px;display:flex;justify-content:center;transform:translateY(${((1 - enterTop) * 10).toFixed(1)}px);opacity:${enterTop.toFixed(3)};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 22px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:23px;font-weight:600;">
          <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
          <span>${badge}</span>
        </div>
      </div>` : ""}

      <!-- Natural elevated shadow bed for centered floating 16:9 hero film (x=48, y=460, w=984, h=554) -->
      <div style="position:absolute;left:48px;top:460px;width:984px;height:554px;border-radius:26px;background:#F4F4F5;box-shadow:0 32px 76px rgba(0,0,0,0.18), 0 8px 22px rgba(0,0,0,0.08);"></div>

      <!-- Signature white rounded Input Box placed consistently BELOW the video -->
      <div style="position:absolute;left:64px;top:1106px;width:952px;min-height:108px;border-radius:54px;background:#FFFFFF;border:1.5px solid #E4E4E7;box-shadow:0 16px 44px rgba(0,0,0,0.08);padding:18px 18px 18px 36px;display:flex;align-items:center;justify-content:space-between;gap:22px;transform:translateY(${((1 - enterBox) * 16).toFixed(1)}px);opacity:${enterBox.toFixed(3)};">
        <div style="flex:1;font-size:31px;font-weight:500;line-height:1.40;color:#111111;letter-spacing:-0.015em;">
          ${shown}${caret ? `<span style="display:inline-block;width:3px;height:31px;background:#111111;margin-left:4px;vertical-align:-4px;border-radius:2px;"></span>` : ""}
        </div>
        <div style="width:74px;height:74px;flex-shrink:0;border-radius:999px;background:#0A84FF;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-size:36px;font-weight:700;box-shadow:0 6px 18px rgba(10,132,255,0.30);">↑</div>
      </div>

      <!-- Optional subtle clean grey caption underneath -->
      ${subNote ? `
      <div style="position:absolute;left:72px;right:72px;top:1272px;text-align:center;font-size:27px;font-weight:400;color:#71717A;letter-spacing:-0.01em;opacity:${enterBox.toFixed(3)};">${subNote}</div>` : ""}
    </div>
  `;
}
""".strip()


S6_SPLIT_INPUT_CTA_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const leftBadge = esc(ctx.vars.left_badge || "Before");
  const rightBadge = esc(ctx.vars.right_badge || "After");
  const inputText = esc(ctx.vars.input_text || '"Raw"');
  const subCaption = esc(ctx.vars.sub_caption || "And I'll send you the raw video");

  const enterL = ctx.spring(0.0, { stiffness: 260, damping: 28 });
  const enterR = ctx.spring(0.05, { stiffness: 250, damping: 27 });
  const enterBox = ctx.spring(0.10, { stiffness: 230, damping: 26 });

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#FFFFFF;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Left compact badge centered above small rough card (x=36..446) -->
      ${leftBadge ? `
      <div style="position:absolute;left:36px;top:366px;width:410px;display:flex;justify-content:center;transform:translateY(${((1 - enterL) * 10).toFixed(1)}px);opacity:${enterL.toFixed(3)};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 20px;border-radius:12px;background:#1C1C1E;color:#FFFFFF;font-size:22px;font-weight:600;">
          <span style="width:8px;height:8px;border-radius:999px;background:#A1A1AA;display:inline-block;"></span>
          <span>${leftBadge}</span>
        </div>
      </div>` : ""}

      <!-- Left rough video natural shadow bed -->
      <div style="position:absolute;left:36px;top:428px;width:410px;height:728px;border-radius:26px;background:#F4F4F5;box-shadow:0 20px 48px rgba(0,0,0,0.12);"></div>

      <!-- Right compact badge centered above large hero card (x=474..1044) -->
      ${rightBadge ? `
      <div style="position:absolute;left:474px;top:174px;width:570px;display:flex;justify-content:center;transform:translateY(${((1 - enterR) * 10).toFixed(1)}px);opacity:${enterR.toFixed(3)};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 22px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:23px;font-weight:600;">
          <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
          <span>${rightBadge}</span>
        </div>
      </div>` : ""}

      <!-- Right hero video natural elevated shadow bed -->
      <div style="position:absolute;left:474px;top:238px;width:570px;height:1014px;border-radius:30px;background:#F4F4F5;box-shadow:0 32px 74px rgba(0,0,0,0.19), 0 8px 20px rgba(0,0,0,0.08);"></div>

      <!-- Signature Clean Rounded Input Pill Box (centered below cards at y=1326) -->
      <div style="position:absolute;left:184px;top:1326px;width:712px;height:104px;border-radius:999px;background:#FFFFFF;border:1.5px solid #E4E4E7;box-shadow:0 14px 36px rgba(0,0,0,0.08);padding:0 16px 0 36px;display:flex;align-items:center;justify-content:space-between;transform:translateY(${((1 - enterBox) * 18).toFixed(1)}px);opacity:${enterBox.toFixed(3)};">
        <div style="flex:1;text-align:center;font-size:40px;font-weight:500;color:#27272A;letter-spacing:-0.015em;padding-left:48px;">${inputText}</div>
        <div style="width:74px;height:74px;flex-shrink:0;border-radius:999px;background:#0A84FF;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-size:36px;font-weight:700;box-shadow:0 6px 18px rgba(10,132,255,0.30);">↑</div>
      </div>

      <!-- Crisp subtle grey subtitle underneath -->
      ${subCaption ? `
      <div style="position:absolute;left:80px;right:80px;top:1462px;text-align:center;font-size:28px;font-weight:400;color:#71717A;letter-spacing:-0.01em;opacity:${enterBox.toFixed(3)};">${subCaption}</div>` : ""}
    </div>
  `;
}
""".strip()


S7_VERTICAL_PROMPT_REVEAL_SOURCE = r"""
export function render(ctx) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const badge = esc(ctx.vars.badge || "Rookie");
  const promptRaw = String(ctx.vars.prompt || "做一支关于天蝎座男生会容易共情吗的 60 秒心理科普短视频");
  const subNote = esc(ctx.vars.sub_note || "");

  const t = ctx.localTime;
  const enterTop = ctx.spring(0.0, { stiffness: 250, damping: 27 });
  const enterBox = ctx.spring(0.08, { stiffness: 230, damping: 26 });
  const typeFrac = Math.max(0, Math.min(1, t / 1.4));
  const shown = esc(promptRaw.slice(0, Math.max(1, Math.round(promptRaw.length * typeFrac))));
  const caret = typeFrac < 0.99 || Math.floor(t * 4) % 2 === 0;

  return `
    <div style="position:relative;width:1080px;height:1920px;overflow:hidden;background:#F4F4F6;font-family:'Inter','Noto Sans SC',sans-serif;">
      <!-- Centered compact badge above 9:16 vertical hero film (x=234, y=144, w=612, h=1088) -->
      ${badge ? `
      <div style="position:absolute;left:234px;top:82px;width:612px;display:flex;justify-content:center;transform:translateY(${((1 - enterTop) * 10).toFixed(1)}px);opacity:${enterTop.toFixed(3)};">
        <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 22px;border-radius:12px;background:#18181B;color:#FFFFFF;font-size:22px;font-weight:600;">
          <span style="width:9px;height:9px;border-radius:999px;background:#22C55E;display:inline-block;"></span>
          <span>${badge}</span>
        </div>
      </div>` : ""}

      <!-- Natural elevated shadow bed for centered 9:16 hero film -->
      <div style="position:absolute;left:234px;top:144px;width:612px;height:1088px;border-radius:30px;background:#E8E8EC;box-shadow:0 32px 76px rgba(0,0,0,0.18), 0 8px 22px rgba(0,0,0,0.08);"></div>

      <!-- Signature white rounded Prompt Input Box cleanly placed below (clears bottom 350px HUD safe zone) -->
      <div style="position:absolute;left:64px;top:1286px;width:952px;min-height:104px;border-radius:52px;background:#FFFFFF;border:1.5px solid #E4E4E7;box-shadow:0 16px 44px rgba(0,0,0,0.08);padding:16px 18px 16px 36px;display:flex;align-items:center;justify-content:space-between;gap:22px;transform:translateY(${((1 - enterBox) * 16).toFixed(1)}px);opacity:${enterBox.toFixed(3)};">
        <div style="flex:1;font-size:29px;font-weight:500;line-height:1.38;color:#111111;letter-spacing:-0.015em;word-break:break-word;">
          ${shown}${caret ? `<span style="display:inline-block;width:3px;height:29px;background:#111111;margin-left:4px;vertical-align:-4px;border-radius:2px;"></span>` : ""}
        </div>
        <div style="width:72px;height:72px;flex-shrink:0;border-radius:999px;background:#0A84FF;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-size:34px;font-weight:700;box-shadow:0 6px 18px rgba(10,132,255,0.30);">↑</div>
      </div>

      <!-- Optional subtle grey caption underneath -->
      ${subNote ? `
      <div style="position:absolute;left:72px;right:72px;top:1430px;text-align:center;font-size:26px;font-weight:400;color:#71717A;letter-spacing:-0.01em;opacity:${enterBox.toFixed(3)};">${subNote}</div>` : ""}
    </div>
  `;
}
""".strip()


# ============================================================================
# Static file server + media prep
# ============================================================================

class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return


def _start_static_server(directory: Path) -> tuple[http.server.ThreadingHTTPServer, str]:
    handler = partial(_QuietHandler, directory=str(directory))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def _prepare_sample_media(work_dir: Path) -> dict[str, Path]:
    """Prepare crisp local test clips (desaturated rough twins + vibrant final twins + real workspace & photos)."""
    media_dir = work_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = str(REPO_ROOT / "scratch/ffmpeg-static/ffmpeg")
    showcase = REPO_ROOT / "apps/web/public/gallery/showcase"
    photos = REPO_ROOT / "scratch/demo-materials/06-montage-photos"
    workspace_ref = REPO_ROOT / "apps/web/public/gallery/product-demo-agentveil-in-motion-420b7ffe.jpg"

    def _run(cmd: list[str]) -> None:
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"ffmpeg failed: {res.stderr[-600:]}")

    v_final = media_dir / "vert_final.mp4"
    v_rough = media_dir / "vert_rough.mp4"
    _run([
        ffmpeg, "-y", "-i", str(showcase / "talking-head.mp4"),
        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-vf", "scale=540:960:flags=lanczos,eq=contrast=1.10:saturation=1.18:brightness=0.02",
        "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k",
        str(v_final),
    ])
    _run([
        ffmpeg, "-y", "-i", str(showcase / "talking-head.mp4"),
        "-vf", "scale=540:960:flags=lanczos,eq=contrast=0.84:saturation=0.45:brightness=-0.03",
        "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
        str(v_rough),
    ])

    l_final = media_dir / "land_final.mp4"
    l_rough = media_dir / "land_rough.mp4"
    _run([
        ffmpeg, "-y", "-i", str(showcase / "knowledge-explainer.mp4"),
        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-vf", "scale=960:540:flags=lanczos,eq=contrast=1.08:saturation=1.15",
        "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k",
        str(l_final),
    ])
    _run([
        ffmpeg, "-y", "-i", str(showcase / "knowledge-explainer.mp4"),
        "-vf", "scale=960:540:flags=lanczos,eq=contrast=0.82:saturation=0.35:brightness=-0.04",
        "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
        str(l_rough),
    ])

    # Real workspace recording clip for S1 bottom real-media slot (zero fake drawn UI!)
    w_clip = media_dir / "workspace_demo.mp4"
    _run([
        ffmpeg, "-y", "-i", str(showcase / "text-animation.mp4"),
        "-vf", "scale=952:490:force_original_aspect_ratio=increase,crop=952:490",
        "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
        str(w_clip),
    ])
    w_img = media_dir / "workspace_screen.jpg"
    if workspace_ref.exists():
        w_img.write_bytes(workspace_ref.read_bytes())

    raw_photos = sorted(photos.glob("*.jpg"))[:4]
    if len(raw_photos) < 4:
        raise RuntimeError(f"Expected >= 4 sample photos in {photos}")
    copied_photos: list[Path] = []
    for idx, src in enumerate(raw_photos, 1):
        dst = media_dir / f"raw_{idx}.jpg"
        dst.write_bytes(src.read_bytes())
        copied_photos.append(dst)

    return {
        "vert_rough": v_rough,
        "vert_final": v_final,
        "land_rough": l_rough,
        "land_final": l_final,
        "workspace_demo": w_clip,
        "workspace_screen": w_img if w_img.exists() else copied_photos[0],
        "raw_1": copied_photos[0],
        "raw_2": copied_photos[1],
        "raw_3": copied_photos[2],
        "raw_4": copied_photos[3],
    }


def _make_fact(sid: UUID, kind: str, path: Path, key: str) -> tuple[UUID, dict[str, Any]]:
    data = path.read_bytes()
    dig = _sha_bytes(data)
    if kind == "video":
        info = _probe_video(path)
        return sid, {
            "kind": "video",
            "storage_key": key,
            "digest": dig,
            "duration_ticks": info["duration_ticks"],
            "meta": {"media": {"width": info["width"], "height": info["height"], "has_audio": info["has_audio"]}},
        }
    info = _probe_image(path)
    return sid, {
        "kind": "image",
        "storage_key": key,
        "digest": dig,
        "duration_ticks": None,
        "meta": {"width": info["width"], "height": info["height"]},
    }


def _build_all_specs(render_base: str, sample_media: dict[str, Path]) -> list[dict[str, Any]]:
    """Construct all 6 pure-white real-media master compositions (S1–S6) and audit live."""
    dur_v = _probe_video(sample_media["vert_final"])["duration_ticks"]
    dur_l = _probe_video(sample_media["land_final"])["duration_ticks"]

    vr_sid, vr_fact = _make_fact(uuid5(NAMESPACE, "vr"), "video", sample_media["vert_rough"], "media/vert_rough.mp4")
    vf_sid, vf_fact = _make_fact(uuid5(NAMESPACE, "vf"), "video", sample_media["vert_final"], "media/vert_final.mp4")
    lr_sid, lr_fact = _make_fact(uuid5(NAMESPACE, "lr"), "video", sample_media["land_rough"], "media/land_rough.mp4")
    lf_sid, lf_fact = _make_fact(uuid5(NAMESPACE, "lf"), "video", sample_media["land_final"], "media/land_final.mp4")
    ws_sid, ws_fact = _make_fact(uuid5(NAMESPACE, "ws"), "video", sample_media["workspace_demo"], "media/workspace_demo.mp4")
    raw_facts = [
        _make_fact(uuid5(NAMESPACE, f"raw_{i}"), "image", sample_media[f"raw_{i}"], f"media/raw_{i}.jpg")
        for i in range(1, 5)
    ]

    # ---------- S1: 9:16 Gallery Studio Split + 3D-Tilted Real Workspace Media Slot ----------
    s1_vars = {
        "left_badge": "Before",
        "right_badge": "Rookie",
        "cta_line": "Edit by Rookie",
    }
    s1_sha = _audit_program_live(render_base, S1_SHELL_SOURCE, s1_vars)
    s1_facts = {vr_sid: vr_fact, vf_sid: vf_fact, ws_sid: ws_fact}
    s1_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s1_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_v}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s1_shell", label="Gallery Studio Split Canvas",
                            source=S1_SHELL_SOURCE, sha256=s1_sha, template_vars=s1_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="rough", kind="visual", role="overlay", order=1,
                    clips=[
                        Clip(
                            clip_id="rough_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vr_sid, "snapshot_digest": vr_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s1_rough", "fit": "cover", "muted": True,
                                "layout": {"x": 32, "y": 224, "width": 430, "height": 764},
                                "frame": {"corner_radius": 26, "shadow": "soft"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="final", kind="visual", role="overlay", order=2,
                    clips=[
                        Clip(
                            clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vf_sid, "snapshot_digest": vf_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s1_final", "fit": "cover", "muted": False,
                                "layout": {"x": 492, "y": 132, "width": 556, "height": 988},
                                "frame": {"corner_radius": 28, "shadow": "elevated"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="workspace", kind="visual", role="overlay", order=3,
                    clips=[
                        Clip(
                            clip_id="workspace_media", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": ws_sid, "snapshot_digest": ws_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s1_ws", "fit": "cover", "muted": True,
                                "layout": {"x": 64, "y": 1200, "width": 952, "height": 456},
                                "transform": {"rotate_x": 11.0, "perspective": 1100.0},
                                "frame": {"corner_radius": 26, "border_width": 10, "border_color": "#141416", "shadow": "elevated"},
                            },
                        ),
                    ],
                ),
            ],
        },
    )

    # ---------- S2: 9:16 Pure White Clean Dual Compare / A vs B ----------
    s2_bg_vars = {
        "headline": "AI vs Human Editing",
        "note_tag": "Prompt",
        "prompt": "Keep the raw pacing, upgrade color, add punch-ins and clean motion props on every beat.",
    }
    s2_fg_vars = {"label_a": "A", "label_b": "B"}
    s2_bg_sha = _audit_program_live(render_base, S2_BG_SOURCE, s2_bg_vars)
    s2_fg_sha = _audit_program_live(render_base, S2_FG_BADGES_SOURCE, s2_fg_vars)
    s2_facts = {vr_sid: vr_fact, vf_sid: vf_fact}
    s2_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s2_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_v}}],
        timeline={
            "tracks": [
                Track(
                    track_id="bg", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s2_bg", label="Clean Dual Compare Canvas",
                            source=S2_BG_SOURCE, sha256=s2_bg_sha, template_vars=s2_bg_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="card_a", kind="visual", role="overlay", order=1,
                    clips=[
                        Clip(
                            clip_id="video_a", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vr_sid, "snapshot_digest": vr_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s2_a", "fit": "cover", "muted": True,
                                "layout": {"x": 40, "y": 256, "width": 486, "height": 864},
                                "frame": {"corner_radius": 26, "shadow": "soft"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="card_b", kind="visual", role="overlay", order=2,
                    clips=[
                        Clip(
                            clip_id="video_b", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vf_sid, "snapshot_digest": vf_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s2_b", "fit": "cover", "muted": False,
                                "layout": {"x": 554, "y": 256, "width": 486, "height": 864},
                                "frame": {"corner_radius": 26, "shadow": "elevated"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="badges", kind="visual", role="overlay", order=3,
                    clips=[Clip(
                        clip_id="badges_fg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s2_fg", label="Corner A/B Badges",
                            source=S2_FG_BADGES_SOURCE, sha256=s2_fg_sha, template_vars=s2_fg_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
            ],
        },
    )

    # ---------- S3: 16:9 Pure White Landscape Dual-Frame Compare ----------
    s3_vars = {
        "left_badge": "Before",
        "right_badge": "Rookie",
        "caption": "Same rough cut timeline, finished in Rookie.",
    }
    s3_sha = _audit_program_live(render_base, S3_LANDSCAPE_SOURCE, s3_vars)
    s3_facts = {lr_sid: lr_fact, lf_sid: lf_fact}
    s3_content = CompositionContent(
        settings={"width": 1920, "height": 1080, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s3_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_l}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_l),
                        object=ProgramObject(
                            kind="program", object_id="obj_s3_shell", label="Pure White Landscape Stage",
                            source=S3_LANDSCAPE_SOURCE, sha256=s3_sha, template_vars=s3_vars,
                            layout={"x": 0, "y": 0, "width": 1920, "height": 1080},
                        ),
                    )],
                ),
                Track(
                    track_id="rough", kind="visual", role="overlay", order=1,
                    clips=[
                        Clip(
                            clip_id="rough_video", scene_id="s1", range=TimeRange(start=0, end=dur_l),
                            source={"snapshot_id": lr_sid, "snapshot_digest": lr_fact["digest"], "source_range": {"start": 0, "end": dur_l}},
                            object={
                                "kind": "video", "object_id": "obj_s3_rough", "fit": "cover", "muted": True,
                                "layout": {"x": 56, "y": 282, "width": 720, "height": 405},
                                "frame": {"corner_radius": 22, "shadow": "soft"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="final", kind="visual", role="overlay", order=2,
                    clips=[
                        Clip(
                            clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_l),
                            source={"snapshot_id": lf_sid, "snapshot_digest": lf_fact["digest"], "source_range": {"start": 0, "end": dur_l}},
                            object={
                                "kind": "video", "object_id": "obj_s3_final", "fit": "cover", "muted": False,
                                "layout": {"x": 816, "y": 184, "width": 1048, "height": 590},
                                "frame": {"corner_radius": 24, "shadow": "elevated"},
                            },
                        ),
                    ],
                ),
            ],
        },
    )

    # ---------- S4: 9:16 Simultaneous Comparison — Left 4 Raw Photos vs Right Hero Video + Bottom Input Box ----------
    raw_sid_strs = [str(sid) for sid, _ in raw_facts]
    s4_src = _build_s4_photo_split_source(raw_sid_strs)
    s4_vars = {
        "left_badge": "4 Raw Photos",
        "right_badge": "Rookie",
        "input_text": "Turn my 4 photos into a cinema film",
        "sub_caption": "4 raw photos + 1 prompt",
    }
    s4_sha = _audit_program_live(render_base, s4_src, s4_vars)
    s4_facts = {vf_sid: vf_fact, **{sid: f for sid, f in raw_facts}}
    s4_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s4_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_v}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s4_shell", label="Raw Photos vs Hero Split Canvas",
                            source=s4_src, sha256=s4_sha,
                            asset_ids=raw_sid_strs, template_vars=s4_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="hero", kind="visual", role="overlay", order=1,
                    clips=[Clip(
                        clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        source={"snapshot_id": vf_sid, "snapshot_digest": vf_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                        object={
                            "kind": "video", "object_id": "obj_s4_final", "fit": "cover", "muted": False,
                            "layout": {"x": 474, "y": 238, "width": 570, "height": 1014},
                            "frame": {"corner_radius": 30, "shadow": "elevated"},
                        },
                    )],
                ),
            ],
        },
    )

    # ---------- S5: 9:16 Pure White Floating 16:9 Film + Bottom Prompt / URL Input Box ----------
    s5_vars = {
        "badge": "Rookie",
        "prompt": "granola.ai — Turn this website into a 45s launch film.",
        "sub_note": "1 link, zero footage.",
    }
    s5_sha = _audit_program_live(render_base, S5_PROMPT_REVEAL_SOURCE, s5_vars)
    s5_facts = {lf_sid: lf_fact}
    s5_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s5_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_l}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_l),
                        object=ProgramObject(
                            kind="program", object_id="obj_s5_shell", label="Pure White Prompt Stage",
                            source=S5_PROMPT_REVEAL_SOURCE, sha256=s5_sha, template_vars=s5_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="hero", kind="visual", role="overlay", order=1,
                    clips=[Clip(
                        clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_l),
                        source={"snapshot_id": lf_sid, "snapshot_digest": lf_fact["digest"], "source_range": {"start": 0, "end": dur_l}},
                        object={
                            "kind": "video", "object_id": "obj_s5_final", "fit": "contain", "muted": False,
                            "layout": {"x": 48, "y": 460, "width": 984, "height": 554},
                            "frame": {"corner_radius": 26, "shadow": "elevated"},
                        },
                    )],
                ),
            ],
        },
    )

    # ---------- S6: 9:16 Pure White Dual Split + Signature Input Pill CTA (ziishan.ox style) ----------
    s6_vars = {
        "left_badge": "Before",
        "right_badge": "After",
        "input_text": '"Raw"',
        "sub_caption": "And I'll send you the raw video",
    }
    s6_sha = _audit_program_live(render_base, S6_SPLIT_INPUT_CTA_SOURCE, s6_vars)
    s6_facts = {vr_sid: vr_fact, vf_sid: vf_fact}
    s6_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s6_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_v}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s6_shell", label="Split Input CTA Canvas",
                            source=S6_SPLIT_INPUT_CTA_SOURCE, sha256=s6_sha, template_vars=s6_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="rough", kind="visual", role="overlay", order=1,
                    clips=[
                        Clip(
                            clip_id="rough_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vr_sid, "snapshot_digest": vr_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s6_rough", "fit": "cover", "muted": True,
                                "layout": {"x": 36, "y": 428, "width": 410, "height": 728},
                                "frame": {"corner_radius": 26, "shadow": "soft"},
                            },
                        ),
                    ],
                ),
                Track(
                    track_id="final", kind="visual", role="overlay", order=2,
                    clips=[
                        Clip(
                            clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                            source={"snapshot_id": vf_sid, "snapshot_digest": vf_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                            object={
                                "kind": "video", "object_id": "obj_s6_final", "fit": "cover", "muted": False,
                                "layout": {"x": 474, "y": 238, "width": 570, "height": 1014},
                                "frame": {"corner_radius": 30, "shadow": "elevated"},
                            },
                        ),
                    ],
                ),
            ],
        },
    )

    # ---------- S7: 9:16 Vertical Pure-Prompt Film Reveal + Signature Bottom Prompt Input Box ----------
    s7_vars = {
        "badge": "Rookie",
        "prompt": "做一支关于天蝎座男生会容易共情吗的 60 秒心理科普短视频",
        "sub_note": "1 句提示词 · 全程 AI 剪辑成片",
    }
    s7_sha = _audit_program_live(render_base, S7_VERTICAL_PROMPT_REVEAL_SOURCE, s7_vars)
    s7_facts = {vf_sid: vf_fact}
    s7_content = CompositionContent(
        settings={"width": 1080, "height": 1920, "fps": {"num": 30}},
        sources=[{"snapshot_id": sid, "snapshot_digest": f["digest"]} for sid, f in s7_facts.items()],
        scenes=[{"scene_id": "s1", "range": {"start": 0, "end": dur_v}}],
        timeline={
            "tracks": [
                Track(
                    track_id="shell", kind="visual", role="main", order=0,
                    clips=[Clip(
                        clip_id="shell_bg", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        object=ProgramObject(
                            kind="program", object_id="obj_s7_shell", label="Vertical Prompt Reveal Canvas",
                            source=S7_VERTICAL_PROMPT_REVEAL_SOURCE, sha256=s7_sha, template_vars=s7_vars,
                            layout={"x": 0, "y": 0, "width": 1080, "height": 1920},
                        ),
                    )],
                ),
                Track(
                    track_id="hero", kind="visual", role="overlay", order=1,
                    clips=[Clip(
                        clip_id="final_video", scene_id="s1", range=TimeRange(start=0, end=dur_v),
                        source={"snapshot_id": vf_sid, "snapshot_digest": vf_fact["digest"], "source_range": {"start": 0, "end": dur_v}},
                        object={
                            "kind": "video", "object_id": "obj_s7_final", "fit": "cover", "muted": False,
                            "layout": {"x": 234, "y": 144, "width": 612, "height": 1088},
                            "frame": {"corner_radius": 30, "shadow": "elevated"},
                        },
                    )],
                ),
            ],
        },
    )

    return [
        {
            "code": "S1",
            "slug": "tpl-s1-studio-split",
            "name": "Studio Split — Rough vs Final",
            "name_zh": "三区工作台 · 粗剪 vs 精剪",
            "description": "Pure white 9:16 asymmetric rough-cut vs final-cut showcase paired with a real bottom workspace recording or screenshot.",
            "visibility": "public",
            "duration_sync_slot": "final_video",
            "content": s1_content,
            "facts": s1_facts,
            "test_bindings": [
                {"slot": "rough_video", "media_key": "vert_rough"},
                {"slot": "final_video", "media_key": "vert_final"},
                {"slot": "workspace_media", "media_key": "workspace_screen"},
                {"slot": "left_badge", "text": "Before"},
                {"slot": "right_badge", "text": "Rookie"},
                {"slot": "cta_line", "text": '评论 "原片" 领同款粗剪素材'},
            ],
            "preview_frames": [12, 60],
        },
        {
            "code": "S2",
            "slug": "tpl-s2-clean-dual-compare",
            "name": "Clean Dual Compare / A vs B",
            "name_zh": "极简双屏对比 · A/B 盲测",
            "description": "Pure white 9:16 symmetrical A/B blind-test showcase with top headline and clean prompt card.",
            "visibility": "private",
            "duration_sync_slot": "video_b",
            "content": s2_content,
            "facts": s2_facts,
            "test_bindings": [
                {"slot": "video_a", "media_key": "vert_rough"},
                {"slot": "video_b", "media_key": "vert_final"},
                {"slot": "headline", "text": "AI vs 人类剪辑盲测"},
                {"slot": "label_a", "text": "A"},
                {"slot": "label_b", "text": "B"},
                {"slot": "note_tag", "text": "Prompt"},
                {"slot": "prompt", "text": "保留真实口播气口，升级胶片调色，在每句观点转折处加上高对比破框换景与侧翼视觉道具。评论区猜哪边是 Rookie 剪的？"},
            ],
            "preview_frames": [12, 60],
        },
        {
            "code": "S3",
            "slug": "tpl-s3-landscape-dual-frame",
            "name": "16:9 Dual-Frame Compare",
            "name_zh": "横屏双镜 · 粗剪 vs 精剪",
            "description": "Pure white 16:9 asymmetric rough-cut vs final-cut showcase with zero UI clutter.",
            "visibility": "public",
            "duration_sync_slot": "final_video",
            "content": s3_content,
            "facts": s3_facts,
            "test_bindings": [
                {"slot": "rough_video", "media_key": "land_rough"},
                {"slot": "final_video", "media_key": "land_final"},
                {"slot": "left_badge", "text": "Before"},
                {"slot": "right_badge", "text": "Rookie"},
                {"slot": "caption", "text": "同一条粗剪时间轴，Rookie 一键精剪成片"},
            ],
            "preview_frames": [12, 60],
        },
        {
            "code": "S4",
            "slug": "tpl-s4-media-prompt-reveal",
            "name": "Photos / PDF vs Film + Input Box",
            "name_zh": "左多图原材 vs 右成片 + 底部输入框",
            "description": "Pure white 9:16 simultaneous comparison: 4 stacked raw photos or PDF pages on the left, finished film on the right, and rounded Input Box below.",
            "visibility": "public",
            "duration_sync_slot": "final_video",
            "content": s4_content,
            "facts": s4_facts,
            "test_bindings": [
                {"slot": "final_video", "media_key": "vert_final"},
                {"slot": "media_02", "media_key": "raw_1"},
                {"slot": "media_03", "media_key": "raw_2"},
                {"slot": "media_04", "media_key": "raw_3"},
                {"slot": "media_05", "media_key": "raw_4"},
                {"slot": "left_badge", "text": "4 张原图"},
                {"slot": "right_badge", "text": "Rookie"},
                {"slot": "input_text", "text": "把我这 4 张随手拍剪成电影短片"},
                {"slot": "sub_caption", "text": "4 张原图 + 1 句提示词 · 同屏对比"},
            ],
            "preview_frames": [12, 60],
        },
        {
            "code": "S5",
            "slug": "tpl-s5-prompt-film-reveal",
            "name": "16:9 Film + Bottom Prompt Input Box",
            "name_zh": "横屏成片 + 底部提示词 / 网址输入框",
            "description": "Pure white 9:16 showcase pairing a floating 16:9 finished film on top with the signature prompt/URL Input Box below.",
            "visibility": "private",
            "duration_sync_slot": "final_video",
            "content": s5_content,
            "facts": s5_facts,
            "test_bindings": [
                {"slot": "final_video", "media_key": "land_final"},
                {"slot": "badge", "text": "Rookie"},
                {"slot": "prompt", "text": "granola.ai — 把这个官网拍成一支 45 秒发布会大片。"},
                {"slot": "sub_note", "text": "1 个网址 · 0 外部素材"},
            ],
            "preview_frames": [54],
        },
        {
            "code": "S6",
            "slug": "tpl-s6-split-input-cta",
            "name": "Before / After + Input Box CTA",
            "name_zh": "双屏对比 · 极简输入框互动款",
            "description": "Pure white 9:16 asymmetric Before vs After showcase with a signature rounded input box and circular ↑ send button.",
            "visibility": "public",
            "duration_sync_slot": "final_video",
            "content": s6_content,
            "facts": s6_facts,
            "test_bindings": [
                {"slot": "rough_video", "media_key": "vert_rough"},
                {"slot": "final_video", "media_key": "vert_final"},
                {"slot": "left_badge", "text": "Before"},
                {"slot": "right_badge", "text": "After"},
                {"slot": "input_text", "text": '"Raw"'},
                {"slot": "sub_caption", "text": "And I'll send you the raw video"},
            ],
            "preview_frames": [12, 60],
        },
        {
            "code": "S7",
            "slug": "tpl-s7-vertical-prompt-reveal",
            "name": "9:16 Vertical Film + Prompt Input Box",
            "name_zh": "竖屏成片 + 底部提示词输入框",
            "description": "Clean gallery 9:16 showcase pairing a centered vertical finished film on top with the original prompt Input Box below (for prompt-only explainers and vertical shorts).",
            "visibility": "public",
            "duration_sync_slot": "final_video",
            "content": s7_content,
            "facts": s7_facts,
            "test_bindings": [
                {"slot": "final_video", "media_key": "vert_final"},
                {"slot": "badge", "text": "Rookie"},
                {"slot": "prompt", "text": "做一支关于天蝎座男生会容易共情吗的 60 秒心理科普短视频"},
                {"slot": "sub_note", "text": "1 句提示词 · 全程 AI 剪辑成片"},
            ],
            "preview_frames": [12, 54],
        },
    ]


def _render_spec_to_mp4_and_frames(
    render_base: str,
    spec: dict[str, Any],
    media_root: Path,
    out_mp4: Path,
    frame_indices: list[int],
    out_frames_dir: Path,
) -> list[Path]:
    server, origin = _start_static_server(media_root)
    try:
        def rewrite_urls(obj: Any) -> Any:
            if isinstance(obj, list):
                return [rewrite_urls(x) for x in obj]
            if isinstance(obj, dict):
                out = {}
                for k, v in obj.items():
                    if k == "url" and isinstance(v, str) and not v.startswith(("http://", "https://")):
                        out[k] = f"{origin}/{v.lstrip('/')}"
                    else:
                        out[k] = rewrite_urls(v)
                return out
            return obj

        served_spec = rewrite_urls(spec)
        with httpx.Client(timeout=180, trust_env=False) as client:
            with client.stream("POST", f"{render_base}/render-mp4", json={"spec": served_spec}) as resp:
                if resp.is_error:
                    raise RuntimeError(f"/render-mp4 failed ({resp.status_code}): {resp.read()[:1200].decode(errors='replace')}")
                out_mp4.parent.mkdir(parents=True, exist_ok=True)
                with out_mp4.open("wb") as f:
                    for chunk in resp.iter_bytes():
                        f.write(chunk)

            out_frames_dir.mkdir(parents=True, exist_ok=True)
            saved: list[Path] = []
            targets = set(frame_indices)
            max_idx = max(targets) if targets else 0
            with av.open(str(out_mp4)) as container:
                for idx, frame in enumerate(container.decode(video=0)):
                    if idx in targets:
                        p = out_frames_dir / f"frame_{idx:04d}.png"
                        frame.to_image().save(p)
                        saved.append(p)
                    if idx >= max_idx:
                        break
            return saved
    finally:
        server.shutdown()
        server.server_close()


async def _persist_template_row(
    owner_email: str,
    item: dict[str, Any],
    blueprint: dict[str, Any],
    demo_spec: dict[str, Any],
    template_comp: dict[str, Any],
    files: dict[str, bytes],
    sample_media: dict[str, Path],
) -> dict[str, str]:
    async with AsyncSessionLocal() as db:
        owner = await db.scalar(select(User).where(User.email == owner_email))
        if owner is None:
            owner = await db.scalar(select(User).limit(1))
        if owner is None:
            raise RuntimeError("No user found in database to own templates.")

        assets = blueprint["assets"]
        if assets:
            await asyncio.gather(*(
                storage.save(a["storage_key"], files[a["path"]], content_type=a["mime_type"])
                for a in assets
            ))

        duration_s = round(demo_spec["duration_frames"] * demo_spec["fps"]["den"] / demo_spec["fps"]["num"], 2)
        aspect = _aspect_label(int(demo_spec["width"]), int(demo_spec["height"]))
        content_hash = _template_content_hash(blueprint, demo_spec, template_comp)

        existing = await db.scalar(select(CompositionTemplate).where(CompositionTemplate.slug == item["slug"]))
        if existing is not None:
            existing.owner_id = owner.id
            existing.name = item["name"]
            existing.name_zh = item["name_zh"]
            existing.description = item["description"]
            existing.category = None
            existing.aspect = aspect
            existing.duration_seconds = duration_s
            existing.visibility = item["visibility"]
            existing.blueprint = blueprint
            existing.demo_video_spec = demo_spec
            existing.template_composition = template_comp
            existing.content_hash = content_hash
            row = existing
        else:
            row = CompositionTemplate(
                slug=item["slug"],
                owner_id=owner.id,
                name=item["name"],
                name_zh=item["name_zh"],
                description=item["description"],
                category=None,
                aspect=aspect,
                duration_seconds=duration_s,
                visibility=item["visibility"],
                blueprint=blueprint,
                demo_video_spec=demo_spec,
                template_composition=template_comp,
                content_hash=content_hash,
            )
            db.add(row)
        await db.flush()

        # Ensure a real editable host Project + Conversation + Composition exist for Chat fine-tuning.
        project_id = uuid5(NAMESPACE, f"master-project:{item['slug']}")
        project = await db.get(Project, project_id)
        project_title = f"母版 · {item['code']} {item['name_zh']}"
        if project is None:
            project = Project(
                id=project_id,
                user_id=owner.id,
                title=project_title,
                title_user_edited=True,
                language="zh",
                status=ProjectStatus.DRAFT,
            )
            db.add(project)
            await db.flush()
        else:
            project.user_id = owner.id
            project.title = project_title

        conv_id = uuid5(NAMESPACE, f"master-conv:{item['slug']}")
        conv = await db.get(Conversation, conv_id)
        if conv is None:
            conv = Conversation(
                id=conv_id,
                user_id=owner.id,
                project_id=project.id,
                title=f"{item['code']} · {item['name_zh']}",
                title_user_edited=True,
            )
            db.add(conv)
            await db.flush()

        # Register real sample media snapshots into this host Project so live preview works immediately.
        now = datetime.now(timezone.utc)
        snaps_by_key: dict[str, Any] = {}
        host_bindings: list[dict[str, Any]] = []
        for b in item["test_bindings"]:
            if "media_key" in b:
                mkey = b["media_key"]
                if mkey not in snaps_by_key:
                    mpath = sample_media[mkey]
                    mkind = "video" if mpath.suffix == ".mp4" else "image"
                    raw_bytes = mpath.read_bytes()
                    digest = _sha_bytes(raw_bytes)
                    storage_key = f"{owner.id}/master-templates/{item['slug']}/{digest[:16]}_{mpath.name}"
                    mime = mimetypes.guess_type(mpath.name)[0] or ("video/mp4" if mkind == "video" else "image/png")
                    await storage.save(storage_key, raw_bytes, content_type=mime)
                    if mkind == "video":
                        info = _probe_video(mpath)
                        duration_ticks = info["duration_ticks"]
                        meta = {
                            "media": {
                                "width": info["width"],
                                "height": info["height"],
                                "has_audio": info["has_audio"],
                                "duration_seconds": info["duration_s"],
                            },
                            "filename": mpath.name,
                        }
                    else:
                        info = _probe_image(mpath)
                        duration_ticks = None
                        meta = {
                            "media": {"width": info["width"], "height": info["height"]},
                            "filename": mpath.name,
                        }
                    snaps_by_key[mkey] = await register_snapshot(
                        db,
                        owner_id=owner.id,
                        asset=None,
                        kind=mkind,
                        storage_key=storage_key,
                        digest=digest,
                        duration_ticks=duration_ticks,
                        meta=meta,
                        captured_at=now,
                        identity=uuid5(owner.id, f"master-sample:{item['slug']}:{mkey}"),
                        origin_project_id=project.id,
                    )
                host_bindings.append({"slot": b["slot"], "source_id": str(snaps_by_key[mkey].id)})
            else:
                host_bindings.append(dict(b))

        existing_comp_id = row.source_composition_id
        existing_comp = None
        if existing_comp_id is not None:
            existing_comp = await db.get(Composition, existing_comp_id)
            if existing_comp is None or existing_comp.owner_id != owner.id:
                existing_comp_id = None
                existing_comp = None

        req_prefix = f"master:{item['slug']}:{content_hash[:24]}"
        already_synced_ver = None
        if existing_comp is not None and existing_comp.current_version_id is not None:
            head_ver = await db.get(CompositionVersion, existing_comp.current_version_id)
            if head_ver is not None and (head_ver.request_id or "").startswith(req_prefix):
                already_synced_ver = head_ver

        if already_synced_ver is not None:
            row.source_composition_id = existing_comp.id
            row.source_composition_version_id = already_synced_ver.id
        else:
            prev_use_count = int(row.use_count or 0)
            req_id = req_prefix if existing_comp_id is None else f"{req_prefix}:{str(existing_comp.current_version_id)[:8]}"
            inst = await instantiate_template_record(
                db,
                owner_id=owner.id,
                project=project,
                template=row,
                composition_id=existing_comp_id,
                name=f"{item['code']} · {item['name_zh']}",
                slot_bindings=host_bindings,
                propagate_shared=True,
                request_id=req_id,
            )
            row.use_count = prev_use_count
            row.source_composition_id = UUID(inst["composition_id"])
            row.source_composition_version_id = UUID(inst["version_id"])

        await db.commit()
        await db.refresh(row)
        return {
            "template_id": str(row.id),
            "project_id": str(project.id),
            "conversation_id": str(conv.id),
            "composition_id": str(row.source_composition_id),
            "version_id": str(row.source_composition_version_id),
        }


def _copy_fonts_into(media_root: Path, spec: dict[str, Any]) -> None:
    fonts_dir = API_ROOT / "assets/fonts"
    by_digest = {_sha_bytes(p.read_bytes()): p for p in fonts_dir.iterdir() if p.is_file()}
    for f in spec.get("fonts") or []:
        url = f.get("url") or ""
        dig = f.get("digest") or ""
        if not url:
            continue
        dst = media_root / url
        if dst.exists():
            continue
        src = by_digest.get(dig)
        if src is not None:
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes())


async def run(args: argparse.Namespace) -> None:
    render_base = (args.render_url or settings.render_url).removesuffix("/").removesuffix("/render")
    out_dir = Path(args.render_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    sample_media = _prepare_sample_media(out_dir)
    specs = _build_all_specs(render_base, sample_media)
    if args.only:
        wanted = {c.strip().upper() for c in args.only.split(",")}
        specs = [s for s in specs if s["code"] in wanted]

    summary = []
    for item in specs:
        code = item["code"]
        content: CompositionContent = item["content"]
        facts = item["facts"]
        content_digest = _sha_text(f"{item['slug']}:master-v2")
        raw_spec = compile_video_spec(
            content, facts,
            composition_id=uuid5(NAMESPACE, f"comp:{item['slug']}"),
            version_id=uuid5(NAMESPACE, f"ver:{item['slug']}"),
            content_digest=content_digest,
        )
        _zod_validate(raw_spec)

        demo_spec, slots, files = build_template(content, raw_spec, facts, source_digest=content_digest)
        _zod_validate(demo_spec)
        issues, credits = audit_template(demo_spec, slots, files, facts)
        if issues:
            raise RuntimeError(f"{code} failed audit_template: {json.dumps(issues, ensure_ascii=False)}")

        template_comp, template_sources = build_template_composition(content, slots, files, facts, {})
        pages = _enrich_slot_semantics_and_pages(
            content.model_dump(mode="json"),
            demo_spec,
            slots,
            include_public_sample_copy=True,
        )
        resolved_sync = resolve_duration_sync_slot_id(slots, item["duration_sync_slot"])

        assets_manifest = [
            {
                "path": p,
                "sha256": _sha_bytes(data),
                "byte_size": len(data),
                "mime_type": mimetypes.guess_type(p)[0] or "application/octet-stream",
                "storage_key": f"template-media/{Path(p).name}",
            }
            for p, data in sorted(files.items())
        ]
        fake_ver = SimpleNamespace(
            settings=content.settings.model_dump(mode="json"),
            timeline=content.timeline.model_dump(mode="json"),
            scenes=[s.model_dump(mode="json") for s in content.scenes],
        )
        blueprint = {
            "format": COMPOSITION_TEMPLATE_CAPABILITY,
            "demo_video_spec": "demo_video_spec.json",
            "template_composition": "template_composition.json",
            "template_sources": template_sources,
            "edit_timing": edit_timing(fake_ver),
            "pages": pages,
            "slots": slots,
            "assets": assets_manifest,
            "attributions": credits,
            "public_eligible": True,
            **({"duration_sync_slot": resolved_sync} if resolved_sync else {}),
        }

        persisted: dict[str, str] = {}
        if args.persist:
            persisted = await _persist_template_row(
                args.owner_email, item, blueprint, demo_spec, template_comp, files, sample_media
            )

        # Cross-content instantiation test
        hydrated = deepcopy(template_comp)
        user_snaps: dict[tuple[str | None, str | None], Any] = {}
        user_facts: dict[UUID, dict[str, Any]] = {}
        slot_bindings: list[dict[str, Any]] = []
        for b in item["test_bindings"]:
            if "media_key" in b:
                mpath = sample_media[b["media_key"]]
                mkind = "video" if mpath.suffix == ".mp4" else "image"
                usid = uuid5(NAMESPACE, f"inst-v2:{code}:{b['media_key']}")
                _, ufact = _make_fact(usid, mkind, mpath, f"media/{mpath.name}")
                user_facts[usid] = ufact
                snap = SimpleNamespace(
                    id=usid,
                    kind=mkind,
                    digest=ufact["digest"],
                    duration_ticks=ufact["duration_ticks"],
                    meta=ufact["meta"],
                )
                user_snaps[(str(usid), None)] = snap
                slot_bindings.append({"slot": b["slot"], "source_id": str(usid)})
            else:
                slot_bindings.append(dict(b))

        ops_by_code = resolve_slot_bindings(slots, slot_bindings, propagate_shared=True)
        _, filled_codes, prog_remap = apply_template_slot_bindings(hydrated, slots, ops_by_code, user_snaps)
        tsources_by_sid = {ts["snapshot_id"]: ts for ts in template_sources}
        sync_info = sync_template_duration(
            hydrated, slots, ops_by_code, user_snaps, tsources_by_sid,
            default_sync_slot=resolved_sync,
        )
        for tr in hydrated["timeline"]["tracks"]:
            for cl in tr["clips"]:
                obj = cl["object"]
                if obj["kind"] == "program" and obj.get("asset_ids") and prog_remap:
                    new_ids = []
                    new_src = obj["source"]
                    for old_sid in obj["asset_ids"]:
                        if old_sid in prog_remap:
                            new_sid = str(prog_remap[old_sid].id)
                            new_ids.append(new_sid)
                            new_src = new_src.replace(old_sid, new_sid)
                        else:
                            new_ids.append(old_sid)
                    obj["asset_ids"] = new_ids
                    obj["source"] = new_src
                    obj["sha256"] = _sha_text(new_src)

        hydrated["sources"] = [
            {"snapshot_id": str(sid), "snapshot_digest": f["digest"]}
            for sid, f in sorted(user_facts.items(), key=lambda kv: str(kv[0]))
        ]
        inst_model = CompositionContent.model_validate(hydrated)
        if sync_info is not None:
            derive_scenes(inst_model)
        inst_spec = compile_video_spec(
            inst_model, user_facts,
            composition_id=uuid5(NAMESPACE, f"inst-comp-v2:{code}"),
            version_id=uuid5(NAMESPACE, f"inst-ver-v2:{code}"),
            content_digest=_sha_text(f"inst-v2:{code}"),
        )
        _zod_validate(inst_spec)
        _copy_fonts_into(out_dir, inst_spec)

        mp4_path = out_dir / f"{code}_{item['slug']}.mp4"
        frames_dir = out_dir / f"{code}_frames"
        frame_paths: list[Path] = []
        if not args.skip_render:
            valid_frames = [min(f, inst_spec["duration_frames"] - 1) for f in item["preview_frames"]]
            frame_paths = _render_spec_to_mp4_and_frames(
                render_base, inst_spec, out_dir, mp4_path, valid_frames, frames_dir
            )

        summary.append({
            "code": code,
            "slug": item["slug"],
            "template_id": persisted.get("template_id"),
            "project_id": persisted.get("project_id"),
            "conversation_id": persisted.get("conversation_id"),
            "composition_id": persisted.get("composition_id"),
            "version_id": persisted.get("version_id"),
            "visibility": item["visibility"],
            "aspect": _aspect_label(inst_spec["width"], inst_spec["height"]),
            "slots": len(slots),
            "filled_in_test": len(filled_codes),
            "duration_sync_slot": resolved_sync,
            "mp4": str(mp4_path) if not args.skip_render else None,
            "frames": [str(p) for p in frame_paths],
        })
        print(
            f"[{code}] OK · {item['slug']} · slots={len(slots)} filled={len(filled_codes)}"
            + (f" · proj={persisted.get('project_id')} comp={persisted.get('composition_id')}" if persisted else "")
        )

    (out_dir / "manifest.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--persist", action="store_true", help="Upsert S1–S6 into Postgres composition_templates + host Projects/Compositions.")
    parser.add_argument("--owner-email", default="xymzhs@gmail.com")
    parser.add_argument("--render-url", default=None)
    parser.add_argument("--render-dir", required=True, help="Output directory for verified MP4s and frame PNGs.")
    parser.add_argument("--only", default=None, help="Comma-separated subset, e.g. S1,S6")
    parser.add_argument("--skip-render", action="store_true", help="Skip MP4 render (still runs live /audit-program, Zod, audit_template & persistence).")
    asyncio.run(run(parser.parse_args()))


if __name__ == "__main__":
    main()
