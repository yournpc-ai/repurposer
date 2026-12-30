"""Explicit user restrictions shared by the editor and its prompt."""
import re


def _media_restriction(words: str) -> bool | None:
    if re.search(r"no new media|(?:do not|don't) generate (?:any )?new media|"
                 r"(?:不要|不用|禁止)(?:生成|新增)(?:任何)?(?:新)?素材", words, re.I):
        return True
    if re.search(r"generate (?:new )?media|(?:生成|新增)(?:新)?素材", words, re.I):
        return False
    return None


def media_generation_forbidden(text: str, *, statements=()) -> bool:
    """The most recent explicit media instruction wins."""
    for words in reversed(statements or [text]):
        restriction = _media_restriction(words)
        if restriction is not None:
            return restriction
    return False


_VOICE_FORBID_RE = re.compile(
    r"(?:不要|不用|不需要|禁止|无|不)(?:生成|合成|新增|创建|制作|使用|提供)?"
    r"(?!(?:[^，,、。！？；\n]{0,6}(?:只留|保留|仅用|只要|配乐|背景音乐|BGM)))"
    r"[^，,、。！？；\n]{0,8}(?:配音|旁白|语音)"
    r"|(?:do not|don't|without|no)\s+(?:(?!music|bgm|score)\w+\s+){0,3}(?:voiceover|voice|narration|speech)"
    r"|\bmusic_only\b",
    re.I,
)
_VOICE_ALLOW_RE = re.compile(
    r"(?:带|加|需要|生成|使用|只留|保留|纯|正常)(?:克制|克制的|英文|中文|中英|男声|女声){0,3}(?:配音|旁白|人声)|"
    r"(?:英文|中文)(?:男声|女声)?旁白|voiceover|with narration",
    re.I,
)
_LOCAL_VOICE_SCOPE_RE = re.compile(
    r"(?:第\s*\d|那段|这段|这一段|该段|某段|这一幕|那幕|此幕|留白|停顿|呼吸|真空|间隙|静默段|静默期|高潮段|转折处|开头|片头|结尾|片尾|\d+:\d+|\d+(?:\.\d+)?\s*秒)"
    r"|(?:\b(?:for|during|at)\s+\d|\b\d+:\d+\b|\b\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds)\b"
    r"|\b(?:pause|breath|vacuum|silent\s+(?:beat|pause|moment|curve|section|segment)|(?:that|this)\s+(?:beat|scene|section|segment|part|moment))\b)",
    re.I,
)
_GLOBAL_VOICE_SCOPE_RE = re.compile(
    r"(?:全片|整片|整支|全程|全部|整体|彻底)|\b(?:music_only|entire\s+(?:video|film)|whole\s+(?:video|film)|at\s+all)\b",
    re.I,
)


def voice_generation_forbidden(text: str, *, statements=()) -> bool:
    for words in reversed(statements or [text]):
        if _media_restriction(words) is True:
            return True
        clauses = [c.strip() for c in re.split(r"[，,。！？；\n]+", words) if c.strip()]
        has_global_forbid = False
        has_global_allow = False
        for clause in clauses:
            if _VOICE_FORBID_RE.search(clause):
                # Local silence/breath references (e.g. "保留第 0:37 那段 2.6 秒的无旁白曲线留白")
                # describe a single beat's vocal pocket, NOT a whole-film narration ban.
                if _GLOBAL_VOICE_SCOPE_RE.search(clause) or not _LOCAL_VOICE_SCOPE_RE.search(clause):
                    has_global_forbid = True
            elif _VOICE_ALLOW_RE.search(clause):
                has_global_allow = True
        if has_global_forbid and not has_global_allow:
            return True
        if has_global_allow and not has_global_forbid:
            return False
    return False
