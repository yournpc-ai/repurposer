"""Resolve pinned picker references and owner-scoped production methods for Chat."""
from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.schemas import (
    BuiltInSkillReference,
    ExternalSkillReference,
    SkillOption,
    SkillReference,
)
from app.models.tables import SkillVersion, UserSkill
from app.skills import SKILL_REGISTRY, SkillValidationError, _parse_skill_md
from app.skills.store import get_skill_version
from app.skills.templatize import COMPOSITION_TEMPLATE_CAPABILITY

# Legacy capability map retained for backwards compatibility with older SKILL.md
# packs that predate frontmatter ``metadata.visibility`` / ``metadata.capabilities``.
# New built-in skills should declare ``metadata.visibility`` (``internal`` | ``public``
# | ``explicit_only``) directly in ``app/skills/<skill-id>/SKILL.md`` instead of editing
# this file.
_BUILTIN_VIDEO_CAPABILITIES = {
    "pro-interview-cut": ("narration_alignment", "inspect_clip", "mixed_real_video"),
    "story-talking-head": ("mixed_real_video", "generate_video"),
    "vox-editorial-explainer": ("narration_alignment", "insert_shape"),
    "paper-collage-explainer": ("native_motion_graphics", "extract_subject", "insert_shape"),
    "kinetic-typography": ("edit_text", "beat_led_typography"),
    "minimalist-product-ad": ("website_capture", "generate_video"),
    "beat-vlog": ("mixed_real_video", "audio_profile"),
    "reference-recreator": ("probe_reference_video",),
    "promo-video": (
        "website_capture",
        "mixed_real_media",
        "native_motion_graphics",
        "progressive_skill_package",
    ),
    "data-visualization-craft": ("native_motion_graphics", "insert_shape"),
    "kinetic-typography-craft": ("native_motion_graphics", "edit_text", "beat_led_typography"),
    "feed-and-talking-head-craft": ("timed_captions", "extract_subject", "mixed_real_video", "insert_shape"),
    "christmas-cinema": ("native_motion_graphics", "edit_text", "beat_led_typography", "audio_profile"),
}

# Managed external CLI packs (like Shotcraft promo-video) are only activated on
# explicit user selection via `/promo-video`, never auto-discovered in free chat.
_EXPLICIT_ONLY_BUILTIN_SKILLS = frozenset({"promo-video"})

# Legacy internal craft allowlist (superseded by ``metadata.visibility: internal`` in SKILL.md).
_LEGACY_INTERNAL_CRAFT_SKILLS = frozenset({
    "data-visualization-craft",
    "kinetic-typography-craft",
    "feed-and-talking-head-craft",
    "christmas-cinema",
})

_VALID_VISIBILITIES = frozenset({"public", "internal", "explicit_only"})
_DEFAULT_DECLARED_CAPABILITIES = ("native_motion_graphics",)
_MAX_USER_DISCOVERED_METHODS = 12


def _builtin_visibility(skill_id: str) -> str | None:
    """Resolve visibility from SKILL.md ``metadata.visibility``, falling back to legacy sets."""
    pack = SKILL_REGISTRY.get(skill_id)
    if pack is not None:
        declared = pack.metadata.get("visibility")
        if isinstance(declared, str) and declared in _VALID_VISIBILITIES:
            return declared
    if skill_id in _LEGACY_INTERNAL_CRAFT_SKILLS:
        return "internal"
    if skill_id in _EXPLICIT_ONLY_BUILTIN_SKILLS:
        return "explicit_only"
    if skill_id in _BUILTIN_VIDEO_CAPABILITIES:
        return "public"
    return None


