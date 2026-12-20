import json

import numpy as np
import pytest

from prismix import library, pipeline, voices


def test_is_voice():
    assert voices.is_voice("vocals") and voices.is_voice("vocals_lead") and voices.is_voice("vocals_backing")
    assert not voices.is_voice("drums")


def _track(tmp_path, monkeypatch, stems):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "abcdefghijk"
    d = library.model_dir(vid, "bs_roformer_sw")
    d.mkdir(parents=True)
    for n in stems:
        (d / f"{n}.flac").write_bytes(b"x")
    (d / "meta.json").write_text(json.dumps({"stems": [{"name": n, "file": f"{n}.flac", "peaks": []} for n in stems]}))
    return vid


def test_status(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch, ["vocals", "drums"])
    assert voices.status(vid, "bs_roformer_sw") == {"hasVocals": True, "split": False, "singers": False, "oneSinger": False}
    vid2 = _track(tmp_path / "b", monkeypatch, ["vocals_lead", "vocals_backing", "drums"])
    assert voices.status(vid2, "bs_roformer_sw") == {"hasVocals": True, "split": True, "singers": False, "oneSinger": False}


def test_split_swaps_the_stem_and_keeps_the_whole_vocal_file(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch, ["drums", "vocals", "bass"])
    rng = np.random.default_rng(0)
    vocals = rng.normal(0, 0.1, (2, 44100)).astype(np.float32)
    lead = vocals * 0.7
    monkeypatch.setattr(pipeline, "decode", lambda p: vocals)
    monkeypatch.setattr(voices, "separate", lambda v, r: (lead, v - lead))
    monkeypatch.setattr(voices.singers, "split", lambda *a, **k: None)
    monkeypatch.setattr(pipeline, "encode_flac", lambda s, dest: dest.write_bytes(b"flac"))
    monkeypatch.setattr(pipeline, "peaks", lambda s: np.zeros(4, dtype=np.float32))
    meta = voices.split(vid, "bs_roformer_sw")
    assert [s["name"] for s in meta["stems"]] == ["drums", "vocals_lead", "vocals_backing", "bass"]
    d = library.model_dir(vid, "bs_roformer_sw")
    assert (d / "vocals.flac").is_file() and (d / "vocals_lead.flac").is_file()
    assert voices.split(vid, "bs_roformer_sw") == library.read_meta(vid, "bs_roformer_sw")  # already split: nothing redone


def test_a_single_voice_is_reported_not_split(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch, ["vocals"])
    vocals = np.full((2, 44100), 0.1, dtype=np.float32)
    monkeypatch.setattr(pipeline, "decode", lambda p: vocals)
    monkeypatch.setattr(voices, "separate", lambda v, r: (v, np.zeros_like(v)))
    with pytest.raises(voices.VoicesError):
        voices.split(vid, "bs_roformer_sw")
    assert [s["name"] for s in library.read_meta(vid, "bs_roformer_sw")["stems"]] == ["vocals"]
