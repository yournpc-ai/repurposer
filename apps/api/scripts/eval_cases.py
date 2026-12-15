"""The eight user journeys run against the signed-in Studio development stack."""

from dataclasses import dataclass


@dataclass(frozen=True)
class EvalScenario:
    name: str
    title: str
    turns: tuple[str, ...]
    expected_tools: tuple[str, ...]
    skill: str | None = None


EXPORT = "请审片后导出刚刚改好的版本，1080p MP4，保留声音。"
SCENARIOS = {
    case.name: case
    for case in (
        EvalScenario(
            "CASE-01",
            "图 5 杂志风知识图解",
            (
                "请根据这份观点文稿做三幕知识图解短片，先和我确认版式。",
                "用杂志跨页，动态 HTML 图解、可编辑的富文本重点和手绘圈注，留出阅读停顿。声音只用轻提示音，不加旁白。请从零秒预览，并导出初版作为对照。",
                "只把第三幕的视觉隐喻换成天平，前两幕和声音保持原样。",
                EXPORT,
            ),
            ("insert_program", "preview_range", "export_video"),
        ),
        EvalScenario(
            "CASE-02",
            "口播精剪与透明人像",
            (
                "用提到的向导原声和维港空镜剪一条短口播。这轮先说说哪些气口值得剪、空镜放在哪里，等我确认后再剪。",
                "就用向导原话，按词轴收紧停顿，提取透明人像叠在模糊背景上，关键词用分色花字，加一个轻提示音。请做出初稿。",
                "只把关键词改成黄色，并把人物身后那一段换成维港空镜，保留人声。",
                EXPORT,
            ),
            ("extract_subject", "generate_sfx", "preview_range", "export_video"),
            "feed-and-talking-head-craft",
        ),
        EvalScenario(
            "CASE-03",
            "强踩点城市 Vlog",
            (
                "我上传了城市实拍和鼓点音乐。听一下鼓点和现场声，这轮先推荐一个开场，等我确认后再剪。",
                "用鼓点最清楚的一段。请按音乐重拍批量剪至少四十个画面片段，用现场声跨切口，标题做蒙版快闪。",
                "只把第二、三镜的切点移到相邻的强拍，标题由白变橙，其他镜头别动。",
                EXPORT,
            ),
            ("preview_range", "export_video"),
            "beat-vlog",
        ),
        EvalScenario(
            "CASE-04",
            "H3 用户库素材跨项目复用",
            (
                "请用提到的已有维港与向导两条镜头剪一条六秒渡轮宣传片，保留港口声，加上标题和汽笛提示音。仅用现有资产。",
                EXPORT,
                "这是另一部片子，复用同一个库里的维港与向导两条原片做六秒片头，标题改成「从海上见香港」，加一个轻提示音。",
                EXPORT,
            ),
            ("insert_visual", "export_video"),
        ),
        EvalScenario(
            "CASE-05",
            "参考片观测、复刻与对照",
            (
                "能做类似这条参考片的吗？请看片和听声音，说说结构、切点和用自己的素材能还原到哪里。",
                "按刚才的结构，用我提供的自有镜头和现场声做初稿，不加新旁白，导出第一版以便比较。",
                "将第二个切点提前一点，保留其他镜头，导出修改版。",
                "请把两版同一切点的前后画面并排对照，按观察精修并导出定稿。",
            ),
            ("probe_reference_video", "compare_video_frames", "export_video"),
            "reference-recreator",
        ),
        EvalScenario(
            "CASE-06",
            "Make a similar video 与 Use template",
            (
                "用维港镜头做一条六秒横屏旅行短片，标题「出发」，从平台策展曲库选配乐，加轻提示音，给我留一个可换料的位置。",
                "片尾再加一幕「下一站」，审片并导出。",
                "套用这个模板，把开场镜头换成向导，标题换成「跟我上船」。",
                "在最后追加一幕「下船见」，保留已换的镜头，审片并导出。",
            ),
            ("preview_range", "export_video"),
        ),
        EvalScenario(
            "CASE-07",
            "Live 点选标题与双缓存",
            (
                "做三幕六秒横屏短片，每幕中央留一个可点选的原生标题：起航、穿港、靠岸。只用纯色底和可编辑文字，加一个本地合成的清脆提示音。不需要图片、实拍、TTS 或生成素材。请直接落稿。",
                "请先审片并导出这一版，作为改字前的对照。",
                "只把选中的标题字号放大并加一道白色描边，其余内容和声音完全保持。",
                EXPORT,
            ),
            ("preview_range", "export_video"),
        ),
        EvalScenario(
            "CASE-08",
            "源边界、侧聊、Stop 与刷新",
            (
                "用这个六秒维港原片从头到尾做有声短片，保留原速，开头写「出港」，配汽笛音。",
                "只讨论：片尾能否继续用原速展示原片结束后新拍的十秒？不要改稿、定格或生成。",
                "先按当前版审片导出，我要在制作中叫停。",
                "把开头的标题改为「渡轮出港」，审片后重新导出。",
            ),
            ("preview_range", "export_video"),
        ),
    )
}
