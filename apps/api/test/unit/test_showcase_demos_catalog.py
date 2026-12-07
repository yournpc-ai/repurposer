from app.catalog.showcase import CATEGORY_FOR_SECTION, DEFAULT_SHOWCASE_DEMOS, SECTION_ALIASES, SHOWCASE_SECTIONS, showcase_seed_row


def test_gallery_categories_and_published_briefs():
    assert ["discover", *SHOWCASE_SECTIONS] == ["discover", "vlog", "visual-craft", "product-promo", "explainers"]
    populated = {CATEGORY_FOR_SECTION[SECTION_ALIASES.get(row["section"], row["section"])] for row in DEFAULT_SHOWCASE_DEMOS}
    assert populated == set(SHOWCASE_SECTIONS)
    for original in DEFAULT_SHOWCASE_DEMOS:
        row = showcase_seed_row(original)
        assert row["style_tag"] and row["style_tag_zh"]
        assert row["template_reference"] is None
        for brief in (row["prompt"], row["prompt_zh"]):
            lines = [line for line in brief.splitlines() if line.strip()]
            assert lines
            if len(lines) >= 2:
                assert "[" in lines[0] and "[optional:" in lines[1]
