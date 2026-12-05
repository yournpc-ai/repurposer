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
        if re.search(r"(?:不要|不用|不需要|禁止|无|不)(?:生成|合成|新增|创建|制作|使用|提供)?[^。！？；\n]{0,8}(?:配音|旁白|语音)"
                     r"|(?:do not|don't|without|no)\s+(?:\w+\s+){0,4}(?:voice|narration|speech)|music_only", words, re.I):
            return True
        if re.search(r"(?:带|加|需要|生成|使用)(?:配音|旁白)|voiceover|with narration", words, re.I):
            return False
    return False
