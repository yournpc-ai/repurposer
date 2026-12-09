"""Unit tests for personal API keys, public agent SKILL.md, and MCP protocol helpers."""

import pytest
from fastapi import HTTPException

from app.platform.api_keys import (
    API_KEY_PREFIX,
    _MCP_TOOLS,
    _require_session_auth,
    generate_api_key,
    hash_api_key,
    render_public_skill_markdown,
)


def test_generate_api_key_format_and_hash():
    plaintext, prefix, digest = generate_api_key()
    assert plaintext.startswith(API_KEY_PREFIX)
    assert len(plaintext) == len(API_KEY_PREFIX) + 32
    assert prefix == plaintext[:16]
    assert len(digest) == 64
    assert digest == hash_api_key(plaintext)
    other, _, other_digest = generate_api_key()
    assert plaintext != other
    assert digest != other_digest


def test_require_session_auth_blocks_api_key_management_with_api_key():
    _require_session_auth(None)
    _require_session_auth("Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig")
    plaintext, _, _ = generate_api_key()
    with pytest.raises(HTTPException) as exc_info:
        _require_session_auth(f"Bearer {plaintext}")
    assert exc_info.value.status_code == 403


def test_render_public_skill_markdown_contains_endpoints():
    md = render_public_skill_markdown("https://api.example.com", "https://app.example.com")
    assert "name: rookie-video-editor" in md
    assert "https://api.example.com/api/v1/mcp" in md
    assert "https://api.example.com/api/v1/chat" in md
    assert "https://app.example.com/projects/<project_id>" in md
    assert "Authorization: Bearer $ROOKIE_API_KEY" in md


def test_mcp_tools_catalog_well_formed():
    names = {tool["name"] for tool in _MCP_TOOLS}
    assert {
        "rookie_get_wallet",
        "rookie_list_projects",
        "rookie_create_project",
        "rookie_create_upload_url",
        "rookie_register_uploaded_asset",
        "rookie_list_assets",
        "rookie_send_instruction",
        "rookie_list_outputs",
    } <= names
    for tool in _MCP_TOOLS:
        assert tool["description"].strip()
        assert tool["inputSchema"]["type"] == "object"