def _builtin_capabilities(skill_id: str) -> tuple[str, ...] | None:
    """Resolve declared capabilities from SKILL.md frontmatter or legacy capability map."""
    pack = SKILL_REGISTRY.get(skill_id)
    if pack is not None:
        raw_caps = pack.metadata.get("capabilities")
        if isinstance(raw_caps, (list, tuple)):
            caps = tuple(str(c).strip() for c in raw_caps if isinstance(c, str) and str(c).strip())
            if caps:
                return caps
    legacy = _BUILTIN_VIDEO_CAPABILITIES.get(skill_id)
    if legacy:
        return legacy
    if _builtin_visibility(skill_id) is not None:
        return _DEFAULT_DECLARED_CAPABILITIES
    return None


def is_internal_craft_skill(skill_id: str) -> bool:
    """Internal craft reference skills: hidden from user picker, co-loadable by LLM."""
    return _builtin_visibility(skill_id) == "internal"


def _is_explicit_only_skill(skill_id: str) -> bool:
    return _builtin_visibility(skill_id) == "explicit_only"


def _builtin_skill_ids() -> list[str]:
    candidates = set(_BUILTIN_VIDEO_CAPABILITIES) | {
        sid for sid in SKILL_REGISTRY if _builtin_visibility(sid) is not None
    }
    return sorted(candidates)


# Backwards-compatible snapshot exported for callers/tests inspecting internal craft IDs.
INTERNAL_CRAFT_SKILLS = frozenset(
    sid for sid in (set(_LEGACY_INTERNAL_CRAFT_SKILLS) | set(SKILL_REGISTRY))
    if is_internal_craft_skill(sid)
)

class SkillResolutionError(ValueError):
    """An explicit reference is unknown, foreign, stale or undeclared."""


def get_builtin_skill_option(skill_id: str, *, version: str | None = None) -> SkillOption:
    from app.config import settings
    from app.skills.package_reader import SkillPackageError, open_builtin_skill_package

    capabilities = _builtin_capabilities(skill_id)
    pack = SKILL_REGISTRY.get(skill_id)
    active_version = settings.managed_skill_versions.get(skill_id)
    if capabilities and active_version:
        version = version or active_version
        try:
            manifest = open_builtin_skill_package(skill_id, version).root_manifest
            pack = _parse_skill_md(manifest, require_directory_name=False)
        except (SkillPackageError, SkillValidationError) as exc:
            raise SkillResolutionError(f"Installed Skill {skill_id} is unavailable: {exc}") from exc
    if not capabilities or pack is None:
        raise SkillResolutionError("Skill is unavailable")
    if not active_version:
        declared = str(pack.metadata.get("version") or "")
        if version is not None and version != declared:
            raise SkillResolutionError("Built-in Skill version is unavailable")
        version = declared
    if not version:
        raise SkillResolutionError("Skill has no declared design capability")
    return SkillOption(
        reference=BuiltInSkillReference(kind="builtin", skill_id=skill_id, version=version),
        skill_id=skill_id,
        name=pack.name,
        description=pack.description,
        prompt_placeholder=pack.metadata.get("prompt_placeholder"),
        capabilities=list(capabilities),
    )


def _external_option(skill: UserSkill, version: SkillVersion) -> SkillOption:

    capabilities = [
        str(item)
        for item in ((version.capability_report or {}).get("supported") or [])
        if isinstance(item, str) and item
    ]
    resolved_caps = capabilities or ["progressive_skill_package"]
    return SkillOption(
        reference=ExternalSkillReference(kind="external", skill_version_id=version.id),
        skill_id=str(skill.id),
        name=skill.name,
        description=skill.description,
        capabilities=resolved_caps,
        version_number=version.version,
    )


def _latest_methods(owner_id: UUID):
    latest = (
        select(SkillVersion.id, SkillVersion.skill_id, SkillVersion.version, SkillVersion.capability_report)
        .where(SkillVersion.owner_id == owner_id)
        .distinct(SkillVersion.skill_id)
        .order_by(SkillVersion.skill_id, SkillVersion.version.desc())
        .subquery()
    )
    return (
        select(UserSkill, latest.c.id.label("method_version_id"), latest.c.version)
        .join(latest, latest.c.skill_id == UserSkill.id)
        .where(UserSkill.owner_id == owner_id,
               ~latest.c.capability_report.contains({"supported": [COMPOSITION_TEMPLATE_CAPABILITY]}))
        .order_by(UserSkill.name)
    )


