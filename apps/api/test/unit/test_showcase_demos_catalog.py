from app.catalog.showcase import CATEGORY_FOR_SECTION, DEFAULT_SHOWCASE_DEMOS, SECTION_ALIASES, SHOWCASE_SECTIONS, showcase_seed_row


def test_gallery_categories_and_localized_prompts():
    assert ["discover", *SHOWCASE_SECTIONS] == [
        "discover", "holiday", "product-promo", "visual-craft", "ads-creator", "explainers", "vlog",
    ]
    populated = {CATEGORY_FOR_SECTION[SECTION_ALIASES.get(row["section"], row["section"])] for row in DEFAULT_SHOWCASE_DEMOS}
    assert populated <= set(SHOWCASE_SECTIONS)
    assert {"product-promo", "visual-craft", "explainers", "vlog"} <= populated
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["festive"]] == "holiday"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["opinion-talking-head"]] == "ads-creator"
    assert CATEGORY_FOR_SECTION["visual-talks"] == "ads-creator"
    for original in DEFAULT_SHOWCASE_DEMOS:
        row = showcase_seed_row(original)
        assert row["style_tag"] and row["style_tag_zh"]
        assert row["template_reference"] is None
        for key, ending in (("prompt", " "), ("prompt_zh", "：")):
            prompt = row[key]
            assert prompt == original[key]
            assert prompt.strip() and prompt.endswith(ending)
            assert prompt.splitlines() == [prompt]
            assert "[" not in prompt and "]" not in prompt
