import json

import httpx
import pytest

from prismix import library, soundslice, tabdata


class Reply:
    def __init__(self, status=200, body=None, content=b""):
        self.status_code, self._body, self.content = status, body, content or json.dumps(body).encode()

    def json(self):
        return self._body


@pytest.fixture(autouse=True)
def key_in_tmp(tmp_path, monkeypatch):
    monkeypatch.setattr(soundslice, "KEY_FILE", tmp_path / "soundslice.json")
    soundslice._cache.update(at=0.0, slices=[])


SLICES = [
    {"scorehash": "aaaaa", "name": "Smoke on the Water", "artist": "Deep Purple", "has_notation": True, "recording_count": 1},
    {"scorehash": "bbbbb", "name": "Another Song", "artist": "Someone", "has_notation": True},
    {"scorehash": "ccccc", "name": "Scan only", "artist": "", "has_notation": False},
]


def test_connect_checks_the_key_and_keeps_it_private(monkeypatch):
    monkeypatch.setattr(soundslice.httpx, "get", lambda *a, **k: Reply(403, {}))
    with pytest.raises(soundslice.SoundsliceError):
        soundslice.connect("app", "bad")
    assert not soundslice.connected()
    monkeypatch.setattr(soundslice.httpx, "get", lambda *a, **k: Reply(200, SLICES))
    assert soundslice.connect(" app ", "pw") == {"connected": True, "slices": 2}  # a slice without notation is not listed
    assert soundslice.KEY_FILE.stat().st_mode & 0o077 == 0
    assert soundslice._key() == ("app", "pw")
    soundslice.disconnect()
    assert not soundslice.connected()


def test_find_ranks_the_slices_that_look_like_the_song(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    (tmp_path / "dQw4w9WgXcQ").mkdir()
    (tmp_path / "dQw4w9WgXcQ" / "info.json").write_text(json.dumps({"id": "dQw4w9WgXcQ", "title": "Deep Purple - Smoke on the Water", "uploader": "Deep Purple", "duration": 300}))
    monkeypatch.setattr(soundslice.httpx, "get", lambda *a, **k: Reply(200, SLICES))
    soundslice.connect("a", "b")
    found = soundslice.find("dQw4w9WgXcQ")
    assert found and found[0]["hash"] == "aaaaa" and all(f["hash"] != "bbbbb" for f in found)


def test_import_prefers_the_original_file_then_falls_back_to_musicxml(monkeypatch):
    monkeypatch.setattr(soundslice.httpx, "get", lambda *a, **k: Reply(200, SLICES))
    soundslice.connect("a", "b")
    calls, taken = [], {}

    def get(url, **k):
        calls.append(url)
        if url.endswith("/notation-file/"):
            return Reply(200, {"url": ""})  # a scanned slice: no original file
        if url.endswith("/musicxml/"):
            return Reply(200, None, b"<score-partwise/>")
        raise httpx.ConnectError("unexpected")

    monkeypatch.setattr(soundslice.httpx, "get", get)
    monkeypatch.setattr(soundslice.tabfiles, "import_file", lambda vid, name, data, source: taken.update(name=name, data=data, source=source) or {"ok": 1})
    assert soundslice.import_slice("dQw4w9WgXcQ", "aaaaa") == {"ok": 1}
    assert taken["name"].endswith(".musicxml") and taken["source"]["origin"] == "soundslice:aaaaa" and taken["source"]["label"] == "Smoke on the Water"
    with pytest.raises(soundslice.SoundsliceError):
        soundslice.import_slice("dQw4w9WgXcQ", "../x")


def test_a_recorded_take_becomes_a_part_of_its_own(tmp_path, monkeypatch):
    from prismix import analysis

    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "dQw4w9WgXcQ"
    (tmp_path / vid).mkdir()
    (tmp_path / vid / "info.json").write_text(json.dumps({"id": vid, "title": "T", "duration": 20}))
    beats = [i * 0.5 for i in range(40)]
    monkeypatch.setattr(analysis, "read_structure", lambda v: {"beats": beats, "bars": list(range(0, 40, 4))})
    notes = [(60, 0.0, 0.4), (64, 0.5, 0.9), (67, 1.0, 1.4), (62, 2.1, 2.6)]
    tab = tabdata.add_recorded(vid, "keys", notes, "My piano")
    part = next(p for p in tab["tracks"].values() if p.get("source") == "recorded")
    assert part["kind"] == "keys" and part["label"] == "My piano" and any(b["n"] for b in part["bars"])
    again = tabdata.add_recorded(vid, "keys", notes)
    assert sum(1 for p in again["tracks"].values() if p.get("source") == "recorded") == 2  # a second take is kept
    with pytest.raises(tabdata.TabDataError):
        tabdata.add_recorded(vid, "keys", [(60, 500.0, 501.0)])


def test_list_links_and_ids():
    assert soundslice.parse_list("https://www.soundslice.com/lists/7yyy7/") == "7yyy7"
    assert soundslice.parse_list("www.soundslice.com/slices/LRNNc/in-list-7yyy7/") == "7yyy7"
    assert soundslice.parse_list("soundslice:list:AbC12") == "AbC12"
    assert soundslice.parse_list("https://example.com/lists/7yyy7/") is None
    assert soundslice.parse_list("https://www.soundslice.com/slices/PtNBc/") is None


def test_a_list_becomes_matched_recordings_and_remembers_its_slices(monkeypatch, tmp_path):
    monkeypatch.setattr(soundslice, "LINKS_FILE", tmp_path / "links.json")
    monkeypatch.setattr(soundslice.httpx, "get", lambda *a, **k: Reply(200, SLICES))
    soundslice.connect("a", "b")

    def get(url, **k):
        if url.endswith("/lists/L1111/"):
            return Reply(200, {"name": "Set", "slices": [{"scorehash": "aaaaa", "name": "x"}, {"scorehash": "zzzzz", "name": "Gone", "is_accessible": False}],
                               "sublists": [{"id": "L2222", "name": "sub"}]})
        if url.endswith("/lists/L2222/"):
            return Reply(200, {"name": "sub", "slices": [{"scorehash": "bbbbb", "name": "y"}], "sublists": []})
        raise httpx.ConnectError("unexpected " + url)

    monkeypatch.setattr(soundslice.httpx, "get", get)
    monkeypatch.setattr(soundslice.spotify, "match", lambda song: {"id": "dQw4w9WgXcQ" if song["id"] == "ss-aaaaa" else "aaaaaaaaaaa", "title": song["title"]})
    got = soundslice.resolve_list("L1111")
    assert got["title"] == "Set" and [i["slice"] for i in got["items"]] == ["aaaaa", "bbbbb"]
    soundslice.link("dQw4w9WgXcQ", "aaaaa")
    taken = []
    monkeypatch.setattr(soundslice, "import_slice", lambda vid, h: taken.append((vid, h)))
    assert soundslice.attach_linked("dQw4w9WgXcQ") and taken == [("dQw4w9WgXcQ", "aaaaa")]
    assert not soundslice.attach_linked("bbbbbbbbbbb")
