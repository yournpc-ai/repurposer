"""Scripted model fixtures. Never use these drawings for creative acceptance."""

import re
from io import BytesIO

from PIL import Image

from test.support.chat_http import tool


def drawing(portrait=False, color="#275e68", asset=None, intent="00:01 · Last light"):
    w, h = (540, 960) if portrait else (960, 540)
    source = """
export function render({root, width: w, height: h, assetMeta}) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const c = cv.getContext('2d');
  c.fillStyle = 'COLOR'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#efca82'; c.beginPath(); c.arc(w*.65,h*.43,w*.16,0,Math.PI*2); c.fill();
  c.strokeStyle = '#fff'; c.lineWidth = 3; c.strokeRect(12,12,w-24,h-24);
  IMAGE
  root.append(cv);
}""".replace("COLOR", color).replace(
        "IMAGE", f"c.drawImage(assetMeta['{asset}'].image, 30, 30, 120, 80);" if asset else ""
    )
    return tool(
        "render_style_frames",
        {
            "width": w,
            "height": h,
            "frames": [
                {
                    "at_seconds": 1.5,
                    "intent": intent,
                    "asset_ids": [str(asset)] if asset else [],
                    "source": source,
                }
            ],
        },
    )


def fake_png(monkeypatch, tmp_path):
    from app.config import settings

    monkeypatch.setattr(settings, "s3_endpoint_url", f"local://{tmp_path}")
    rendered = []

    async def render(args, *_):
        data = BytesIO()
        image = Image.new("RGB", (args.width, args.height), "teal")
        image.putpixel((30, 30), (255, 255, 255))
        image.save(data, format="PNG")
        rendered.append(data.getvalue())
        return rendered[-1]

    monkeypatch.setattr("app.chat.style_frames.render_png", render)
    return rendered


def echo_frame_id(monkeypatch, llm):
    """Respond only with the frame ID observed on the provider wire."""
    generate = llm.generate_with_tools

    async def reply(**request):
        generation = await generate(**request)
        for call in generation.tool_calls or []:
            if call.arguments.get("frame_ids") == ["receipt"]:
                ids = re.findall(r'"frame_id": "([a-f0-9-]{36})"', str(request["messages"]))
                # Later repair rounds may have evicted the image from the prompt.
                assert ids and any(
                    ids[-1] in str(record["messages"])
                    and "data:image/jpeg;base64," in str(record["messages"])
                    for record in llm.calls
                )
                call.arguments["frame_ids"] = [ids[-1]]
        return generation

    monkeypatch.setattr(llm, "generate_with_tools", reply)
