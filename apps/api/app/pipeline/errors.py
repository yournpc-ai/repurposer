"""User-facing failure descriptions for Chat, media providers and workers."""

USER_ERROR_LINES: dict[str, dict[str, str]] = {
    "provider_content_blocked": {
        "zh": "这个问题我无法回答。我可以帮你剪辑视频、加字幕、配乐或制作动态短片，有素材或想法随时发给我。",
        "en": ("I can't help with that topic. I can help you edit videos, add captions, score audio, "
               "or create motion graphics — share your footage or idea whenever you're ready."),
    },
    "provider_rate_limited": {
        "en": "The AI service is busy right now — please try again in a moment",
        "zh": "AI 服务正忙，请稍后重试",
    },
    "provider_quota_exhausted": {
        "en": "The AI service is out of quota — please try again later",
        "zh": "AI 服务额度已用完，请稍后再试",
    },
    "provider_unavailable": {
        "en": "The AI service is unavailable right now — please try again later",
        "zh": "AI 服务暂时不可用，请稍后重试",
    },
    "provider_unreachable": {
        "en": "Couldn't reach the AI service — please try again in a moment",
        "zh": "暂时连不上 AI 服务，请稍后重试",
    },
    "provider_image_outcome_unknown": {
        "en": (
            "The image request may have been processed, but its result is unconfirmed. "
            "No second request was sent and no image was delivered. Check AI service "
            "usage before explicitly regenerating."
        ),
        "zh": (
            "图片请求可能已执行，但结果未确认。系统未再次提交，也未交付图片；"
            "请核对 AI 服务用量后，再决定是否明确重新生成。"
        ),
    },
    "ai_unreadable": {
        # 第一人称认领 (2026-09-11 服务感): the two-strike schema rejection's
        # terminal line owns the failure instead of blaming "the AI" as a
        # third party — the assistant IS the speaker here.
        "en": "My answer came back unusable — that's on me, not you. Please try again.",
        "zh": "我给出的回答没法用——是我的问题，请再试一次",
    },
    "voice_response": {
        "en": "The voice provider returned an error",
        "zh": "配音服务商返回错误，请根据详情检查本次请求",
    },
    "voice_alignment": {
        "en": "Check the narration and subtitle timing",
        "zh": "请核对旁白原稿与字幕时间",
    },
    "voice_input": {
        "en": "Check the voice settings and narration",
        "zh": "请检查音色参数与旁白文本",
    },
    "voice_rate_limit": {
        "en": "Voice rate limit reached. Retry later.",
        "zh": "配音请求已触发限流，请稍后重试。",
    },
    "voice_quota": {
        "en": "Voice provider quota exhausted. Check the provider balance.",
        "zh": "配音服务商额度不足，请检查服务商账户余额。",
    },
    "voice_network": {
        "en": "Voice service connection failed or timed out. Check connectivity.",
        "zh": "连接配音服务超时或失败，请检查网络。",
    },
    "voice_configuration": {
        "en": "Check the voice provider credentials and permissions.",
        "zh": "请检查配音服务商凭据与访问权限。",
    },
    "narration_window_conflict": {
        "en": "This scene's narration is too long for its reviewed cut. The cut and text were not changed; shorten the narration before producing again.",
        "zh": "这一幕的旁白超过了已确认的镜头长度。镜头和文字均未改动；请缩短旁白后再制作。",
    },
    "narration_budget_exceeded": {
        "en": "This production needs more narration characters than its authorized quote. No extra synthesis was submitted; revise the narration or explicitly authorize a new production.",
        "zh": "本次制作需要的旁白字符数超出已授权报价。系统未提交额外合成；请修改旁白，或明确授权一次新的制作。",
    },
    "provider_narration_outcome_unknown": {
        "en": "The narration request may have been processed, but its result is unconfirmed. No second request was sent and no audio was delivered. Check voice-service usage before explicitly trying again.",
        "zh": "旁白请求可能已执行，但结果未确认。系统未再次提交，也未交付音频；请核对配音服务用量后，再决定是否明确重试。",
    },
    # A film narration line does not fit its scene even after the bounded
    # speed ladder — a design problem (the line is too long), never an
    # outage. The fix is a shorter line via the design beat.
    "storage_unavailable": {
        "en": "Saving the file failed — please try again",
        "zh": "文件保存失败，请重试",
    },
    "delivery_missing": {
        "en": "The task finished without all deliverable files",
        "zh": "任务未能交付全部可用文件",
    },
    "render_upload_failed": {
        "en": "Video generated, but upload failed — retry to upload it again",
        "zh": "视频已生成，但上传失败，请重试上传",
    },
    "render_upload": {
        "en": "Upload video",
        "zh": "上传视频",
    },
    "render_recovery_required": {
        "en": "The generated video is no longer available for upload-only recovery — render it again",
        "zh": "已生成的视频缓存已不可用，无法只重传——请重新渲染",
    },
    "render_failed": {
        "en": "Video rendering failed — please try again",
        "zh": "视频渲染失败，请重试",
    },
    # Not a failure: the terminal mirror line for a render DISCARDED as
    # superseded (a morph re-pended the row mid-render) — the running step
    # settles done with this summary (rendering._mirror_superseded_node).
    "render_superseded": {
        "en": "Replaced by a newer render",
        "zh": "已被新的渲染取代",
    },
    # Poison-pill terminals (R1 B4a): the attempt cap gave up — the honest
    # next step is the manual reset (reprocess / re-render), which restarts
    # the budget.
    "processing_gave_up": {
        "en": "This file couldn't be processed after several attempts — reprocess it to start fresh.",
        "zh": "这个文件多次处理都失败了——重新处理可以从头再来。",
    },
    "render_gave_up": {
        "en": "This clip couldn't be rendered after several attempts — queue the render again to start fresh.",
        "zh": "这条视频多次渲染都失败了——重新发起渲染可以从头再来。",
    },
    "step_failed": {
        "en": "This step hit an unexpected error",
        "zh": "这一步出了意外错误",
    },
    "audio_loudness_failed": {
        "en": "The audio was generated. Loudness and true peak could not be verified for playback.",
        "zh": "音频已生成。响度与真峰值校验失败，试听交付已暂停。",
    },

}


