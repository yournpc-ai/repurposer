#!/usr/bin/env python3
"""Export a fixed, owner-scoped composition to a portable numbered template."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID


def write_bundle(destination, result, files):
    for name, data in files.items():
        path = destination / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    documents = [
        ("demo_video_spec.json", result["demo_video_spec"]),
        ("blueprint.json", result["blueprint"]),
    ]
    if result["blueprint"].get("template_composition") == "template_composition.json":
        documents.append(("template_composition.json", result["template_composition"]))
    for name, document in documents:
        (destination / name).write_text(
            json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )


def render_mp4(destination, spec, files, render_url):
    import httpx
    from render_slot_preview import _start_static_server

    from app.config import settings

    def serve_urls(value):
        if isinstance(value, list):
            return [serve_urls(item) for item in value]
        if isinstance(value, dict):
            return {
                key: f"{origin}/{item}" if key == "url" and item in files else serve_urls(item)
                for key, item in value.items()
            }
        return value

    server, origin = _start_static_server(destination)
    try:
        endpoint = render_url.removesuffix("/").removesuffix("/render") + "/render-mp4"
        with httpx.Client(timeout=settings.render_timeout_seconds, trust_env=False) as client:
            with client.stream("POST", endpoint, json={"spec": serve_urls(spec)}) as response:
                if response.is_error:
                    raise ValueError(
                        f"Render HTTP {response.status_code}: {response.read()[:2048].decode(errors='replace')}"
                    )
                with (destination / "demo.mp4").open("wb") as video:
                    for chunk in response.iter_bytes():
                        video.write(chunk)
    finally:
        server.shutdown()
        server.server_close()


async def export(args):
    from app.config import settings
    from app.models.database import AsyncSessionLocal
    from app.skills.templatize import run_templatize

    destination = args.out_dir.resolve()
    if destination.exists() and (not destination.is_dir() or any(destination.iterdir())):
        raise ValueError(f"Choose a new or empty output directory: {destination}")
    async with AsyncSessionLocal() as db:
        result, files = await run_templatize(
            db,
            owner_id=args.owner_id,
            composition_version_id=args.composition_version_id,
            publish_ready_check=True,
            save=False,
            resolve_asset_urls=False,
        )

    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".templatize-", dir=destination.parent) as tmp:
        bundle = Path(tmp) / "bundle"
        bundle.mkdir()
        write_bundle(bundle, result, files)
        if args.render:
            render_mp4(
                bundle, result["demo_video_spec"], files, args.render_url or settings.render_url
            )
        bundle.rename(destination)
    print(
        json.dumps(
            {
                "output": str(destination),
                "public_eligible": result["public_eligible"],
                "blocking_issues": result["blocking_issues"],
                "slots": len(result["blueprint"]["slots"]),
            },
            ensure_ascii=False,
        )
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--composition-version-id", type=UUID, required=True)
    parser.add_argument("--owner-id", type=UUID, required=True, help="Composition owner UUID")
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument(
        "--render",
        action="store_true",
        help="Also export demo.mp4 using a running local Render service",
    )
    parser.add_argument(
        "--render-url", help="Local Render service URL (defaults to configured RENDER_URL)"
    )
    args = parser.parse_args()

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import httpx
    from fastapi import HTTPException

    try:
        asyncio.run(export(args))
    except HTTPException as exc:
        parser.exit(
            1,
            json.dumps({"status": exc.status_code, "detail": exc.detail}, ensure_ascii=False)
            + "\n",
        )
    except (ValueError, OSError, httpx.HTTPError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
