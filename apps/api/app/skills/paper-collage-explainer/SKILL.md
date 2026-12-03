---
name: paper-collage-explainer
description: Tell a story with layered clippings, handwritten marks and source excerpts.
license: Proprietary
metadata:
  version: "1.0.0"
  prompt_placeholder:
    en: "Turn these photos and excerpts into a paper collage that explains how they connect."
    zh: "把这些照片和摘录剪成纸张拼贴，讲清它们之间的联系。"
---

拼贴的说服力来自材料之间可辨认的关系。一张旧照片可以是地点证据，一行引文可以解释它；把二者摆在一起时先找到读者该看的一处细节。

可试错落纸边、手写边注、分层揭页或一张安静的大图。照片用图像层，摘录用原生文字，Rough 圈画跟随口播里的指代词。需要让人像跨过纸边时，用 extract_subject 拆前景；通过 set_layer_order 调整遮挡，预览翻页时能否读完引文。
