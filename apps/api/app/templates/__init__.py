"""First-class CompositionTemplate domain (decoupled from Skill methodology packages)."""

from app.templates.service import (
    create_template_from_version,
    get_accessible_template,
    instantiate_template_record,
    list_accessible_templates,
    template_context_for_chat,
)

__all__ = [
    "create_template_from_version",
    "get_accessible_template",
    "instantiate_template_record",
    "list_accessible_templates",
    "template_context_for_chat",
]
