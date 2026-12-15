---
name: reference-recreator
description: Study the rhythm and framing of a reference and adapt them to your own material.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Use my footage to recreate the opening rhythm and title treatment of this reference."
    zh: "用我的素材复刻参考片开头的节奏和标题处理。"
---

Home「拍同款」的短起手话附有参考片（`showcase_reference`）和目标产品网址或新素材时，同批并行调用 `probe_reference_video` 和 `prepare_video_materials`。前者拆解每幕时长占比、镜头密度、声画进退与转场气质，后者采集目标官网实景、核对新素材和品牌事实。画面、品牌色、文案和数据全部取自目标产品。严禁用 `insert_visual` 剪入参考片原画面，也别照搬它的品牌色或无关话术。

先找到用户真正想借用的关系：可能是标题让出人脸，也可能是换镜总比鼓点早半拍。用 probe_reference_video 将同一源时钟的联系表、候选切点高清帧、重音、能量段和可用词轴对读。把观察落到某个时点，区分实帧可见的关系与采样间隙里的推测。

可选复刻尺度有开场一刀、一个乐句或全片结构。文字、Rough 标注、几何蒙版和人物前景适合分层还原；定制图形可用当轮提供的 HTML ProgramObject。缺运镜空镜可用 generate_video 生成（扣费确认由系统全局设置自动处理），缺真实本人、品牌字库或实物细节可向用户点明所需材料。用自己的素材试一小段，预览后对照参考时点调整。
