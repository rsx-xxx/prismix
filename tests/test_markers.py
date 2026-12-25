import json

import numpy as np
from fastapi.testclient import TestClient

from prismix import library, markers, server


def test_leading_chain_follows_adjacent_segments():
    segs = [{"s": 0.5, "e": 20, "cat": "intro"}, {"s": 21, "e": 40, "cat": "sponsor"}, {"s": 200, "e": 220, "cat": "sponsor"}]
    assert markers.leading_end(segs) == 40
    assert markers.leading_end([{"s": 90, "e": 100, "cat": "sponsor"}]) == 0


def test_onset_skips_quiet_intro():
    power = np.concatenate([np.full(80, 1e-9), np.full(400, 0.01)])  # 20 s of near-silence, then music
    assert abs(markers.onset(power) - 20.0) <= 0.5


def test_onset_of_silence_is_zero():
    assert markers.onset(np.zeros(100)) == 0.0


def test_silent_ends_keep_quiet_music():
    power = np.concatenate([np.full(24, 1e-10), np.full(40, 1e-5), np.full(400, 0.01), np.full(20, 1e-10)])  # 6 s silent, 10 s quiet, loud, 5 s silent
    assert markers.silent_ends(power) == [6.0, 116.0]
    assert markers.silent_ends(np.zeros(8)) == [0.0, 2.0]


def test_non_music_borders_move_inward_to_bars():
    sb = [{"s": 0.0, "e": 9.0, "cat": "music_offtopic"}, {"s": 51.0, "e": 58.5, "cat": "sponsor"}, {"s": 70, "e": 80, "cat": "intro"}]
    bars = [float(b) for b in range(8, 100, 2)]
    assert markers.non_music(sb, [0.5, 95.0], 100.0, bars) == [{"s": 0.0, "e": 8.0}, {"s": 52.0, "e": 58.0}, {"s": 96.0, "e": 100.0}]
    assert markers.non_music([], [1.0, 99.0], 100.0, bars) == []  # a breath at the ends is not worth a skip
    assert markers.non_music([{"s": 0, "e": 80, "cat": "sponsor"}], None, 100.0, []) == []  # most of the song: a bad reading


def test_default_skips_give_way_to_the_songs_own(tmp_path, monkeypatch):
    vid = "dQw4w9WgXcQ"
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    (tmp_path / vid).mkdir()
    (tmp_path / vid / "info.json").write_text(json.dumps({"id": vid, "title": "T", "duration": 100}))
    (tmp_path / vid / "markers.json").write_text(json.dumps({"schema": markers.SCHEMA, "energy": 0, "silence": [5.0, 90.0], "sb": [], "sbOk": True}))
    assert markers.skipped_seconds(vid) == 15
    c = TestClient(server.create_app())
    assert c.get(f"/api/library/{vid}/setup").json() == {"autoSkips": [{"s": 0, "e": 5}, {"s": 90, "e": 100}]}
    pl = c.post("/api/playlists", json={"name": "P", "items": [{"id": vid, "title": "T", "channel": "", "duration": 100}]}).json()
    assert next(p for p in c.get("/api/playlists").json() if p["id"] == pl["id"])["items"][0]["cut"] == 15
    assert c.put(f"/api/library/{vid}/setup", json={"skips": []}).json() == {"skips": []}  # "skip nothing" is remembered
    assert c.get(f"/api/library/{vid}/setup").json() == {"skips": []}
    assert "cut" not in c.get("/api/playlists").json()[0]["items"][0]
