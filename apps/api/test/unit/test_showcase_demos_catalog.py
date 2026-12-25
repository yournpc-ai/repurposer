from app.catalog.showcase import (
    CATEGORY_FOR_SECTION,
    DEFAULT_SHOWCASE_DEMOS,
    SECTION_ALIASES,
    SHOWCASE_SECTIONS,
    showcase_seed_row,
)


def test_gallery_categories_and_localized_prompts():
    assert ["discover", *SHOWCASE_SECTIONS] == [
        "discover",
        "creators",
        "product-ads",
        "motion-explainers",
    ]
    populated = {
        CATEGORY_FOR_SECTION[SECTION_ALIASES.get(row["section"], row["section"])]
        for row in DEFAULT_SHOWCASE_DEMOS
    }
    assert populated == {"creators", "product-ads", "motion-explainers"}
    assert "holiday" not in SHOWCASE_SECTIONS
    assert "vlog" not in SHOWCASE_SECTIONS
    # Legacy section aliases still resolve cleanly to the 3 flat content families.
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["visual-talks"]] == "creators"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["opinion-talking-head"]] == "creators"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["travel"]] == "creators"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["beat-launch"]] == "product-ads"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["performance-ads"]] == "product-ads"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["concepts"]] == "motion-explainers"
    assert CATEGORY_FOR_SECTION[SECTION_ALIASES["motion-design"]] == "motion-explainers"
    # No holiday slugs remain in default curated catalog.
    assert not any("holiday" in row["slug"] for row in DEFAULT_SHOWCASE_DEMOS)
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
