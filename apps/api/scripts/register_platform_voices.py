"""Idempotently reconcile Rookie's curated multilingual platform voice library.

Delegates directly to ``app.pipeline.voices.seed_default_voices`` (which is also
invoked automatically on API startup and ``scripts/reset_db.py``).

Usage:
    PYTHONPATH=. uv run --directory apps/api python scripts/register_platform_voices.py
"""

from __future__ import annotations

import asyncio

from sqlalchemy import select

from app.models.database import AsyncSessionLocal
from app.models.tables import Voice
from app.pipeline.voices import seed_default_voices


async def main() -> None:
    async with AsyncSessionLocal() as db:
        created = await seed_default_voices(db)
        rows = (
            await db.execute(
                select(Voice)
                .where(Voice.scope == "platform", Voice.status == "curated")
                .order_by(Voice.created_at.asc())
            )
        ).scalars().all()
        for row in rows:
            langs = ",".join(row.languages or [])
            previews = list(((row.meta or {}).get("previews") or {}).keys())
            print(f"[PLATFORM] {row.id} | {row.name} | kind={row.source_kind} | langs={langs} | previews={previews}")
        print(f"\nDONE: created={len(created)}, total_platform_curated={len(rows)}")


if __name__ == "__main__":
    asyncio.run(main())