def user_line(key: str, ui_language: str = "en") -> str:
    """The localized user-facing line for ``key``. Unknown keys/locales fall
    back to the generic line in English."""
    lines = USER_ERROR_LINES.get(key) or USER_ERROR_LINES["step_failed"]
    lang = (ui_language or "en").lower().split("-")[0]
    return lines.get(lang) or lines["en"]


def user_error_line(exc: BaseException, ui_language: str = "en") -> str:
    """The localized user-facing line for ``exc``:

    1. ``user_key`` attr → the keyed localized line;
    2. **exact** ``ValueError`` → the authored message passes through (our
       deterministic raise sites speak human text — but pydantic's
       ``ValidationError`` IS a ValueError subclass whose str() is a
       technical dump, so the test is the exact type, never isinstance);
    3. a string ``detail`` attr (HTTPException — duck-typed to keep this
       module import-free) → the client-facing detail passes through;
    4. everything else (TypeError / SQLAlchemy / httpx innards) → the
       generic ``step_failed`` line.
    """
    key = getattr(exc, "user_key", None)
    if key in {"voice_alignment", "voice_input", "voice_response"}:
        return f"{user_line(key, ui_language)} · {str(exc)[:300]}"
    if key:
        return user_line(key, ui_language)
    if type(exc) is ValueError:
        return str(exc)[:500]
    detail = getattr(exc, "detail", None)
    if isinstance(detail, str) and detail:
        return detail[:500]
    return user_line("step_failed", ui_language)


__all__ = [
    "USER_ERROR_LINES",
    "user_line",
    "user_error_line",
]
