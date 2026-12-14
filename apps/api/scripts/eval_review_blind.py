"""Two-stage offline human evaluation. Give each new viewer only the anonymous screening folder."""

import argparse
import hashlib
import json
from pathlib import Path
from uuid import uuid4

import av

QUESTIONS = {
    "product": "这是什么产品？",
    "audience": "谁会用它？",
    "memory": "最值得记住的一件事是什么？",
    "feeling": "片子给你什么感受，何时发生变化？",
    "attention": "最先看到了哪里？",
    "confusion": "哪个时点最困惑，为什么？没有可写无。",
}


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def save(path, record):
    with path.open("x", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)


def prepare(movie, goals, folder):
    """Keep the key outside the viewing folder. Strip names, captions and container metadata."""
    folder.mkdir(parents=True, exist_ok=False)
    screening = folder / "screening"
    screening.mkdir()
    anonymous = screening / "film.mp4"
    with av.open(str(movie)) as src, av.open(str(anonymous), "w") as dst:
        tracks = [src.streams.video[0], *src.streams.audio[:1]]
        mapping = {}
        for stream in tracks:
            out = dst.add_stream_from_template(stream)
            out.metadata.clear()
            mapping[stream.index] = out
        for packet in src.demux(*tracks):
            if packet.dts is None:
                continue
            packet.stream = mapping[packet.stream.index]
            dst.mux(packet)
    save(screening / "questions.json", QUESTIONS)
    save(
        folder / "sealed.json",
        {
            "id": uuid4().hex,
            "original_sha256": digest(movie),
            "screening_sha256": digest(anonymous),
            "goals_sha256": digest(goals),
        },
    )


def collect(screening):
    """No access to the goals or group assignment is needed for this step."""
    answers = {}
    for key, prompt in QUESTIONS.items():
        answer = input(prompt + " ").strip()
        if not answer:
            raise ValueError("请逐项作答，不能判断时写未知。")
        answers[key] = answer
    save(
        screening / "first.json",
        {
            "screening_sha256": digest(screening / "film.mp4"),
            "responses": answers,
        },
    )


def reveal(folder, goals):
    screening = folder / "screening"
    first = screening / "first.json"
    answers = json.loads(first.read_text())
    sealed = json.loads((folder / "sealed.json").read_text())
    if (
        answers["screening_sha256"] != sealed["screening_sha256"]
        or digest(screening / "film.mp4") != sealed["screening_sha256"]
        or digest(goals) != sealed["goals_sha256"]
        or not all(answers["responses"].get(k, "").strip() for k in QUESTIONS)
    ):
        raise ValueError("影片、首次复述或封存的对照目标不匹配。")
    targets = json.loads(goals.read_text())
    comparison = {
        k: {"response": answers["responses"][k], "target": targets.get(k)} for k in QUESTIONS
    }
    save(
        folder / "comparison.json",
        {
            **sealed,
            "first_sha256": digest(first),
            "comparison": comparison,
            "goals_and_commitments": targets,
            "human_assessment": None,
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action, args in [
        (prepare, ("movie", "goals", "folder")),
        (collect, ("screening",)),
        (reveal, ("folder", "goals")),
    ]:
        cmd = commands.add_parser(action.__name__)
        for arg in args:
            cmd.add_argument(arg, type=Path)
        cmd.set_defaults(run=action)
    options = vars(parser.parse_args())
    options.pop("action")
    options.pop("run")(**options)
