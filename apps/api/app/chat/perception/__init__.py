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
    GetWebPageParams,
    SearchMusicParams,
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
            name="search_music",
            description=(
                "按风格、情绪、标签、texture_family、voice_friendly 或关键词复用优先检索永久 Music 曲库（含平台与用户自有曲目），自动降权近期其他工程用过的曲目以提升多样性。返回可复用的 music_id（非 Asset ID）、texture_family、voice_friendly 和 sections，可直接传给 insert_audio 的 music_id + start_section/align_section_at，或在 ask_user 的独立 input_kind='music'（slot='music'）问题项中附 audio_ref={kind:'music', id:music_id} 供专属波形试听（严禁混入普通 choice 题）。客观批判审视默认曲库：若曲目贴合度不足，主动向用户说明差距并在同一 music 题内把「定制原创配乐（推荐）」设为 recommended_id（开工后调 generate_music 创作原创纯器乐，自动入库跨片复用）。"
            ),
            params_model=SearchMusicParams,
            execute=executes.search_music,
            activity_key="chat.inspecting.music",
        ),
        PerceptionTool(
            name="search_voices",
            description=(
                "按语言、风格预设、音色气质或关键词复用优先检索永久音色库（voices 表与已验证系统音色）。配音或设计新音色前先调用，优先复用已有 voice_id；需要用户试听比较时放在 ask_user 的独立 input_kind='voice'（slot='voice_requirements'）问题项中附 audio_ref={kind:'voice', id:voice_id}（严禁混入普通 choice 题），可并列「设计新音色」等非音频动作选项；没有合适音色可先提音色方向，获准制作或明确单项委托后才可设计音色。"
            ),
            params_model=SearchVoicesParams,
            execute=executes.search_voices,
            activity_key="chat.inspecting.voices",
        ),
        PerceptionTool(
            name="get_web_page",
            description=(
                "读取网页正文文案（纯文本、不截图也不建素材）。适用于阅读外链文章、参考文档或纯讨论问答；若该网址正是本片要拍摄的产品官网，直接用 prepare_video_materials 一步获取官网画面与正文，不必先调本工具。有已存记录则复用，除非用户说明网页有变化。读取为空时告知无法读取，不编造内容。"
            ),
            params_model=GetWebPageParams,
            execute=executes.get_web_page,
            activity_key="chat.inspecting.webPage",
            seat="page_reading_for_url",
        ),
        PerceptionTool(
            name="search_web",
            description=(
                "需要核实最新事实、查询特定发布社区的规则/视频硬规格，或用户明确要求调研某类近期视频编导趋势时，按主题搜索网页。"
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
    if name == "get_web_page" and isinstance(params, GetWebPageParams):
        from app.tools.project_context import page_context_key
        from app.tools.world import page_reading_for_url
        # A best-effort store write may have failed. In that case the result
        # remains turn-local and must not be folded into an absent resource.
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
