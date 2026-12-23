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


def voice_generation_forbidden(text: str, *, statements=()) -> bool:
    for words in reversed(statements or [text]):
        if _media_restriction(words) is True:
            return True
        if re.search(
            r"(?:不要|不用|不需要|禁止|无|不)(?:生成|合成|新增|创建|制作|使用|提供)?"
            r"(?!(?:[^，,、。！？；\n]{0,6}(?:只留|保留|仅用|只要|配乐|背景音乐|BGM)))"
            r"[^，,、。！？；\n]{0,8}(?:配音|旁白|语音)"
            r"|(?:do not|don't|without|no)\s+(?:(?!music|bgm|score)\w+\s+){0,3}(?:voiceover|voice|narration|speech)"
            r"|\bmusic_only\b",
            words,
            re.I,
        ):
            return True
        if re.search(
            r"(?:带|加|需要|生成|使用|只留|保留|纯)(?:英文|中文|中英)?(?:配音|旁白|人声)|"
            r"(?:英文|中文)旁白|voiceover|with narration",
            words,
            re.I,
        ):
            return False
    return False
