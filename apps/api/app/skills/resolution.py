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

# Only packs with a real timeline editor consumer are selectable video Skills.
# The broader instruction-pack registry also contains writers and other crafts.
_BUILTIN_VIDEO_CAPABILITIES = {
    "feed-talking-head": ("timed_captions", "extract_subject"),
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
}

# Managed external CLI packs (like Shotcraft promo-video) are only activated on
# explicit user selection via `/promo-video`, never auto-discovered in free chat.
_EXPLICIT_ONLY_BUILTIN_SKILLS = frozenset({"promo-video"})

# Internal craft reference skills: hidden from user-facing picker, visible in LLM
# available_skills, and co-loadable alongside any user-selected video Skill.
INTERNAL_CRAFT_SKILLS = frozenset({"data-visualization-craft"})

class SkillResolutionError(ValueError):
    """An explicit reference is unknown, foreign, stale or undeclared."""


def get_builtin_skill_option(skill_id: str, *, version: str | None = None) -> SkillOption:
    from app.config import settings
    from app.skills.package_reader import SkillPackageError, open_builtin_skill_package

    capabilities = _BUILTIN_VIDEO_CAPABILITIES.get(skill_id)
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
    if skill_id in INTERNAL_CRAFT_SKILLS:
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
    if skill_id in _EXPLICIT_ONLY_BUILTIN_SKILLS:
        raise SkillResolutionError("This method requires an explicit selection")
    if skill_id in _BUILTIN_VIDEO_CAPABILITIES:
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
        for skill_id in sorted(_BUILTIN_VIDEO_CAPABILITIES)
        if (skill_id in SKILL_REGISTRY or skill_id in settings.managed_skill_versions)
        and not (methods_only and skill_id in _EXPLICIT_ONLY_BUILTIN_SKILLS)
        and not (not methods_only and skill_id in INTERNAL_CRAFT_SKILLS)
    ]
    if methods_only:
        rows = (await db.execute(_latest_methods(owner_id).limit(16 - len(options)))).all()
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
