import pytest

from app.editing.catalog import normalize_custom_sound_graph

pytestmark = pytest.mark.unit

LAYER = {"kind": "oscillator", "waveform": "sine", "freqStart": 440, "gain": 1, "envelope": {"attackMs": 1}}
GRAPH = {"durationMs": 400, "layers": [LAYER]}


@pytest.mark.parametrize("key,value", [
    ("reverb", 0.2), ("reverb", []), ("reverb", "small"), ("reverb", None),
    ("echo", {}), ("echo", [1]), ("glitch", 4), ("pitchCurve", True),
    ("reflections", {"amount": 1, "taps": [1]}),
    ("reflections", {"amount": 1, "taps": [{"channel": 3, "gain": 1, "delayMs": 1}]}),
    ("durationMs", float("inf")), ("width", float("nan")), ("width", 3),
])
def test_graph_field_rejection(key, value):
    with pytest.raises(ValueError, match=key):
        normalize_custom_sound_graph({**GRAPH, key: value})


@pytest.mark.parametrize("patch,field", [
    ({"envelope": None}, "envelope"), ({"waveform": []}, "waveform"),
    ({"freqStart": 20001}, "freqStart"), ({"voices": 1.2}, "voices"),
    ({"filter": {"kind": {}}}, "filter"),
    ({"kind": "modal", "ratios": [1], "amps": 0.5}, "amps"),
    ({"kind": "modal", "ratios": [1], "decaysMs": [2, 4]}, "decaysMs"),
])
def test_graph_layer_rejection(patch, field):
    with pytest.raises(ValueError, match=r"layers\[1\].*" + field):
        normalize_custom_sound_graph({**GRAPH, "layers": [LAYER, {**LAYER, **patch}]})


def test_graph_inclusive_boundaries():
    graph = {**GRAPH, "reverb": {"predelayMs": 0, "decaySec": 4, "dampHz": 18000, "mix": 1},
             "layers": [{**LAYER, "voices": 8, "freqStart": 20, "freqEnd": 20000}]}
    assert normalize_custom_sound_graph(graph) == graph
