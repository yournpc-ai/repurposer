"""Director annotations and validated material for built-in preview clips."""

from app.tools.video.presets import MOTION_PREVIEW_CATALOG

BLOCKS = {
    "zoom_follows_click": (
        "点击推焦", "cursors", "precise", "medium", ("click", "whoosh_micro"),
        {"headline": "Look into the detail.", "callout_label": "Surface detail",
         "target_x": 0.68, "target_y": 0.58},
    ),
    "browser_url_load": (
        "浏览器载入", "interfaces", "editorial", "medium", ("type_soft_key", "nav_forward"),
        {"url_text": "forma.example/library", "headline": "Inside the collection.", "badge": "Library",
         "theme": "light", "backdrop_style": "editorial_studio"},
    ),
    "chat_demo": (
        "对话演示",
        "interfaces",
        "conversational",
        "medium",
        ("select_tick",),
        {
            "messages": [
                {"role": "user", "text": "Show my projects"},
                {"role": "assistant", "text": "Your workspace is ready."},
            ]
        },
    ),
    "kinetic_beat": (
        "节拍标题",
        "titles",
        "kinetic",
        "high",
        ("kinetic_thud",),
        {"headline": "Move with purpose"},
    ),
    "ui_montage": (
        "界面蒙太奇",
        "interfaces",
        "kinetic",
        "high",
        ("swoosh_cut",),
        {"layout_mode": "rapid_cut"},
    ),
    "code_terminal": (
        "代码终端",
        "code_terminal",
        "technical",
        "medium",
        ("select_tick",),
        MOTION_PREVIEW_CATALOG["code_terminal:typing_cli"],
    ),
    "logo_wall": (
        "标志墙",
        "logos_partners",
        "confident",
        "medium",
        ("velvet_pass",),
        MOTION_PREVIEW_CATALOG["logo_wall:marquee_strip"],
    ),
    "device_mockup": (
        "设备展示",
        "devices",
        "premium",
        "medium",
        ("whoosh",),
        {"layout": "split_focus", **MOTION_PREVIEW_CATALOG["device_mockup:split_focus"]},
    ),
    "flow_diagram": (
        "工作流程",
        "agents_flows",
        "precise",
        "medium",
        ("toggle_on",),
        {"nodes": [{"title": title} for title in ("Capture", "Review", "Publish")]},
    ),
    "split_compare": (
        "左右对比",
        "interfaces",
        "analytical",
        "medium",
        ("velvet_pass",),
        {
            "left_heading": "Manual",
            "right_heading": "Assisted",
            "left_items": [{"text": "Collect"}, {"text": "Sort"}],
            "right_items": [{"text": "Import"}, {"text": "Discover"}],
        },
    ),
    "step_timeline": (
        "步骤时间线",
        "agents_flows",
        "clear",
        "medium",
        ("select_tick",),
        {"steps": [{"title": title} for title in ("Outline", "Design", "Render")]},
    ),
    "bento_features": (
        "功能卡片",
        "galleries",
        "modern",
        "medium",
        ("soft_pop",),
        {
            "cards": [
                {"title": title, "detail": detail}
                for title, detail in (
                    ("Capture", "Import media"),
                    ("Edit", "Shape the story"),
                    ("Review", "Share the cut"),
                )
            ]
        },
    ),
    "data_chart": (
        "数据图表",
        "charts_numbers",
        "analytical",
        "medium",
        ("metric_chime",),
        {
            "title": "Weekly activity",
            "chart_type": "bar",
            "points": [{"label": k, "value": v} for k, v in (("Mon", 3), ("Tue", 6), ("Wed", 8))],
        },
    ),
    "quote_proof": (
        "引言见证",
        "testimonials",
        "reflective",
        "subtle",
        ("title_bloom",),
        {"quote": "Every detail counts.", "author": "Studio notes"},
    ),
    "statement_hook": (
        "开场主张",
        "titles",
        "bold",
        "high",
        ("impact",),
        {"headline": "Make the first second count."},
    ),
    "product_showcase": (
        "产品界面",
        "interfaces",
        "premium",
        "medium",
        ("click",),
        {"badge": "Workspace"},
    ),
    "metric_grid": (
        "指标网格",
        "charts_numbers",
        "precise",
        "medium",
        ("metric_chime",),
        {"items": [{"value": "12", "label": "Projects"}, {"value": "3", "label": "Teams"}]},
    ),
    "closing_cta": (
        "行动号召",
        "endings_cta",
        "confident",
        "medium",
        ("confirm_chime",),
        {"brand_name": "Studio", "tagline": "Start creating.", "cta_label": "Start free", "url_text": "rookie.ai"},
    ),
}

BLOCK_SUMMARIES = {
    "zoom_follows_click": "A click anchors a damped camera push into one region of a pinned product screen.",
    "browser_url_load": "A typed address and fine load indicator introduce a captured page in a brushed-metal frame.",
    "chat_demo": "Alternating messages reveal a real prompt, its work steps and a compact result.",
    "kinetic_beat": "Punchy typography hits, flips or scrolls on a short musical beat.",
    "ui_montage": "Pinned interface captures cut, fan out or cascade in quick succession.",
    "code_terminal": "Commands type into a framed terminal, with diff colors or a focused palette row.",
    "logo_wall": "Partner marks move in a continuous strip, a staggered grid or a single lockup.",
    "device_mockup": "A metal device catches the key light as the captured interface comes into focus.",
    "flow_diagram": "Connected nodes reveal the path of data or work between steps.",
    "split_compare": "Two columns contrast matched points, dimming superseded items.",
    "step_timeline": "A numbered sequence reveals the next step on cue.",
    "bento_features": "Feature cards settle into an asymmetric grid with one point of emphasis.",
    "data_chart": "Bars or a line reveal a measured trend, with a highlighted data point.",
    "quote_proof": "A quotation holds alongside its attributed speaker and source.",
    "statement_hook": "A short opening claim lands before its supporting line.",
    "product_showcase": "A captured interface fills a studio frame with timed cursor and callout cues.",
    "metric_grid": "Two to four metric cards settle in sequence and count up to their final values.",
    "closing_cta": "A brand lockup, final tagline and action close the sequence.",
}

TRANSITIONS = {
    "crossfade": (
        "叠化",
        "calm",
        "subtle",
        "Dissolve between adjacent shots",
        "Passage of time",
        "Hard beat cuts",
    ),
    "whip_pan": (
        "甩镜",
        "kinetic",
        "high",
        "Directional smear across the cut",
        "Action match",
        "Static interviews",
    ),
    "wipe_reveal": (
        "擦除揭示",
        "precise",
        "medium",
        "A moving edge reveals the next shot",
        "Compare two views",
        "Naturalistic dialogue",
    ),
    "zoom_through": (
        "穿越变焦",
        "bold",
        "high",
        "Push through the cut into a new scale",
        "Detail reveal",
        "Dense text",
    ),
    "iris_focus": (
        "光圈聚焦",
        "cinematic",
        "medium",
        "Iris contracts and opens on a focal point",
        "Change of subject",
        "Wide comparison grids",
    ),
}
