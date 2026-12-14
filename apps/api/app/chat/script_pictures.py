"""Read picture directions from the script attached to this cut. No timing changes."""

import re
from uuid import UUID

from app.chat.creative_review import read_review_basis

_RANGE = re.compile(r"(\d{1,3}:\d{2}(?:\.\d+)?)\s*[-–—~至]\s*(\d{1,3}:\d{2}(?:\.\d+)?)")
_PICTURE = re.compile(r"^[（(]?\s*(?:画面|镜头|Visuals?|Picture|On screen)\s*[·:：—-]\s*(.+)", re.I)
_PAIR = re.compile(r"^(?:前一?|第一)句[：:]\s*(.+?)(?:后一?|第二)句[：:]\s*(.+)$")


def _key(text):
    return "".join(c for c in (text or "").casefold() if c.isalnum())


def _sections(script):
    sections = []
    section = None
    for raw in script.splitlines():
        line = raw.strip().strip("#* ").strip()
        if not line:
            continue
        match = _RANGE.match(line)
        if match:
            section = {
                "time": match.groups(),
                "title": _key(line[match.end() :]),
                "text": "",
                "pictures": [],
            }
            sections.append(section)
        elif section:
            section["text"] += _key(line)
            if picture := _PICTURE.match(line):
                text = picture[1]
                if line.startswith(("（", "(")):
                    text = text.removesuffix("）").removesuffix(")")
                section["pictures"].append(text)
    return [s for s in sections if s["pictures"]]


def match_pictures(script, plan, scenes, dialogue):
    sections = _sections(script)
    # The production plan may rename a beat. Its original heading is an alias,
    # never a playback time or a source of user-visible production notes.
    aliases = {}
    for item in plan:
        title = item.get("scene", "")
        if match := _RANGE.match(title):
            aliases.setdefault(_key(title[match.end() :]), set()).add(match.groups())
    result = {}
    for scene in scenes:
        sid = scene["scene_id"]
        title = _key(scene.get("label"))
        voice = dialogue.get(sid) or scene.get("narration") or ""
        words = [_key(line) for line in scene.get("on_screen_text", [])]
        # Several recordings can share a single scene in the edit.
        matches = []
        for line in voice.splitlines():
            phrase = _key(line)
            hits = [s for s in sections if len(phrase) >= 6 and phrase in s["text"]]
            if len(hits) == 1 and hits[0] not in matches:
                matches.append(hits[0])
        if matches:
            result[sid] = " ".join(pic for s in matches for pic in s["pictures"])
            continue
        matches = [
            s for s in sections if any(len(line) >= 6 and line in s["text"] for line in words)
        ]
        if len(matches) != 1 and title:
            matches = [
                s
                for s in (matches or sections)
                if title == s["title"] or s["time"] in aliases.get(title, ())
            ]
        if len(matches) == 1:
            result[sid] = " ".join(matches[0]["pictures"])
    # One script beat can explicitly describe two successive shots. Split only
    # when the cut also contains two adjacent parts of that same direction.
    ids = [s["scene_id"] for s in scenes]
    for left, right in zip(ids, ids[1:]):
        text = result.get(left)
        if text and text == result.get(right) and (pair := _PAIR.match(text)):
            result[left], result[right] = (part.strip() for part in pair.groups())
    return result


async def script_pictures(db, owner_id, read):
    state = read.get("creative_state") or {}
    basis = state.get("commitments") or {}
    if not basis.get("approved"):
        return {}
    try:
        info = await read_review_basis(
            db,
            owner_id=owner_id,
            project_id=UUID(basis["project_id"]),
            version_id=UUID(read["composition_version_id"]),
        )
    except (ValueError, KeyError):
        return {}
    approved = (info.get("commitments") or {}).get("approved") or {}
    script = (approved.get("document") or {}).get("content", "")
    plan = (info.get("director_choices") or {}).get("scene_material_plan") or []
    return match_pictures(script, plan, read["storyboard"]["scenes"], read["dialogue"])
