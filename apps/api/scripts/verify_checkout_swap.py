"""Read-only P0.1 check for the 640x360, 24 fps Checkout fixture.

From apps/api run .venv/bin/python -m scripts.verify_checkout_swap BEFORE.mp4 AFTER.mp4
on each pair of full renders. The fixture has separate title and audio tracks.
Compare decoded output and presentation times, not container metadata. A visual
difference alone doesn't prove that the right recording was used: also check
the snapshot digest and inspect the two joins.
"""

import hashlib
import json
import sys
from fractions import Fraction
from pathlib import Path

import av
import numpy as np

FPS = 24
START = 8 * FPS
END = 13 * FPS
FRAMES = 30 * FPS


def audio_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with av.open(str(path)) as container:
        if len(container.streams.audio) != 1:
            raise ValueError("Expected one original audio track")
        samples = 0
        for frame in container.decode(audio=0):
            if frame.sample_rate != 48000 or len(frame.layout.channels) != 2:
                raise ValueError("Expected stereo audio at 48 kHz")
            if frame.pts is None or frame.pts * frame.time_base != Fraction(samples, 48000):
                raise ValueError("Discontinuous audio timestamps")
            # Interleave planar PCM so differences in packet sizes don't affect the hash.
            data = frame.to_ndarray()
            digest.update((data.T if frame.format.is_planar else data).tobytes())
            samples += frame.samples
        # AAC can pad the last packet. Include it in the equality check.
        if not 30 * 48000 <= samples < 30 * 48000 + 1024:
            raise ValueError("Unexpected audio length")
    return digest.hexdigest()


def pictures(path: Path):
    with av.open(str(path)) as container:
        if len(container.streams.video) != 1:
            raise ValueError("Expected one video stream")
        for n, frame in enumerate(container.decode(video=0)):
            if frame.pts is None or frame.pts * frame.time_base != Fraction(n, FPS):
                raise ValueError(f"Unexpected frame time at {n}")
            if (frame.width, frame.height) != (640, 360):
                raise ValueError("Expected the 640x360 test fixture")
            yield frame.to_ndarray(format="rgb24")


def compare(before: Path, after: Path) -> dict:
    original = audio_digest(before)
    revised = audio_digest(after)
    outside = inside = title_changed = count = 0
    for n, (a, b) in enumerate(zip(pictures(before), pictures(after), strict=True)):
        count += 1
        if not np.array_equal(a[8:60, 220:420], b[8:60, 220:420]):
            title_changed += 1
        if not np.array_equal(a, b):
            if START <= n < END:
                inside += 1
            else:
                outside += 1
    if count != FRAMES:
        raise ValueError(f"Expected {FRAMES} frames, got {count}")
    return {
        "frames": count,
        "changed_inside": inside,
        "changed_outside": outside,
        "changed_title": title_changed,
        "pcm_before": original,
        "pcm_after": revised,
        "strict_match": (
            inside == END - START and outside == title_changed == 0 and original == revised
        ),
    }


if __name__ == "__main__":
    report = compare(Path(sys.argv[1]), Path(sys.argv[2]))
    print(json.dumps(report, indent=2))
    sys.exit(0 if report["strict_match"] else 1)
