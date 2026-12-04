"""Chat turn settlement and imports — unit contracts."""
from __future__ import annotations

from uuid import UUID

import pytest

pytestmark = pytest.mark.unit


@pytest.mark.asyncio
async def test_no_progress_without_saved_version_does_not_claim_saved_history():
    from app.chat.service import _design_no_progress_text

    english = _design_no_progress_text("Make a promo", version_saved=False)
    chinese = _design_no_progress_text("制作宣传片", version_saved=False)
    assert "Previously saved" not in english
    assert "did not save a new storyboard" in english
    assert "此前保存" not in chinese
    assert "没有保存新的分镜" in chinese
    exported = _design_no_progress_text("导出", version_saved=False, exported=True)
    assert "MP4 已导出" in exported and "未完成交付" in exported


CANDIDATE_SET_ID = UUID("11111111-1111-1111-1111-111111111111")
