"""Public 3D glTF/GLB model search, visual contact sheet, and self-contained GLB packer.

Providers:
1. Poly Haven (api.polyhaven.com) — always enabled, zero API key, 100% CC0 public domain
   studio-scanned PBR 3D models (packed server-side from 1k glTF + textures into a single offline .glb).
2. Poly Pizza (api.poly.pizza) — optional, auto-enabled when POLY_PIZZA_API_KEY is configured.
3. Sketchfab (api.sketchfab.com/v3) — optional, auto-enabled when SKETCHFAB_API_TOKEN is configured.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import re
import struct
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageDraw

POLYHAVEN_API = "https://api.polyhaven.com"
POLYHAVEN_UA = "RookieVideoEditor/1.0 (https://rookie.neuronworks.co.uk)"
CACHE_DIR = Path.home() / ".cache/rookie/models3d"
_CATALOG_TTL_S = 6 * 3600

# Lightweight bilingual query expansion so Chinese prompts find English-tagged CC0 3D models cleanly.
_ZH_EN_HINTS: dict[str, tuple[str, ...]] = {
    "相机": ("camera", "vintage", "lens"),
    "摄像机": ("camera", "cinema", "lens"),
    "咖啡": ("coffee", "cup", "mug", "espresso"),
    "书": ("book", "books", "notebook", "journal"),
    "灯": ("lamp", "light", "lantern", "bulb"),
    "台灯": ("lamp", "desk", "light"),
    "椅子": ("chair", "armchair", "stool"),
    "桌子": ("table", "desk"),
    "植物": ("plant", "potted", "fern", "tree", "foliage"),
    "盆栽": ("plant", "potted", "pot"),
    "花瓶": ("vase", "ceramic", "pottery"),
    "杯子": ("cup", "mug", "glass"),
    "瓶子": ("bottle", "jar", "glass"),
    "时钟": ("clock", "watch", "time"),
    "手表": ("watch", "clock"),
    "电脑": ("computer", "monitor", "laptop", "electronics"),
    "收音机": ("radio", "vintage", "electronics", "speaker"),
    "音箱": ("speaker", "audio", "electronics"),
    "留声机": ("gramophone", "vintage", "music"),
    "雕像": ("statue", "bust", "sculpture", "marble"),
    "雕塑": ("statue", "bust", "sculpture"),
    "地球仪": ("globe", "sphere", "map"),
    "仪器": ("instrument", "microscope", "telescope", "science"),
    "电视": ("tv", "television", "monitor", "retro"),
    "吉他": ("guitar", "music", "instrument"),
    "茶壶": ("teapot", "kettle", "ceramic"),
    "食物": ("food", "fruit", "bread", "cake"),
    "水果": ("fruit", "apple", "orange", "food"),
    "工业": ("industrial", "barrel", "crate", "metal", "pipe"),
    "建筑": ("architecture", "pillar", "column", "arch"),
    "石头": ("rock", "stone", "boulder"),
    "木头": ("wood", "log", "wooden"),
    "金属": ("metal", "brass", "iron", "steel"),
    "玻璃": ("glass", "jar", "bottle", "lantern"),
}


@dataclass(frozen=True)
class Model3DCandidate:
    model_id: str  # e.g. "polyhaven:Camera_01", "polypizza:abc", "sketchfab:uid"
    provider: str
    title: str
    categories: tuple[str, ...]
    tags: tuple[str, ...]
    thumbnail_url: str
    license_name: str
    download_url: str | None = None  # direct GLB URL when provider supplies one


_polyhaven_catalog_cache: tuple[float, dict[str, dict[str, Any]]] | None = None


def bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def contact_sheet_data_url(jpeg_bytes: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(jpeg_bytes).decode("ascii")


def _http_client(timeout: float = 25.0) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=True,
        trust_env=True,
        headers={"User-Agent": POLYHAVEN_UA},
    )


async def _load_polyhaven_catalog() -> dict[str, dict[str, Any]]:
    global _polyhaven_catalog_cache
    now = time.monotonic()
    if _polyhaven_catalog_cache and now - _polyhaven_catalog_cache[0] < _CATALOG_TTL_S:
        return _polyhaven_catalog_cache[1]

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    disk_path = CACHE_DIR / "polyhaven_models_catalog.json"
    if disk_path.exists() and (time.time() - disk_path.stat().st_mtime) < _CATALOG_TTL_S:
        try:
            data = json.loads(disk_path.read_text("utf-8"))
            if isinstance(data, dict) and data:
                _polyhaven_catalog_cache = (now, data)
                return data
        except Exception:
            pass

    async with _http_client(timeout=20.0) as client:
        resp = await client.get(f"{POLYHAVEN_API}/assets", params={"t": "models"})
        resp.raise_for_status()
        data = resp.json()
    if not isinstance(data, dict):
        raise ValueError("Unexpected Poly Haven catalog response")
    try:
        disk_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass
    _polyhaven_catalog_cache = (now, data)
    return data


def _expand_query_tokens(query: str) -> list[str]:
    q = query.strip().lower()
    tokens: list[str] = []
    for zh, en_words in _ZH_EN_HINTS.items():
        if zh in q:
            tokens.extend(en_words)
    for tok in re.findall(r"[a-z0-9]+", q):
        if len(tok) >= 2:
            tokens.append(tok)
            if tok.endswith("s") and len(tok) > 3:
                tokens.append(tok[:-1])
    seen: set[str] = set()
    out: list[str] = []
    for t in tokens:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


def _score_polyhaven_item(asset_id: str, meta: dict[str, Any], tokens: list[str], raw_query: str) -> float:
    name = str(meta.get("name") or asset_id).lower()
    aid = asset_id.lower()
    cats = " ".join(str(c).lower() for c in (meta.get("categories") or []))
    tags = [str(t).lower() for t in (meta.get("tags") or [])]
    tags_str = " ".join(tags)
    if not tokens:
        return float(meta.get("download_count") or 0) / 100000.0
    score = 0.0
    rq = raw_query.strip().lower()
    if rq and (rq in name or rq in aid):
        score += 12.0
    for tok in tokens:
        if tok == aid or tok == name:
            score += 10.0
        elif tok in name or tok in aid:
            score += 6.0
        if tok in tags:
            score += 5.0
        elif tok in tags_str:
            score += 3.0
        if tok in cats:
            score += 2.5
    if score > 0:
        # Mild popularity tie-breaker among matched items.
        score += min(1.5, float(meta.get("download_count") or 0) / 80000.0)
    return score


async def _search_polyhaven(query: str, *, category: str | None = None, limit: int = 8) -> list[Model3DCandidate]:
    catalog = await _load_polyhaven_catalog()
    tokens = _expand_query_tokens(query)
    cat_filter = (category or "").strip().lower()
    scored: list[tuple[float, str, dict[str, Any]]] = []
    for asset_id, meta in catalog.items():
        if not isinstance(meta, dict):
            continue
        if cat_filter and not any(cat_filter in str(c).lower() for c in (meta.get("categories") or [])):
            continue
        sc = _score_polyhaven_item(asset_id, meta, tokens, query)
        if sc > 0 or not tokens:
            scored.append((sc, asset_id, meta))
    scored.sort(key=lambda item: (-item[0], item[1]))
    results: list[Model3DCandidate] = []
    for _, asset_id, meta in scored[:limit]:
        thumb = str(
            meta.get("thumbnail_url")
            or f"https://cdn.polyhaven.com/asset_img/thumbs/{asset_id}.png?width=256&height=256&format=webp"
        )
        results.append(
            Model3DCandidate(
                model_id=f"polyhaven:{asset_id}",
                provider="polyhaven",
                title=str(meta.get("name") or asset_id),
                categories=tuple(str(c) for c in (meta.get("categories") or [])[:4]),
                tags=tuple(str(t) for t in (meta.get("tags") or [])[:6]),
                thumbnail_url=thumb,
                license_name="CC0-1.0 (Poly Haven)",
            )
        )
    return results


async def _search_polypizza(query: str, *, limit: int = 4) -> list[Model3DCandidate]:
    api_key = (os.getenv("POLY_PIZZA_API_KEY") or "").strip()
    if not api_key or not query.strip():
        return []
    try:
        async with _http_client(timeout=12.0) as client:
            resp = await client.get(
                f"https://api.poly.pizza/v1.1/search/{query.strip()}",
                headers={"x-auth-token": api_key},
                params={"Limit": limit},
            )
            if resp.status_code != 200:
                return []
            data = resp.json()
    except Exception:
        return []
    rows = data.get("results") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        return []
    out: list[Model3DCandidate] = []
    for row in rows[:limit]:
        if not isinstance(row, dict):
            continue
        mid = str(row.get("ID") or row.get("id") or "").strip()
        dl = str(row.get("Download") or row.get("download") or "").strip()
        thumb = str(row.get("Thumbnail") or row.get("thumbnail") or "").strip()
        if not mid or not dl:
            continue
        out.append(
            Model3DCandidate(
                model_id=f"polypizza:{mid}",
                provider="polypizza",
                title=str(row.get("Title") or row.get("title") or mid),
                categories=(str(row.get("Category") or "prop"),),
                tags=tuple(str(t) for t in (row.get("Tags") or [])[:5]),
                thumbnail_url=thumb,
                license_name=str(row.get("Licence") or "CC-BY (Poly Pizza)"),
                download_url=dl,
            )
        )
    return out


async def _search_sketchfab(query: str, *, limit: int = 4) -> list[Model3DCandidate]:
    token = (os.getenv("SKETCHFAB_API_TOKEN") or "").strip()
    if not token or not query.strip():
        return []
    try:
        async with _http_client(timeout=15.0) as client:
            resp = await client.get(
                "https://api.sketchfab.com/v3/search",
                headers={"Authorization": f"Token {token}"},
                params={"type": "models", "q": query.strip(), "downloadable": "true", "count": limit},
            )
            if resp.status_code != 200:
                return []
            data = resp.json()
    except Exception:
        return []
    rows = data.get("results") if isinstance(data, dict) else []
    if not isinstance(rows, list):
        return []
    out: list[Model3DCandidate] = []
    for row in rows[:limit]:
        if not isinstance(row, dict):
            continue
        uid = str(row.get("uid") or "").strip()
        if not uid:
            continue
        thumbs = ((row.get("thumbnails") or {}).get("images") or [])
        thumb = ""
        if isinstance(thumbs, list) and thumbs:
            best = sorted(thumbs, key=lambda im: abs(int(im.get("width") or 0) - 320))[0]
            thumb = str(best.get("url") or "")
        lic = (row.get("license") or {}).get("label") or "CC (Sketchfab)"
        out.append(
            Model3DCandidate(
                model_id=f"sketchfab:{uid}",
                provider="sketchfab",
                title=str(row.get("name") or uid),
                categories=tuple(str(c.get("name") or "") for c in (row.get("categories") or [])[:3] if isinstance(c, dict)),
                tags=tuple(str(t.get("name") or "") for t in (row.get("tags") or [])[:5] if isinstance(t, dict)),
                thumbnail_url=thumb,
                license_name=f"{lic} (Sketchfab)",
            )
        )
    return out


def _render_contact_sheet_jpeg(tiles: list[tuple[int, str, bytes]]) -> bytes | None:
    decoded: list[tuple[int, str, Image.Image]] = []
    for idx, label, raw in tiles[:8]:
        try:
            with Image.open(io.BytesIO(raw)) as im:
                decoded.append((idx, label, im.convert("RGB")))
        except Exception:
            continue
    if not decoded:
        return None
    tw, th = 260, 260
    cols = min(4, len(decoded))
    rows = (len(decoded) + cols - 1) // cols
    gutter = 8
    canvas = Image.new(
        "RGB",
        (cols * tw + (cols + 1) * gutter, rows * th + (rows + 1) * gutter),
        (16, 18, 22),
    )
    draw = ImageDraw.Draw(canvas)
    for pos, (idx, label, im) in enumerate(decoded):
        w, h = im.size
        side = min(w, h)
        im = im.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2))
        im = im.resize((tw, th), Image.Resampling.LANCZOS)
        x = gutter + (pos % cols) * (tw + gutter)
        y = gutter + (pos // cols) * (th + gutter)
        canvas.paste(im, (x, y))
        tag = f"#{idx} {label[:24]}"
        badge_w = min(tw - 12, max(60, len(tag) * 7 + 14))
        draw.rectangle([x + 6, y + 6, x + 6 + badge_w, y + 26], fill=(10, 12, 16))
        draw.text((x + 12, y + 10), tag, fill=(248, 250, 252))
    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=84, optimize=True)
    return buf.getvalue()


async def search_3d_model_candidates(
    *,
    query: str,
    category: str | None = None,
    limit: int = 8,
) -> tuple[list[dict[str, Any]], bytes | None]:
    """Search public CC0/CC 3D model catalogs and build a numbered visual contact sheet."""
    limit = max(1, min(8, limit))
    ph_task = _search_polyhaven(query, category=category, limit=limit)
    pp_task = _search_polypizza(query, limit=min(4, limit))
    sf_task = _search_sketchfab(query, limit=min(4, limit))
    ph_res, pp_res, sf_res = await asyncio.gather(ph_task, pp_task, sf_task, return_exceptions=True)

    candidates: list[Model3DCandidate] = []
    for batch in (sf_res, pp_res, ph_res):
        if isinstance(batch, list):
            candidates.extend(batch)
    # Deduplicate by model_id and cap to limit.
    dedup: list[Model3DCandidate] = []
    seen: set[str] = set()
    for c in candidates:
        if c.model_id not in seen:
            seen.add(c.model_id)
            dedup.append(c)
        if len(dedup) >= limit:
            break

    tiles: list[tuple[int, str, bytes]] = []
    if dedup:
        async with _http_client(timeout=12.0) as client:
            async def _fetch_thumb(idx: int, cand: Model3DCandidate):
                if not cand.thumbnail_url:
                    return None
                try:
                    r = await client.get(cand.thumbnail_url)
                    if r.status_code == 200 and r.content:
                        return (idx, cand.title, r.content)
                except Exception:
                    return None
                return None

            fetched = await asyncio.gather(*(_fetch_thumb(i, c) for i, c in enumerate(dedup)))
            tiles = [t for t in fetched if t is not None]

    sheet_jpeg = await asyncio.to_thread(_render_contact_sheet_jpeg, tiles) if tiles else None
    items = [
        {
            "index": i,
            "model_id": c.model_id,
            "provider": c.provider,
            "title": c.title,
            "categories": list(c.categories),
            "tags": list(c.tags),
            "license": c.license_name,
        }
        for i, c in enumerate(dedup)
    ]
    return items, sheet_jpeg


def pack_gltf_to_glb(gltf_json: dict[str, Any], includes: dict[str, bytes]) -> bytes:
    """Pack a multi-file glTF 2.0 JSON + external .bin + textures into a single self-contained .glb binary."""
    gltf = json.loads(json.dumps(gltf_json))
    bin_chunks = bytearray()

    def _append_aligned(data: bytes) -> tuple[int, int]:
        while len(bin_chunks) % 4:
            bin_chunks.append(0)
        off = len(bin_chunks)
        bin_chunks.extend(data)
        return off, len(data)

    def _lookup(uri: str) -> bytes | None:
        if uri in includes:
            return includes[uri]
        norm = uri.lstrip("./")
        if norm in includes:
            return includes[norm]
        base = Path(norm).name
        for k, v in includes.items():
            if Path(k).name == base:
                return v
        return None

    orig_offsets: list[int] = []
    for buf in gltf.get("buffers") or []:
        uri = buf.pop("uri", None)
        if isinstance(uri, str) and uri.startswith("data:"):
            raw = base64.b64decode(uri.split(",", 1)[1])
        elif isinstance(uri, str):
            raw = _lookup(uri) or b""
        else:
            raw = b""
        off, _ = _append_aligned(raw)
        orig_offsets.append(off)

    for bv in gltf.get("bufferViews") or []:
        bi = int(bv.get("buffer", 0))
        bv["byteOffset"] = int(bv.get("byteOffset", 0)) + (orig_offsets[bi] if bi < len(orig_offsets) else 0)
        bv["buffer"] = 0

    bvs = gltf.setdefault("bufferViews", [])
    for img in gltf.get("images") or []:
        uri = img.pop("uri", None)
        if not isinstance(uri, str):
            continue
        if uri.startswith("data:"):
            header, b64 = uri.split(",", 1)
            raw = base64.b64decode(b64)
            mime = header[5:].split(";", 1)[0] or "image/png"
        else:
            raw = _lookup(uri)
            if raw is None:
                continue
            low = uri.lower()
            mime = "image/png" if low.endswith(".png") else ("image/webp" if low.endswith(".webp") else "image/jpeg")
        off, ln = _append_aligned(raw)
        bv_idx = len(bvs)
        bvs.append({"buffer": 0, "byteOffset": off, "byteLength": ln})
        img["bufferView"] = bv_idx
        img["mimeType"] = mime

    while len(bin_chunks) % 4:
        bin_chunks.append(0)
    gltf["buffers"] = [{"byteLength": len(bin_chunks)}]

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    glb = bytearray()
    glb += struct.pack("<4sII", b"glTF", 2, total_len)
    glb += struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    glb += struct.pack("<I4s", len(bin_chunks), b"BIN\x00") + bin_chunks
    return bytes(glb)


async def _download_polyhaven_glb(asset_id: str) -> tuple[str, str, bytes]:
    catalog = await _load_polyhaven_catalog()
    meta = catalog.get(asset_id)
    if not isinstance(meta, dict):
        raise ValueError(f"Unknown Poly Haven 3D model id {asset_id!r}. Call search_3d_models(query=...) first.")
    title = str(meta.get("name") or asset_id)

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", asset_id)
    cache_path = CACHE_DIR / f"polyhaven_{safe_name}_1k.glb"
    if cache_path.exists() and cache_path.stat().st_size > 128:
        return title, "CC0-1.0 (Poly Haven)", cache_path.read_bytes()

    async with _http_client(timeout=45.0) as client:
        f_resp = await client.get(f"{POLYHAVEN_API}/files/{asset_id}")
        f_resp.raise_for_status()
        files = f_resp.json()
        gltf_bucket = files.get("gltf") if isinstance(files, dict) else None
        if not isinstance(gltf_bucket, dict) or not gltf_bucket:
            raise ValueError(f"Poly Haven asset {asset_id!r} has no glTF export.")
        # Prefer 1k for crisp, lightweight video rendering; fallback to 2k / first available.
        chosen_res = next((r for r in ("1k", "2k", "4k") if r in gltf_bucket), next(iter(gltf_bucket)))
        entry = gltf_bucket[chosen_res].get("gltf") or {}
        gltf_url = entry.get("url")
        if not gltf_url:
            raise ValueError(f"Poly Haven asset {asset_id!r} glTF manifest missing url.")
        inc_map = entry.get("include") or {}

        async def _get_bytes(url: str) -> bytes:
            r = await client.get(url)
            r.raise_for_status()
            return r.content

        gltf_raw = await _get_bytes(gltf_url)
        gltf_json = json.loads(gltf_raw.decode("utf-8"))
        inc_keys = list(inc_map.keys())
        inc_blobs = await asyncio.gather(*(_get_bytes(inc_map[k]["url"]) for k in inc_keys))
        includes = dict(zip(inc_keys, inc_blobs, strict=True))

    glb_bytes = await asyncio.to_thread(pack_gltf_to_glb, gltf_json, includes)
    if len(glb_bytes) < 64 or glb_bytes[:4] != b"glTF":
        raise ValueError("Packed GLB binary failed validation.")
    try:
        cache_path.write_bytes(glb_bytes)
    except Exception:
        pass
    return title, "CC0-1.0 (Poly Haven)", glb_bytes


async def _download_sketchfab_glb(uid: str) -> tuple[str, str, bytes]:
    token = (os.getenv("SKETCHFAB_API_TOKEN") or "").strip()
    if not token:
        raise ValueError("SKETCHFAB_API_TOKEN is not configured on this server.")
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"sketchfab_{re.sub(r'[^a-zA-Z0-9_-]+', '_', uid)}.glb"
    if cache_path.exists() and cache_path.stat().st_size > 128:
        return uid, "CC (Sketchfab)", cache_path.read_bytes()

    async with _http_client(timeout=45.0) as client:
        info = await client.get(
            f"https://api.sketchfab.com/v3/models/{uid}",
            headers={"Authorization": f"Token {token}"},
        )
        info.raise_for_status()
        meta = info.json()
        title = str(meta.get("name") or uid)
        lic = str(((meta.get("license") or {}).get("label")) or "CC")

        dl_resp = await client.get(
            f"https://api.sketchfab.com/v3/models/{uid}/download",
            headers={"Authorization": f"Token {token}"},
        )
        dl_resp.raise_for_status()
        dl_info = dl_resp.json()
        glb_url = (dl_info.get("glb") or {}).get("url")
        gltf_url = (dl_info.get("gltf") or {}).get("url")
        if glb_url:
            raw = (await client.get(glb_url)).content
            if raw[:4] != b"glTF":
                raise ValueError("Sketchfab GLB payload was not a valid glTF binary.")
            cache_path.write_bytes(raw)
            return title, f"{lic} (Sketchfab)", raw
        if not gltf_url:
            raise ValueError(f"Sketchfab model {uid!r} has no downloadable glTF/GLB archive.")
        zip_bytes = (await client.get(gltf_url)).content

    def _unpack_zip(raw_zip: bytes) -> bytes:
        with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
            names = zf.namelist()
            glb_member = next((n for n in names if n.lower().endswith(".glb")), None)
            if glb_member:
                return zf.read(glb_member)
            gltf_member = next((n for n in names if n.lower().endswith(".gltf")), None)
            if not gltf_member:
                raise ValueError("Downloaded archive contains no .glb or .gltf file.")
            gltf_json = json.loads(zf.read(gltf_member).decode("utf-8"))
            prefix = str(Path(gltf_member).parent)
            includes: dict[str, bytes] = {}
            for n in names:
                if n == gltf_member or n.endswith("/"):
                    continue
                rel = n[len(prefix) + 1:] if prefix and prefix != "." and n.startswith(prefix + "/") else n
                includes[rel] = zf.read(n)
            return pack_gltf_to_glb(gltf_json, includes)

    glb_bytes = await asyncio.to_thread(_unpack_zip, zip_bytes)
    cache_path.write_bytes(glb_bytes)
    return title, f"{lic} (Sketchfab)", glb_bytes


async def _download_polypizza_glb(mid: str) -> tuple[str, str, bytes]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^a-zA-Z0-9_-]+", "_", mid)
    cache_path = CACHE_DIR / f"polypizza_{safe}.glb"
    if cache_path.exists() and cache_path.stat().st_size > 128:
        return mid, "CC-BY (Poly Pizza)", cache_path.read_bytes()
    url = f"https://static.poly.pizza/{mid}.glb"
    async with _http_client(timeout=30.0) as client:
        r = await client.get(url)
        r.raise_for_status()
        raw = r.content
    if raw[:4] != b"glTF":
        raise ValueError("Poly Pizza download was not a valid GLB binary.")
    cache_path.write_bytes(raw)
    return mid, "CC-BY (Poly Pizza)", raw


async def download_3d_model_glb(model_id: str) -> tuple[str, str, str, bytes]:
    """Fetch and return (provider, title, license_name, glb_bytes) for an exact model_id."""
    if ":" not in model_id:
        raise ValueError("model_id must have 'provider:id' format (e.g. 'polyhaven:Camera_01'). Call search_3d_models first.")
    provider, raw_id = model_id.split(":", 1)
    provider = provider.strip().lower()
    raw_id = raw_id.strip()
    if provider == "polyhaven":
        title, lic, glb = await _download_polyhaven_glb(raw_id)
        return provider, title, lic, glb
    if provider == "sketchfab":
        title, lic, glb = await _download_sketchfab_glb(raw_id)
        return provider, title, lic, glb
    if provider == "polypizza":
        title, lic, glb = await _download_polypizza_glb(raw_id)
        return provider, title, lic, glb
    raise ValueError(f"Unsupported 3D model provider {provider!r}.")
