import json

import numpy as np
import pytest

from prismix import library, pipeline, recordings, synth
from prismix.config import SAMPLE_RATE as SR

MODEL = "bs_roformer_sw"


def _track(tmp_path, monkeypatch, stems=("vocals", "drums")):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "abcdefghijk"
    d = library.model_dir(vid, MODEL)
    d.mkdir(parents=True)
    for n in stems:
        (d / f"{n}.flac").write_bytes(b"x")
    (d / "meta.json").write_text(json.dumps({"duration": 4.0, "stems": [{"name": n, "file": f"{n}.flac", "peaks": []} for n in stems]}))
    monkeypatch.setattr(pipeline, "encode_flac", lambda s, dest: dest.write_bytes(b"flac"))
    monkeypatch.setattr(pipeline, "peaks", lambda s: np.ones(4, dtype=np.float32))
    return vid


def test_names_are_ascii_unique_and_readable():
    n = recordings.new_name("voice", "Anna harmony", set())
    assert n.startswith("rec_anna_harmony_") and recordings.is_recorded(n)
    assert recordings.label_of(n) == "anna harmony"
    assert recordings.new_name("mic", "Гитара", set()).startswith("rec_mic_")  # nothing ASCII to keep: the kind names it
    assert not recordings.is_recorded("vocals_lead")


def test_a_take_is_placed_on_the_songs_timeline():
    take = np.ones((2, SR), dtype=np.float32)
    out = recordings.place(take, 1.5, 4 * SR)
    assert out.shape == (2, 4 * SR) and out[:, : int(1.5 * SR)].max() == 0 and out[:, int(1.5 * SR)] .min() == 1
    early = recordings.place(take, -0.5, 4 * SR)  # latency correction put the start before the song: the front is dropped
    assert early[:, : SR // 2].min() == 1 and early[:, SR // 2:].max() == 0
    late = recordings.place(take, 3.5, 4 * SR)  # runs past the end: cut at the song's length
    assert late.shape[1] == 4 * SR and late[:, int(3.5 * SR):].min() == 1


def test_a_midi_take_becomes_a_recorded_stem_and_can_be_deleted(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch)
    meta = recordings.add_midi(vid, MODEL, "keys", "Verse", [(60, 0.5, 1.5), (64, 1.0, 2.0)])
    added = meta["stems"][-1]
    assert added["recorded"] and added["label"] == "Verse" and added["name"].startswith("rec_verse_")
    assert (library.model_dir(vid, MODEL) / added["file"]).is_file()
    after = recordings.remove(vid, MODEL, added["name"])
    assert [s["name"] for s in after["stems"]] == ["vocals", "drums"]
    assert not (library.model_dir(vid, MODEL) / added["file"]).exists()


def test_the_separated_stems_can_never_be_deleted(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch)
    for name in ("vocals", "drums", "../meta", "rec_nothing"):
        with pytest.raises(recordings.RecordingError):
            recordings.remove(vid, MODEL, name)
    assert (library.model_dir(vid, MODEL) / "vocals.flac").is_file()
    # a stem that merely looks recorded, without being marked so in the metadata, is refused too
    d = library.model_dir(vid, MODEL)
    meta = json.loads((d / "meta.json").read_text())
    meta["stems"].append({"name": "rec_fake_0000", "file": "rec_fake_0000.flac", "peaks": []})
    (d / "rec_fake_0000.flac").write_bytes(b"x")
    (d / "meta.json").write_text(json.dumps(meta))
    with pytest.raises(recordings.RecordingError):
        recordings.remove(vid, MODEL, "rec_fake_0000")


def test_silence_is_not_kept(tmp_path, monkeypatch):
    vid = _track(tmp_path, monkeypatch)
    with pytest.raises(recordings.RecordingError):
        recordings.add_midi(vid, MODEL, "keys", "", [])


def test_the_synth_sounds_each_note_where_it_was_played():
    out = synth.render([(69, 1.0, 1.5)], "guitar", 3 * SR)
    assert out.shape == (2, 3 * SR)
    quiet, loud = np.abs(out[0, : SR - 100]).max(), np.abs(out[0, SR: SR + 2000]).max()
    assert quiet == 0 and loud > 0.1
    seg = out[0, SR + 1000: SR + 1000 + 8192]
    peak_hz = np.argmax(np.abs(np.fft.rfft(seg * np.hanning(len(seg))))) * SR / len(seg)
    assert abs(peak_hz - 440) < 12  # A4


def test_the_recording_endpoints(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from prismix import band, cloud, server

    vid = _track(tmp_path, monkeypatch)
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud, "CRED_FILE", tmp_path / "cred.json")  # signed out: nothing goes to a cloud
    monkeypatch.setattr(band, "is_loopback", lambda h: True)
    monkeypatch.setattr(pipeline, "decode", lambda path: np.full((2, SR), 0.2, dtype=np.float32))
    with TestClient(server.create_app()) as c:
        r = c.post(f"/api/recordings/{vid}/{MODEL}?kind=voice&label=Anna&offset=1.0", content=b"RIFFxxxx", headers={"Origin": "http://testserver"})
        assert r.status_code == 200, r.text
        stems = r.json()["meta"]["stems"]
        name = stems[-1]["name"]
        assert stems[-1]["recorded"] and name.startswith("rec_anna_") and r.json()["cloud"] is False
        assert c.delete(f"/api/recordings/{vid}/{MODEL}/vocals").status_code == 422  # a separated stem
        assert c.delete(f"/api/recordings/{vid}/{MODEL}/{name}").status_code == 200
        assert [s["name"] for s in library.read_meta(vid, MODEL)["stems"]] == ["vocals", "drums"]
        r = c.post(f"/api/recordings/{vid}/{MODEL}/midi", json={"kind": "keys", "label": "", "notes": [[60, 0.5, 1.5]]})
        assert r.status_code == 200 and r.json()["meta"]["stems"][-1]["kind"] == "keys"
