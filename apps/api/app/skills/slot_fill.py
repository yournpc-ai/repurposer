"""Bind Home form values to the same numbered slots used by the preview."""
from __future__ import annotations

from PIL import UnidentifiedImageError
from sqlalchemy import select

from app.editing.schemas import validate_motion_block_props
from app.models.schemas import TemplateImageSlot, TemplateTextSlot
from app.models.tables import Asset, UserSkill
from app.skills.blueprint import BlueprintActSlotInput, InstantiateSkillBlueprintArgs, load_blueprint_from_skill_version
from app.skills.slot_preview import plan_blueprint_slots
from app.tools.video.preparation import snapshot_image_asset


def _bind_text(props, layout, slot, field):
    key, _, index_tail = slot.slot_key.partition("[")
    needs_value = slot.value_kind is not None
    if not isinstance(field, TemplateTextSlot) or needs_value != (field.value is not None):
        raise ValueError(f"{slot.code}: invalid text fields")
    if not index_tail:
        props[key] = {"title": field.text} if key == "result_card" else field.text
        return
    index = int(index_tail.partition("]")[0])
    item_layout = layout[key][index]
    if isinstance(item_layout, str):
        item = field.text
    else:
        # Carry only structural fields from the preview, never its example copy or figures.
        item = {k: v for k, v in item_layout.items() if k in {
            "role", "icon", "resource_index", "x", "y", "width", "height", "start_s", "end_s",
        }}
        if slot.kind == "metric":
            item.update(label=field.text, value=field.value)
        elif slot.kind == "chart_point":
            item.update(label=field.text, value=float(field.value))
        elif key == "cards":
            item.update(title=field.text, detail=field.value)
        else:
            label_field = next(k for k in ("text", "title", "label") if k in item_layout)
            item[label_field] = field.text
    props.setdefault(key, []).append(item)


async def bind_template_slots(db, version, values, *, owner_id, project_id):
    bp = load_blueprint_from_skill_version(version)
    plan = list(plan_blueprint_slots(bp))
    if values.keys() != {slot.code for _, _, slots in plan for slot in slots}:
        raise ValueError("Slot numbers must match the selected template")
    acts = []
    snapshot_ids = {}
    for act, layout, slots in plan:
        props = {k: layout[k] for k in ("cursor", "target_x", "target_y", "chart_type") if k in layout}
        resources = []
        for slot in slots:
            field = values.get(slot.code)
            if slot.kind != "image":
                _bind_text(props, layout, slot, field)
                continue
            if not isinstance(field, TemplateImageSlot):
                raise ValueError(f"{slot.code}: an uploaded image is required")
            if field.asset_id not in snapshot_ids:
                asset = await db.scalar(select(Asset).where(
                    Asset.id == field.asset_id, Asset.user_id == owner_id,
                    Asset.project_id == project_id, Asset.type == "image",
                ))
                if asset is None:
                    raise ValueError(f"{slot.code}: image unavailable in this project")
                try:
                    snapshot = await snapshot_image_asset(db, asset, owner_id=owner_id)
                except UnidentifiedImageError as exc:
                    raise ValueError(f"{slot.code}: upload a PNG, JPEG or WebP image") from exc
                snapshot_ids[field.asset_id] = snapshot.id
            resources.append(snapshot_ids[field.asset_id])
        validate_motion_block_props(act.block_id, act.bind_props(props))
        acts.append(BlueprintActSlotInput(act_id=act.act_id, props=props, resources=resources))
    skill = await db.get(UserSkill, version.skill_id)
    return InstantiateSkillBlueprintArgs(skill_version_id=version.id, name=skill.name, acts=acts)
