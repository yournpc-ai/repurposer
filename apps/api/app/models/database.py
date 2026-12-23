"""Database setup."""

from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from alembic.config import Config as AlembicConfig
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import declarative_base

from app.config import settings

Base = declarative_base()

engine = create_async_engine(
    settings.database_url,
    echo=False,
    future=True,
    # Dead-connection detection at checkout: the 2026-10-19 incident window
    # showed asyncpg `InterfaceError: connection is closed` surfacing on
    # unrelated requests — stale pooled connections served as healthy.
    # pre_ping runs a cheap liveness probe at checkout and transparently
    # recycles dead connections. `pool_recycle` is deliberately NOT set: it
    # only helps against a fixed server-side idle TTL, and no such TTL is
    # evidenced in this deployment — a guessed value would churn healthy
    # connections without addressing the observed failure mode.
    pool_pre_ping=True,
    # Support 4-6+ concurrent long-lived chat turns + MCP tool callbacks + sidebar refreshes
    # without stalling on SQLAlchemy's default 5+10 connection ceiling.
    pool_size=20,
    max_overflow=30,
    pool_timeout=30,
)

AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def require_current_schema() -> None:
    """API and Worker startup only read the installed revision."""
    expected = ScriptDirectory.from_config(AlembicConfig("alembic.ini")).get_current_head()
    async with engine.connect() as connection:
        actual = await connection.run_sync(lambda conn: MigrationContext.configure(conn).get_current_revision())
    if actual != expected:
        raise RuntimeError(
            f"Database revision {actual!r} differs from {expected!r}. "
            "Verify the target database, then run alembic upgrade head explicitly."
        )