async def resolve_method(
    db: AsyncSession, *, owner_id: UUID, skill_id: str, binding: SkillReference | None = None,
) -> SkillOption:
    if is_internal_craft_skill(skill_id):
        return get_builtin_skill_option(skill_id)
    if isinstance(binding, ExternalSkillReference):
        version = await get_skill_version(db, owner_id=owner_id, skill_version_id=binding.skill_version_id)
        skill = await db.get(UserSkill, version.skill_id)
        if skill_id not in {str(version.id), str(skill.id), skill.name}:
            raise SkillResolutionError("Select the method bound to this opening")
        return _external_option(skill, version)
    if isinstance(binding, BuiltInSkillReference):
        if binding.skill_id != skill_id:
            raise SkillResolutionError("Select the method bound to this opening")
        return get_builtin_skill_option(skill_id, version=binding.version)
    if _is_explicit_only_skill(skill_id):
        raise SkillResolutionError("This method requires an explicit selection")
    if _builtin_capabilities(skill_id) is not None:
        return get_builtin_skill_option(skill_id)
    stmt = _latest_methods(owner_id)
    version_id = stmt.selected_columns.method_version_id
    lookup = UserSkill.name == skill_id
    try:
        identifier = UUID(skill_id)
    except ValueError:
        pass
    else:
        lookup = lookup | (UserSkill.id == identifier) | (version_id == identifier)
    row = (await db.execute(stmt.where(lookup))).first()
    if row is None:
        raise SkillResolutionError("Skill is unavailable")
    return _method_option(*row)


def _method_option(skill: UserSkill, version_id: UUID, version_number: int) -> SkillOption:
    return SkillOption(
        reference=ExternalSkillReference(kind="external", skill_version_id=version_id),
        skill_id=str(skill.id), name=skill.name, description=skill.description,
        capabilities=["progressive_skill_package"], version_number=version_number,
    )


async def list_available_skills(
    db: AsyncSession, *, owner_id: UUID, methods_only: bool = False
) -> list[SkillOption]:
    """Public picker projection; instructions/references never leave the DB."""
    from app.config import settings

    options = [
        get_builtin_skill_option(skill_id)
        for skill_id in _builtin_skill_ids()
        if (skill_id in SKILL_REGISTRY or skill_id in settings.managed_skill_versions)
        and not (methods_only and _is_explicit_only_skill(skill_id))
        and not (not methods_only and is_internal_craft_skill(skill_id))
    ]
    if methods_only:
        rows = (await db.execute(_latest_methods(owner_id).limit(_MAX_USER_DISCOVERED_METHODS))).all()
        return [*options, *(_method_option(*row) for row in rows)]

    rows = (
        await db.execute(
            select(UserSkill, SkillVersion)
            .join(SkillVersion, SkillVersion.skill_id == UserSkill.id)
            .where(UserSkill.owner_id == owner_id, SkillVersion.owner_id == owner_id)
            .order_by(UserSkill.name.asc(), SkillVersion.version.desc())
        )
    ).all()
    options.extend(_external_option(skill, version) for skill, version in rows)
    return options


async def resolve_chat_skill(
    db: AsyncSession,
    *,
    owner_id: UUID,
    reference: SkillReference | None,
) -> SkillReference | None:
    """Validate the immutable reference supplied by the picker."""
    if reference is None:
        return None
    if isinstance(reference, BuiltInSkillReference):
        option = get_builtin_skill_option(reference.skill_id, version=reference.version)
        if option.reference != reference:
            raise SkillResolutionError("built-in Skill version is unavailable")
        return option.reference
    version = await get_skill_version(
        db, owner_id=owner_id, skill_version_id=reference.skill_version_id
    )
    return ExternalSkillReference(kind="external", skill_version_id=version.id)
