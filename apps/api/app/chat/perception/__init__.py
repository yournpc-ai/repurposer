"""The chat loop's perception family (ADR-077 判词②, T2b) — the read tools.

世界的读法 vs 世界的改法: this registry is the READ half of the chat edge
agent's tool set (``app/tools/``'s TOOL_REGISTRY owns the WRITES the run
birthplace compiles). A read tool is how the agent LOOKS at the world
before closing a turn — read-before-write is the relative-revision and
recommendation journeys' functional premise (JOURNEYS 旅程三), not
experience sugar.

Registry discipline (same law as TOOL_REGISTRY): a static dict deployed
with the code — never a plugin system. Each entry carries exactly:

- ``name`` — the model-facing call name (a ``get_*``/``list_*``/``search_*``
  verb phrase; the pure consistency suite gates the prefix law and every
  prompt mention against membership here);
- ``description`` — model-facing, terse (注册表条目扰动 = prompt 扰动):
  WHEN to call it, in one sentence;
- ``params_model`` — the call's JSON schema (package-local, ``executes.py``;
  None = a zero-arg read);
- ``execute`` — the read itself (``executes.py``; 只读纪律 — no write
  functions exist there);
- ``activity_key`` — the 碎碎念 copy key for the SSE ``inspecting`` phase
  frame (i18n key, resolved client-side; the tool NAME never reaches the
  user face — 简报 §3 禁令).

The loop-facing projection is ``perception_chat_tools`` (each entry becomes
a non-terminal ``ChatTool``); the turn runners dispatch reads through
``run_perception_tool`` (one branch in their execute seats).
"""

from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel

from app.agents.tool_loop import ChatTool, ToolObservation, ToolPresentation
from app.chat.perception import executes
from app.chat.perception.executes import (
    ReadWebPageParams,
    SearchMusicParams,
    SearchVisualLooksParams,
    SearchVoicesParams,
    SearchWebParams,
)
from app.models.schemas import GetVideoVersionParams


@dataclass(frozen=True)
class PerceptionTool:
    """One registered read tool (name + params schema + execute + 碎碎念
    文案键 — the registry discipline, nothing else)."""

    name: str
    description: str
    params_model: type[BaseModel] | None
    execute: Any  # (db, project, params) -> str — the observation text
    activity_key: str  # i18n key for the inspecting phase frame
    # consult-first 律 (world seats): a fetch-capable tool declares the
    # world seat it consults BEFORE any network fetch — the seat names a
    # function in app/tools/world.py (the pure suite gates the reference).
    # None = no stored world fact exists for this read (ephemeral by
    # nature, e.g. web search). A NEW fetch-capable tool without a seat
    # declaration is the repeat-fetch bug class reborn — declare one.
    seat: str | None = None
    # ADR-109: interim_prose 资格已通用化——任何非终态调用前的散文都走
    # interim_prose 座位（app/agents/tool_loop.py），注册表不再携带资格字段。


