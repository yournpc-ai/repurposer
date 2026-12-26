"""Unit tests for 3D model search/GLB packing, model_3d snapshot pipeline, and TSL/3D L2 contract."""

from __future__ import annotations

import json
import struct
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.chat.creative_review import production_error
from app.chat.editor import EDITOR_NAMES, Search3DModelsArgs
from app.editing.sources import snapshot_accessible_in_project
from app.platform.editor_mcp_bridge import _build_editor_catalog
from app.tools.video.models3d import _expand_query_tokens, _score_polyhaven_item, pack_gltf_to_glb
from app.tools.video.programs import PROGRAM_STAGE_MEDIUM_CONTRACT, ProgramArgs


def test_search_3d_models_registered_and_pre_approval_allowed():
    assert "search_3d_models" in EDITOR_NAMES
    mcp_tools, _, _ = _build_editor_catalog()
    mcp_names = {t["name"] for t in mcp_tools}
    assert "rookie_search_3d_models" in mcp_names

    # Browse and import arg validation
    browse = Search3DModelsArgs(query="vintage camera")
    assert browse.query == "vintage camera"
    imp = Search3DModelsArgs(import_model_id="polyhaven:Camera_01")
    assert imp.import_model_id == "polyhaven:Camera_01"
    with pytest.raises(ValueError):
        Search3DModelsArgs()

    # Pre-approval allowed in creative_review (zero credits, shared asset layer)
    fake_turn = SimpleNamespace(
        creative_review=SimpleNamespace(status="pending"),
        text="make a product film",
        guard_statements=[],
        _video_base_ref=None,
    )
    assert production_error(fake_turn, "search_3d_models", browse) is None
    assert production_error(fake_turn, "search_3d_models", imp) is None


def test_pack_gltf_to_glb_embeds_buffers_and_textures():
    gltf = {
        "asset": {"version": "2.0"},
        "buffers": [{"uri": "mesh.bin", "byteLength": 12}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
        "images": [{"uri": "textures/albedo.jpg"}],
    }
    raw_bin = b"\x01\x02\x03" * 4
    fake_jpg = b"\xff\xd8\xff\xe0FAKEJPEGDATA"
    glb = pack_gltf_to_glb(gltf, {"mesh.bin": raw_bin, "textures/albedo.jpg": fake_jpg})

    magic, version, total_len = struct.unpack_from("<4sII", glb, 0)
    assert magic == b"glTF"
    assert version == 2
    assert total_len == len(glb)

    json_len, json_type = struct.unpack_from("<I4s", glb, 12)
    assert json_type == b"JSON"
    packed = json.loads(glb[20 : 20 + json_len].decode("utf-8"))
    assert "uri" not in packed["buffers"][0]
    assert "uri" not in packed["images"][0]
    assert packed["images"][0]["mimeType"] == "image/jpeg"
    img_bv = packed["bufferViews"][packed["images"][0]["bufferView"]]
    assert img_bv["byteLength"] == len(fake_jpg)

    bin_offset = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<I4s", glb, bin_offset)
    assert bin_type == b"BIN\x00"
    bin_data = glb[bin_offset + 8 : bin_offset + 8 + bin_len]
    assert bin_data[:12] == raw_bin
    assert bin_data[img_bv["byteOffset"] : img_bv["byteOffset"] + img_bv["byteLength"]] == fake_jpg


def test_bilingual_query_expansion_and_scoring():
    tokens = _expand_query_tokens("复古相机 camera")
    assert "camera" in tokens and "vintage" in tokens
    s1 = _score_polyhaven_item(
        "Camera_01",
        {"name": "Camera 01", "categories": ["props", "electronics"], "tags": ["vintage", "camera"]},
        tokens,
        "复古相机",
    )
    s2 = _score_polyhaven_item(
        "Barrel_01",
        {"name": "Barrel 01", "categories": ["industrial"], "tags": ["oil", "barrel"]},
        tokens,
        "复古相机",
    )
    assert s1 > s2 and s2 == 0.0


def test_snapshot_accessible_supports_model_3d_tuple_and_library_scope():
    owner = uuid4()
    proj_a = uuid4()
    proj_b = uuid4()
    snap = SimpleNamespace(
        owner_id=owner,
        asset_id=None,
        origin_project_id=proj_a,
        kind="model_3d",
        storage_key=f"{owner}/library/models3d/polyhaven_Camera_01/{'a' * 64}.glb",
        meta={},
        captured_at=datetime.now(UTC),
    )
    assert snapshot_accessible_in_project(snap, owner_id=owner, project_id=proj_a, kind=("image", "model_3d"))
    # Library 3D models are reusable across the owner's projects
    assert snapshot_accessible_in_project(snap, owner_id=owner, project_id=proj_b, kind=("image", "model_3d"))
    assert not snapshot_accessible_in_project(snap, owner_id=owner, project_id=proj_a, kind="image")


def test_program_stage_medium_contract_exposes_tsl_postprocessing_and_glb():
    for token in (
        "THREE_WEBGPU",
        "TSL",
        "getWebGPURenderer",
        "UnrealBloomPass",
        "RoundedBoxGeometry",
        "createStudioEnv",
        "warm_tungsten",
        "high_contrast_rim",
        "search_3d_models",
        "ctx.models",
    ):
        assert token in PROGRAM_STAGE_MEDIUM_CONTRACT, f"missing {token} in PROGRAM_STAGE_MEDIUM_CONTRACT"
    schema = json.dumps(ProgramArgs.model_json_schema())
    assert "three/tsl" in schema and "three/webgpu" in schema and "ctx.models" in schema