PERCEPTION_TOOLS: dict[str, PerceptionTool] = {
    entry.name: entry
    for entry in [
        PerceptionTool(
            name="search_visual_looks",
            description=(
                "按视觉气质、明暗极性（polarity）或媒介（medium）检索平台开放策展视觉参考库（零积分、跨全色轮，仅作灵感锚点而非封闭画风菜单）。"
                "返回每个 Look 的 look_id 与可跨镜稳定复现的结构化 L1/L2 视觉配方（色板 hex、字体/字幕预设、color_grade/post_process 光学参数、材质构图与动效阻尼）。"
                "用于在 ask_user 的独立 input_kind='look' 视觉世界题中附 look_ref={id: look_id} 展示 2–3 张带图样卡（同题必须平等保留无 look_ref 的「由导演为你原创全新视觉世界」项；不贴合题材时直接走原创），选定后将 look_id 贯通至 render_style_frames 与 DirectorLedger。"
            ),
            params_model=SearchVisualLooksParams,
            execute=executes.search_visual_looks,
            activity_key="chat.inspecting.looks",
        ),
        PerceptionTool(
            name="search_music",
            description=(
                "按声学配器、情绪、能量、BPM 区间、texture_family 与 voice_friendly 检索永久纯器乐曲库（含平台策展曲与用户自有曲目），自动降权近期其他工程用过的曲目。返回可复用的 music_id、voice_friendly、4-Stem 分轨状态与段落 sections，可直接传给 insert_audio / arrange_music，或在 ask_user 的独立 input_kind='music'（slot='music'）项中附 audio_ref={kind:'music', id:music_id} 供波形试听（严禁混入普通 choice 题）。"
            ),
            params_model=SearchMusicParams,
            execute=executes.search_music,
            activity_key="chat.inspecting.music",
        ),
        PerceptionTool(
            name="search_voices",
            description=(
                "按性别、语速与纯声线质感检索永久音色样本库（所有平台音色均走自托管 Qwen3-TTS-1.7B，声学质感与语种完全解耦、中/英/日/韩/欧多语种通用，按声音听感自由跨题材搭配；优先展示用户自有复刻声纹）。配音前先调用以优先复用已有 voice_id；需要用户试听比较时放在 ask_user 的独立 input_kind='voice'（slot='voice_requirements'）项中附 audio_ref={kind:'voice', id:voice_id, language:'zh'|'en'}（自动按目标语言播放同母带实录试听，严禁混入普通 choice 题），并保留「无旁白」等动作项；没有合适音色可先提声音方向，获准制作或明确单项委托后再设计音色。"
            ),
            params_model=SearchVoicesParams,
            execute=executes.search_voices,
            activity_key="chat.inspecting.voices",
        ),
        PerceptionTool(
            name="read_web_page",
            description=(
                "Lightweight read-only inspection of any public web page (from search_web, user messages, or discovered site_routes): "
                "returns clean Markdown text, and optionally set visual=true to attach one quick viewport JPEG so you can check layout, "
                "palette, charts, or content before deciding what matters. Never creates project assets or timeline footage — if a page's "
                "visuals, logos, or native media are needed in the film, freeze that URL via prepare_video_materials (and use capture_web "
                "for transparent cutouts or 60fps interactive recordings)."
            ),
            params_model=ReadWebPageParams,
            execute=executes.read_web_page,
            activity_key="chat.inspecting.webPage",
            seat="page_reading_for_url",
        ),
        PerceptionTool(
            name="search_web",
            description=(
                "Search the live web (via the selected search engine: MiniMax Search or DeepSeek Search) and return ranked titles, "
                "URLs, and clean snippets. Strictly read-only — never creates project assets. Use freely whenever real-world facts, "
                "recent launches, community reputation, benchmarks, brand/audience context, or visual references can sharpen the film "
                "(even when the user already supplied an official website URL). Follow promising URLs with read_web_page or prepare_video_materials."
            ),
            params_model=SearchWebParams,
            execute=executes.search_web,
            activity_key="chat.inspecting.webSearch",
        ),
    ]
}


def perception_chat_tools(*names: str) -> list[ChatTool]:
    """Project registry entries into the loop's tool form — non-terminal by
    construction (终态工具一调即停 covers the terminal tools; a read never
    ends a turn). Unknown names raise at declaration time (startup), never
    mid-turn."""
    tools: list[ChatTool] = []
    for name in names:
        entry = PERCEPTION_TOOLS[name]
        tools.append(
            ChatTool(
                name=entry.name,
                description=entry.description,
                params_model=entry.params_model,
                terminal=False,
                batchable=True,

                presentation=ToolPresentation(kind="read", active_key=entry.activity_key),
            )
        )
    return tools


async def run_perception_tool(
    db,
    project,
    name: str,
    params,
) -> ToolObservation:
    """The turn runners' read dispatch seat: the project scopes the read
    (tenant law — a read never crosses the turn's project); a project-less
    turn (defensive shape) reads as an honest empty observation."""
    if project is None:
        return ToolObservation(
            "No project context is loaded — there is nothing to read."
        )
    entry = PERCEPTION_TOOLS[name]  # membership was gated by the caller
    text = await entry.execute(db, project, params)
    if isinstance(text, ToolObservation):
        return text
    if name == "read_web_page" and isinstance(params, ReadWebPageParams):
        from app.tools.project_context import page_context_key
        from app.tools.world import page_reading_for_url
        page = await page_reading_for_url(db, project.id, params.url)
        body = text.partition("\n\n")[2]
        if page is not None and page.text and page.text == body:
            return ToolObservation(text=text, context_lifetime="project", context_keys=(
                page_context_key(project.id, page.url, page.text),
            ))
    return ToolObservation(text=text)


__all__ = [
    "PERCEPTION_TOOLS",
    "PerceptionTool",
    "perception_chat_tools",
    "run_perception_tool",
]
