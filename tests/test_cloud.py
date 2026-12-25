import hashlib
import json
import subprocess
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from prismix import cloud, export, library, playlists, server, tagging

VID = "dQw4w9WgXcQ"
TOKEN = "A" * 43
LINK = f"https://band.test/join?t={TOKEN}"


class FakeCloud:
    """Just enough of the band cloud API: a bearer check, uploads kept in memory, and a commit that checks them."""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.committed: dict | None = None
        self.puts: list[str] = []
        self.deleted = ""
        self.pl: list[dict] | None = None  # None: an older cloud that has no playlist endpoint
        self.pl_rev = 0
        self.rev = 0

    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.headers.get("authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401, json={"error": "unauthorized"})
        path = req.url.path
        if path == "/api/v1/index.json":
            return httpx.Response(200, json={"songs": [{"id": VID, "title": "T"}]})
        if path == "/api/v1/members" and req.method == "POST":
            body = json.loads(req.content)
            self.invited = body["label"]
            if body.get("kind") == "code":
                return httpx.Response(200, json={"code": "K7M2-QX9P", "expires": 1})
            return httpx.Response(200, json={"name": "x-1", "link": f"https://band.test/join?t={'C' * 43}"})
        if path == "/api/v1/playlists.json":
            if self.pl is None:
                return httpx.Response(404)
            if req.method == "GET":
                return httpx.Response(200, json={"playlists": self.pl, "rev": str(self.pl_rev)})
            if req.headers.get("if-match", f'"{self.pl_rev}"') != f'"{self.pl_rev}"':
                return httpx.Response(412)
            self.pl = json.loads(req.content)["playlists"]
            self.pl_rev += 1
            return httpx.Response(200, json={"rev": str(self.pl_rev)})
        if req.method == "DELETE":
            self.deleted = path.rsplit("/", 1)[1]
            return httpx.Response(204)
        if req.method == "PUT":
            rel = path.split("/files/", 1)[1]
            if hashlib.sha256(req.content).hexdigest() != req.headers["x-sha256"]:
                return httpx.Response(422)
            self.files[rel] = req.content
            self.puts.append(rel)
            return httpx.Response(200, json={})
        if req.method == "POST" and path.endswith("/commit"):
            body = json.loads(req.content)
            if not isinstance(body.get("files"), list):
                return httpx.Response(400, json={"error": "files must be a list"})
            if any(self.files.get(f["path"]) is None for f in body["files"]):
                return httpx.Response(409, json={"missing": []})
            self.committed = body
            self.rev += 1
            return httpx.Response(200, json={"id": VID, "rev": self.rev})
        if path.endswith("manifest.json"):
            if not self.committed:
                return httpx.Response(404)
            return httpx.Response(200, json={**self.committed, "rev": self.rev})
        if path.startswith("/files/"):
            data = self.files.get(path.split("/", 3)[3], b"0123456789")
            rng = req.headers.get("range")
            if rng:
                a, b = rng.removeprefix("bytes=").split("-")
                chunk = data[int(a): int(b) + 1 if b else None]
                return httpx.Response(206, stream=httpx.ByteStream(chunk), headers={"content-range": f"bytes {a}-{int(a) + len(chunk) - 1}/{len(data)}"})
            return httpx.Response(200, stream=httpx.ByteStream(data))
        return httpx.Response(404)


def cloud_for(fake):
    return cloud.Cloud("https://band.test", TOKEN, transport=httpx.MockTransport(fake))


def test_parse_credential():
    assert cloud.parse_credential(f"https://band.test/join?t={TOKEN}") == ("https://band.test", TOKEN)
    assert cloud.parse_credential(f"  https://band.test:8443/join?t={TOKEN}  ")[0] == "https://band.test:8443"
    assert cloud.parse_credential(f"prismix://join?o=https%3A%2F%2Fband.test&t={TOKEN}") == ("https://band.test", TOKEN)
    assert cloud.parse_credential(f"http://localhost:9000/join?t={TOKEN}")[0] == "http://localhost:9000"
    for link in [f"http://band.test/join?t={TOKEN}", TOKEN, "https://band.test/join?t=short", "https://band.test/join",
                 f"ftp://band.test/join?t={TOKEN}", f"prismix://join?o=http%3A%2F%2Fband.test&t={TOKEN}", f"prismix://join?t={TOKEN}"]:
        with pytest.raises(cloud.CloudError):
            cloud.parse_credential(link)


def test_valid_path():
    assert cloud.valid_path("mix.m4a") and cloud.valid_path("stems/vocals.m4a") and cloud.valid_path("a/b/c.json")
    for bad in ["", "../x", "a/b/c/d.m4a", ".hidden", "a//b", "a b.m4a", "x" * 129]:
        assert not cloud.valid_path(bad)


def test_credential_file_is_private(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud, "CRED_FILE", tmp_path / "band_cloud.json")
    assert cloud.load_credential() is None
    cloud.save_credential("https://band.test", TOKEN)
    assert cloud.load_credential() == ("https://band.test", TOKEN)
    assert (tmp_path / "band_cloud.json").stat().st_mode & 0o077 == 0
    cloud.clear_credential()
    assert cloud.load_credential() is None


def test_connect_refuses_a_bad_link():
    real = cloud.Cloud
    try:
        cloud.Cloud = lambda url, token, **kw: real(url, token, transport=httpx.MockTransport(FakeCloud()))
        cloud.connect(f"https://band.test/join?t={TOKEN}").close()
        with pytest.raises(cloud.CloudError, match="refused"):
            cloud.connect(f"https://band.test/join?t={'B' * 43}")
    finally:
        cloud.Cloud = real


def seed_song(tmp_path, monkeypatch, stems=("vocals", "drums")):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    d = tmp_path / VID / "htdemucs_ft"
    d.mkdir(parents=True)
    (tmp_path / VID / "info.json").write_text(json.dumps({"id": VID, "title": "Song", "channel": "Band", "duration": 12.5, "added": 1}))
    (tmp_path / VID / "thumb.jpg").write_bytes(b"jpg")
    (d / "meta.json").write_text(json.dumps({"id": VID, "stems": [{"name": n, "file": f"{n}.flac"} for n in stems]}))
    for n in stems:
        (d / f"{n}.flac").write_bytes(b"x")
    monkeypatch.setattr(tagging, "for_track", lambda vid: ({}, None))

    def fake_render(spec):
        assert spec.format == cloud.STEM_FORMAT
        return ("+".join(spec.stems)).encode() * 10, "n.m4a", "audio/mp4"

    monkeypatch.setattr(export, "render", fake_render)


def test_publish_uploads_then_commits(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    steps = []
    res = cloud.publish(cloud_for(fake), VID, "htdemucs_ft", lambda s, d, t: steps.append((s, d, t)))
    assert res["rev"] == 1
    assert sorted(fake.files) == ["cover.jpg", "mix.m4a", "stems/drums.m4a", "stems/vocals.m4a"]
    body = fake.committed
    assert (body["title"], body["artist"], body["duration"], body["model"]) == ("Song", "Band", 12.5, "htdemucs_ft")
    assert body["stems"] == ["vocals", "drums"]
    assert {f["path"]: f["bytes"] for f in body["files"]}["stems/drums.m4a"] == len(b"drums" * 10)
    assert steps[-1] == ("commit", 4, 4)
    assert body["setup"] == {}


def test_setup_travels_with_the_song(tmp_path, monkeypatch):
    import numpy as np
    seed_song(tmp_path, monkeypatch)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path)
    library.write_setup(VID, {"semitones": -3, "tuning": "dropd", "junk": 1})
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    assert fake.committed["setup"] == {"semitones": -3, "tuning": "dropd"}
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    assert cloud.push_setup(VID, {"semitones": 2})
    assert fake.committed["setup"] == {"semitones": 2} and fake.committed["files"]
    other = tmp_path / "other"
    other.mkdir()
    monkeypatch.setattr(library, "LIBRARY_DIR", other)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", other)
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.zeros((2, 4410), dtype="float32"))
    monkeypatch.setattr(cloud.pipeline, "peaks", lambda s: np.ones(8, dtype="float32"))
    cloud.download(cloud_for(fake), VID)
    assert library.read_setup(VID) == {"semitones": 2}
    # Another device adds skips to the shared setup: the next pull takes them, this copy being unchanged since sync.
    other_setup = {"semitones": 2, "skips": [{"s": 10.0, "e": 30.0}]}
    cloud_for(fake).commit(VID, {**fake.committed, "setup": other_setup})
    assert cloud.pull_setup(VID) == other_setup
    assert library.read_setup(VID) == other_setup
    assert cloud.pull_setup(VID) is None  # already synced at this revision
    # A diverged local copy wins over the cloud's and is pushed back instead of overwritten.
    library.write_setup(VID, {"semitones": 5})
    assert cloud.pull_setup(VID) == {"semitones": 5}
    assert fake.committed["setup"] == {"semitones": 5}


def test_setup_changes_from_two_devices_are_joined(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    library.write_setup(VID, {"semitones": 1, "tuning": "std"})
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    skips = [{"s": 10.0, "e": 30.0}]

    def elsewhere(setup):
        cloud_for(fake).commit(VID, {**fake.committed, "setup": setup})

    # another device marks a skip while the key is changed here: both stay
    elsewhere({"semitones": 1, "tuning": "std", "skips": skips})
    library.write_setup(VID, {"semitones": 4, "tuning": "std"})
    assert cloud.push_setup(VID, {"semitones": 4, "tuning": "std"})
    assert fake.committed["setup"] == library.read_setup(VID) == {"semitones": 4, "tuning": "std", "skips": skips}
    # removing the skips here removes them for everybody, and is not undone by the next look
    library.write_setup(VID, {"semitones": 4, "tuning": "std"})
    assert cloud.push_setup(VID, {"semitones": 4, "tuning": "std"})
    assert "skips" not in fake.committed["setup"] and cloud.pull_setup(VID) is None
    # uploading the song again keeps the skips made elsewhere
    elsewhere({"semitones": 4, "tuning": "std", "skips": skips})
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    assert fake.committed["setup"]["skips"] == library.read_setup(VID)["skips"] == skips


def test_skip_nothing_survives_a_cloud_that_drops_empty_lists(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    library.write_setup(VID, {"semitones": 1, "skips": []})
    assert cloud.push_setup(VID, {"semitones": 1, "skips": []})
    fake.committed["setup"].pop("skips", None)  # what an older server stores
    cloud.pull_setup(VID)
    assert library.read_setup(VID) == {"semitones": 1, "skips": []}
    library.write_setup(VID, {"semitones": 3, "skips": []})
    assert cloud.push_setup(VID, {"semitones": 3, "skips": []})
    assert library.read_setup(VID) == {"semitones": 3, "skips": []}


def test_a_setup_never_synced_here_does_not_wipe_the_shared_skips(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    skips = [{"s": 10.0, "e": 30.0}]
    cloud_for(fake).commit(VID, {**fake.committed, "setup": {"semitones": 1, "skips": skips}})
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    (tmp_path / VID / "setup-sync.json").unlink()
    library.write_setup(VID, {"semitones": 2})
    assert cloud.pull_setup(VID) == fake.committed["setup"] == {"semitones": 2, "skips": skips}


def test_push_tab_sends_only_the_tab_and_keeps_the_rest(tmp_path, monkeypatch):
    from prismix import tabdata

    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    assert not cloud.push_tab(VID)  # no tab yet: nothing to share
    tab = {"found": True, "source": "file", "tracks": {"guitar": {"kind": "guitar", "name": "Solo", "bars": [], "source": "file", "label": "a.gp"}}}
    monkeypatch.setattr(tabdata, "read", lambda v: tab)
    fake.puts.clear()
    assert cloud.push_tab(VID)
    assert fake.puts == ["tab.json"]
    paths = {f["path"] for f in fake.committed["files"]}
    assert paths == {"cover.jpg", "mix.m4a", "stems/drums.m4a", "stems/vocals.m4a", "tab.json"}
    fake.puts.clear()
    assert cloud.push_tab(VID) and fake.puts == []  # the same tab again is not uploaded twice


def test_pull_tab_adopts_changes_only_when_nothing_is_lost(tmp_path, monkeypatch):
    from prismix import tabdata

    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    bar = {"len": 1.0, "n": [[0.0, 1.0, [[0, 5]]]]}
    web = {"kind": "guitar", "name": "G", "tuning": [64], "bars": [{"len": 1.0, "n": []}], "source": "songsterr"}
    mine = {"found": True, "source": "songsterr", "map": [0], "tracks": {"guitar": web}}
    theirs = {"found": True, "source": "songsterr", "map": [0], "tracks": {
        "guitar": web, "guitar2": {"kind": "guitar", "name": "Solo", "tuning": [64], "bars": [bar], "source": "file", "label": "a.gp", "edited": True}}}
    store = {"tab": theirs}

    def read(v):
        tab = json.loads(json.dumps(store["tab"]))
        synced = tabdata.read_synced(v)
        for p in tab["tracks"].values():
            if tabdata._shared(tab, p) and tabdata._sig(p) in synced:
                p["synced"] = True
        return tab

    monkeypatch.setattr(tabdata, "_raw", lambda v: store["tab"])
    monkeypatch.setattr(tabdata, "_save", lambda v, d: store.__setitem__("tab", d))
    monkeypatch.setattr(tabdata, "read", read)

    def again():
        cloud._tab_seen.clear()
        cloud._tab_tried.clear()

    assert cloud.push_tab(VID)  # another device shares its tab
    assert tabdata.read(VID)["tracks"]["guitar2"]["synced"] and "synced" not in json.loads(fake.files["tab.json"])["tracks"]["guitar2"]
    store["tab"] = mine
    tabdata.write_synced(VID, set())
    again()
    assert cloud.pull_tab(VID)  # the cloud has a file this computer lacks
    assert list(store["tab"]["tracks"]) == ["guitar", "guitar2"] and "edited" not in store["tab"]["tracks"]["guitar2"]
    assert tabdata._read_edits(VID)["guitar2"]["bars"] == [bar]  # carried over as an edit, so it can be reverted here
    assert not cloud.pull_tab(VID)  # throttled
    again()
    assert not cloud.pull_tab(VID)  # identical now: nothing to take
    # the other device edits the part again: this computer has no unsynced work, so it follows
    newer = json.loads(json.dumps(theirs))
    newer["tracks"]["guitar2"]["bars"] = [{"len": 1.0, "n": [[0.0, 1.0, [[0, 7]]]]}]
    store["tab"] = newer
    assert cloud.push_tab(VID)
    store["tab"] = json.loads(json.dumps(theirs))
    tabdata.write_synced(VID, tabdata.shared_sigs(theirs))
    again()
    assert cloud.pull_tab(VID) and store["tab"]["tracks"]["guitar2"]["bars"] == [bar]  # the file underneath stays, the edit changes
    assert tabdata._read_edits(VID)["guitar2"]["bars"][0]["n"][0][2] == [[0, 7]]
    # work here the cloud has not seen is never overwritten
    other = {"kind": "guitar", "name": "Mine", "tuning": [64], "bars": [{"len": 1.0, "n": [[0.0, 1.0, [[0, 9]]]]}], "source": "file", "label": "b.gp"}
    store["tab"] = {**mine, "tracks": {"guitar": web, "guitar2": other}}
    tabdata.write_synced(VID, set())
    again()
    assert not cloud.pull_tab(VID) and store["tab"]["tracks"]["guitar2"]["label"] == "b.gp"


def test_republish_skips_unchanged_files(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    fake.puts.clear()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    assert fake.puts == []


def test_publish_needs_a_processed_song(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    with pytest.raises(cloud.CloudError, match="not processed"):
        cloud.publish(cloud_for(FakeCloud()), VID, "htdemucs_ft")


def test_publisher_reports_errors_and_done(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    pub = cloud.Publisher()
    jid = pub.start(cloud_for(FakeCloud()), VID, "htdemucs_ft")
    for _ in range(100):
        if pub.get(jid)["state"] != "running":
            break
        time.sleep(0.05)
    assert pub.get(jid)["state"] == "done"


def test_publish_can_be_cancelled(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    fake = FakeCloud()
    pub = cloud.Publisher()
    gate = threading.Event()
    real_put = cloud.Cloud.put_file

    def slow_put(self, *a, **kw):
        gate.wait(2)
        return real_put(self, *a, **kw)

    monkeypatch.setattr(cloud.Cloud, "put_file", slow_put)
    jid = pub.start(cloud_for(fake), VID, "htdemucs_ft")
    assert pub.cancel(jid)
    gate.set()
    for _ in range(100):
        if pub.get(jid)["state"] != "running":
            break
        time.sleep(0.05)
    assert pub.get(jid)["state"] == "error" and pub.get(jid)["error"] == "Cancelled"
    assert fake.committed is None
    assert not pub.cancel(jid)


# ── the desktop's own API ──

@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud, "CRED_FILE", tmp_path / "cred.json")
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path / "lib")
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path / "lib")
    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path / "lib")
    fake = FakeCloud()
    real = cloud.Cloud
    monkeypatch.setattr(cloud, "Cloud", lambda url, token, **kw: real(url, token, transport=httpx.MockTransport(fake)))
    with TestClient(server.create_app()) as c:
        c.fake = fake
        yield c


def test_invite_issues_a_member_link(api):
    assert api.post("/api/cloud/invite", json={"label": "Vasya"}).status_code == 401  # not signed in
    api.post("/api/cloud/login", json={"link": LINK})
    r = api.post("/api/cloud/invite", json={"label": "Vasya"})
    assert r.status_code == 200 and r.json()["link"] == f"https://band.test/join?t={'C' * 43}"
    assert api.fake.invited == "Vasya"
    assert cloud.parse_credential(r.json()["link"])[1] == "C" * 43


def test_invite_on_an_old_cloud_says_so():
    cl = cloud.Cloud("https://band.test", TOKEN, transport=httpx.MockTransport(lambda req: httpx.Response(404)))
    with pytest.raises(cloud.CloudError, match="cannot issue invites"):
        cl.invite()


def test_login_flow_and_proxy(api):
    assert api.get("/api/cloud").json() == {"signedIn": False, "host": "", "band": cloud.band_for(""), "defaultHost": next(iter(cloud.BANDS))}
    assert api.get("/api/cloud/index").status_code == 401
    assert api.post("/api/cloud/login", json={"link": "short"}).status_code == 400
    assert api.post("/api/cloud/login", json={"link": f"https://band.test/join?t={'B' * 43}"}).status_code == 401
    r = api.post("/api/cloud/login", json={"link": LINK})
    assert r.json() == {"signedIn": True, "host": "band.test", "band": cloud.band_for("band.test"), "defaultHost": "band.test"}
    assert TOKEN not in json.dumps(api.get("/api/cloud").json())
    assert api.get("/api/cloud/index").json()["songs"][0]["id"] == VID
    r = api.get(f"/api/cloud/files/{VID}/mix.m4a", headers={"range": "bytes=2-5"})
    assert (r.status_code, r.content, r.headers["content-range"]) == (206, b"2345", "bytes 2-5/10")
    assert api.get(f"/api/cloud/files/{VID}/../x").status_code in (400, 404)
    assert api.get("/api/cloud/files/short/mix.m4a").status_code == 404
    assert api.post("/api/cloud/logout").json()["signedIn"] is False
    assert api.get("/api/cloud/index").status_code == 401


def test_publish_endpoint(api, tmp_path, monkeypatch):
    seed_song(tmp_path / "lib", monkeypatch)
    api.post("/api/cloud/login", json={"link": LINK})
    assert api.post("/api/cloud/publish", json={"videoId": VID, "model": "mix"}).status_code == 404
    job = api.post("/api/cloud/publish", json={"videoId": VID, "model": "htdemucs_ft"}).json()["job"]
    for _ in range(100):
        st = api.get(f"/api/cloud/publish/{job}").json()
        if st["state"] != "running":
            break
        time.sleep(0.05)
    assert st["state"] == "done" and st["result"]["rev"] == 1


def test_cloud_api_is_for_this_computer_only(api, monkeypatch):
    from prismix import band
    monkeypatch.setattr(band, "is_loopback", lambda h: False)
    for method, path in [("get", "/api/cloud"), ("get", "/api/cloud/index"), ("post", "/api/cloud/logout")]:
        assert getattr(api, method)(path).status_code == 403


# ── sync: cloud songs become ordinary library songs ──

def _committed(fake, stems=("vocals", "drums")):
    files = [{"path": f"stems/{n}.m4a", "sha256": hashlib.sha256(b"x" + n.encode()).hexdigest(), "size": 1 + len(n)} for n in stems]
    for n in stems:
        fake.files[f"stems/{n}.m4a"] = b"x" + n.encode()
    fake.committed = {"id": VID, "title": "T", "artist": "A", "stems": list(stems), "files": files}


def test_band_for_registry():
    assert cloud.band_for("band.deltaclans.win")["name"] == "TigerKiss"
    assert cloud.band_for("elsewhere.example") == {"name": "Band cloud", "logo": ""}


def test_download_builds_a_local_song(tmp_path, monkeypatch):
    import numpy as np
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.zeros((2, 4410), dtype="float32"))
    monkeypatch.setattr(cloud.pipeline, "peaks", lambda s: np.ones(8, dtype="float32"))
    fake = FakeCloud()
    _committed(fake)
    out = cloud.download(cloud_for(fake), VID)
    meta = library.read_meta(VID, out["model"])
    assert [s["name"] for s in meta["stems"]] == ["vocals", "drums"]
    assert (tmp_path / VID / "info.json").is_file()
    assert not list(tmp_path.glob("*.partial"))
    assert cloud.download(cloud_for(fake), VID) == out  # already local: nothing refetched


def test_download_rejects_a_corrupt_file(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path)
    fake = FakeCloud()
    _committed(fake)
    fake.files["stems/vocals.m4a"] = b"tampered"
    with pytest.raises(cloud.CloudError):
        cloud.download(cloud_for(fake), VID)
    assert not list(tmp_path.iterdir())


def test_download_endpoint_reaches_library_after_retry(api, monkeypatch):
    import numpy as np

    api.post("/api/cloud/login", json={"link": LINK})
    _committed(api.fake)

    def run():
        job = api.post("/api/cloud/download", json={"videoId": VID}).json()["job"]
        for _ in range(100):
            status = api.get(f"/api/cloud/publish/{job}").json()
            if status["state"] != "running":
                return status
            time.sleep(0.02)
        pytest.fail("download did not finish")

    def fail(path):
        raise cloud.pipeline.PipelineError("Could not decode the downloaded audio")

    monkeypatch.setattr(cloud.pipeline, "decode", fail)
    assert run()["error"] == "Could not decode the downloaded audio"
    assert not api.get("/api/library").json()
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.ones((2, 4410), dtype="float32"))
    assert run()["state"] == "done"
    assert [item["id"] for item in api.get("/api/library").json()] == [VID]


def test_download_endpoint_validates_id(api):
    api.post("/api/cloud/login", json={"link": LINK})
    assert api.post("/api/cloud/download", json={"video_id": "../x"}).status_code in (404, 422)


def test_download_never_touches_a_song_already_in_the_library(tmp_path, monkeypatch):
    seed_song(tmp_path, monkeypatch)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path)
    fake = FakeCloud()
    _committed(fake)
    before = {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    cloud.download(cloud_for(fake), VID)
    assert {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()} == before


def test_download_repairs_partial_library_with_real_aac(tmp_path, monkeypatch):
    root = tmp_path / "Моя музыка"
    monkeypatch.setattr(library, "LIBRARY_DIR", root)
    monkeypatch.setattr(cloud, "LIBRARY_DIR", root)
    folder = root / VID
    model = folder / cloud.DEFAULT_MODEL
    model.mkdir(parents=True)
    (folder / "info.json").write_text('{"title":"Моя песня"}', "utf-8")
    (folder / "source.wav").write_bytes(b"keep")
    (model / "meta.json").write_text('{"stems":[{"file":"missing.m4a"}]}')
    fake = FakeCloud()
    _committed(fake)
    audio = tmp_path / "tone.m4a"
    subprocess.run([cloud.pipeline.ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi", "-i",
                    "sine=frequency=440:duration=0.1", "-c:a", "aac", str(audio)], check=True)
    for entry in fake.committed["files"]:
        fake.files[entry["path"]] = audio.read_bytes()
        entry["sha256"] = cloud.sha256(audio.read_bytes())
    cloud.download(cloud_for(fake), VID)
    song, = library.list_library()
    assert song["id"] == VID and song["title"] == "Моя песня"
    assert song["fromCloud"] is True
    assert (folder / "source.wav").read_bytes() == b"keep"
    assert max(library.read_meta(VID, cloud.DEFAULT_MODEL)["stems"][0]["peaks"]) > 0


def test_download_retries_windows_sharing_violation(tmp_path, monkeypatch):
    src = tmp_path / "new"
    src.mkdir()
    original = type(src).replace
    attempts = []

    def locked(path, dest):
        attempts.append(path)
        if len(attempts) < 3:
            raise PermissionError("sharing violation")
        return original(path, dest)

    monkeypatch.setattr(type(src), "replace", locked)
    monkeypatch.setattr(cloud.time, "sleep", lambda seconds: None)
    cloud._move(src, tmp_path / "final")
    assert len(attempts) == 3 and (tmp_path / "final").is_dir()


def test_delete_song():
    fake = FakeCloud()
    cloud_for(fake).delete_song(VID)
    assert fake.deleted == VID


# ── playlists travel through the cloud ──

PID = "0123456789"


def _pl(pid=PID, name="Set", updated=100.0, items=(VID,)):
    return {"id": pid, "name": name, "source": "", "updated": updated, "items": [{"id": i, "title": "T", "channel": "", "duration": 0} for i in items]}


@pytest.fixture
def pl_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path / "lib")
    return tmp_path


def test_merge_newest_wins_and_deletion_sticks():
    old, new = _pl(updated=1, name="Old"), _pl(updated=2, name="New")
    assert playlists.merge([old], [new])[0]["name"] == "New"
    assert playlists.merge([new], [old])[0]["name"] == "New"
    gone = {"id": PID, "deleted": True, "updated": 3}
    assert playlists.merge([new], [gone], now=4) == [gone]  # a later deletion beats an earlier edit
    assert playlists.merge([_pl(updated=4)], [gone], now=5)[0]["name"] == "Set"  # a later edit beats the deletion
    assert playlists.merge([gone], [], now=3 + playlists.TOMBSTONE_TTL + 1) == []  # old markers are forgotten
    assert playlists.merge([{"id": "../x"}, "junk"], []) == []


def test_sync_pushes_local_and_pulls_remote(pl_dir):
    fake = FakeCloud()
    fake.pl = [_pl("aaaaaaaaaa", "From phone", 50)]
    mine = playlists.create("From desktop", [{"id": VID}])
    cl = cloud_for(fake)
    assert cloud.sync_playlists(cl)
    assert {p["name"] for p in playlists.list_all()} == {"From phone", "From desktop"}
    assert {p["id"] for p in fake.pl} == {"aaaaaaaaaa", mine["id"]}
    n = fake.pl_rev
    assert cloud.sync_playlists(cl) and fake.pl_rev == n  # nothing changed: nothing sent


def test_deleting_locally_deletes_in_the_cloud(pl_dir):
    fake = FakeCloud()
    fake.pl = []
    pl = playlists.create("X", [])
    cl = cloud_for(fake)
    cloud.sync_playlists(cl)
    assert playlists.delete(pl["id"])
    cloud.sync_playlists(cl)
    assert [p for p in fake.pl if not p.get("deleted")] == []
    assert playlists.list_all() == []


def test_sync_survives_a_concurrent_writer(pl_dir):
    fake = FakeCloud()
    fake.pl = []
    playlists.create("Mine", [])
    real = fake.__call__
    raced = []

    def racing(req):
        if req.method == "PUT" and not raced:  # someone else saves first
            raced.append(1)
            fake.pl = [_pl("bbbbbbbbbb", "Theirs", 5)]
            fake.pl_rev += 1
        return real(req)

    cl = cloud.Cloud("https://band.test", TOKEN, transport=httpx.MockTransport(racing))
    assert cloud.sync_playlists(cl)
    assert {p["name"] for p in fake.pl} == {"Mine", "Theirs"}


def test_sync_is_quiet_without_endpoint_or_credential(pl_dir, tmp_path, monkeypatch):
    assert not cloud.sync_playlists(cloud_for(FakeCloud()))  # older cloud: 404
    assert cloud.playlist_state == "unsupported"
    monkeypatch.setattr(cloud, "CRED_FILE", tmp_path / "none.json")
    assert cloud.sync_playlists_quiet() is False


# ── join codes: the typed way in ──

def code_transport(seen: list):
    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.url.host, json.loads(req.content)))
        if json.loads(req.content)["code"] == "K7M2QX9P":
            return httpx.Response(200, json={"name": "g-1", "token": TOKEN, "link": LINK})
        return httpx.Response(401, json={"error": "unauthorized"})
    return httpx.MockTransport(handler)


def test_code_is_recognised_however_it_is_typed():
    for typed in ["K7M2-QX9P", "k7m2 qx9p", " K7M2QX9P "]:
        assert cloud.normalize_code(typed) == "K7M2QX9P"
    for bad in ["", "K7M2-QX9", "K7M2-QX9PP", "K7M2-QX90", "https://band.test/join?t=" + TOKEN, TOKEN]:
        assert cloud.normalize_code(bad) is None


def test_clean_host_takes_an_address_in_any_form():
    assert cloud.clean_host("band.test") == "https://band.test"
    assert cloud.clean_host(" https://band.test:8443/join ") == "https://band.test:8443"
    for bad in ["", "http://band.test", "ftp://band.test"]:
        with pytest.raises(cloud.CloudError):
            cloud.clean_host(bad)


def test_redeem_trades_a_code_for_a_link():
    seen: list = []
    assert cloud.redeem_code("https://band.test", "k7m2-qx9p", code_transport(seen)) == LINK
    assert seen == [("band.test", {"code": "K7M2QX9P"})]
    with pytest.raises(cloud.CloudError, match="wrong, already used, or expired") as e:
        cloud.redeem_code("https://band.test", "AAAA-AAAA", code_transport(seen))
    assert e.value.status == 401
    with pytest.raises(cloud.CloudError, match="does not look right"):
        cloud.redeem_code("https://band.test", "nope", code_transport(seen))


def test_redeem_on_an_old_cloud_says_so():
    with pytest.raises(cloud.CloudError, match="does not take codes"):
        cloud.redeem_code("https://band.test", "K7M2-QX9P", httpx.MockTransport(lambda req: httpx.Response(404)))


def test_sign_in_with_a_code(api):
    seen: list = []
    cloud.accept_link("K7M2-QX9P", "band.test", code_transport(seen))
    assert cloud.load_credential() == ("https://band.test", TOKEN)
    assert seen[0][0] == "band.test"


def test_sign_in_with_a_wrong_code_saves_nothing(api):
    with pytest.raises(cloud.CloudError):
        cloud.accept_link("AAAA-AAAA", "band.test", code_transport([]))
    assert cloud.load_credential() is None


def test_code_without_an_address_goes_to_the_known_band(api):
    seen: list = []
    cloud.accept_link("K7M2-QX9P", "", code_transport(seen))
    assert seen[0][0] == next(iter(cloud.BANDS))


def test_make_a_code_for_somebody_else(api):
    assert api.post("/api/cloud/invite", json={"label": "V", "kind": "code"}).status_code == 401  # not signed in
    api.post("/api/cloud/login", json={"link": LINK})
    r = api.post("/api/cloud/invite", json={"label": "V", "kind": "code"})
    assert r.status_code == 200 and r.json() == {"code": "K7M2-QX9P"}
    assert api.post("/api/cloud/invite", json={"kind": "bogus"}).status_code == 422


# ── a clicked link reaches the app that is already open ──

def test_open_link_hands_a_prismix_link_to_the_window(api, monkeypatch):
    from prismix import desktop

    got = threading.Event()
    seen = []
    monkeypatch.setattr(desktop, "open_link", lambda link: (seen.append(link), got.set()))
    r = api.post("/api/app-link", json={"link": f"prismix://join?o=https%3A%2F%2Fband.test&t={TOKEN}"})
    assert r.status_code == 200 and r.json() == {"ok": True, "app": "prismix"}
    assert got.wait(2) and seen[0].startswith("prismix://join")
    assert api.post("/api/app-link", json={"link": "https://evil.test/"}).status_code == 400


def test_second_launch_forwards_its_link_and_stale_files_are_ignored(tmp_path, monkeypatch):
    from prismix import desktop

    monkeypatch.setattr(desktop, "RUNNING", tmp_path / "running.json")
    assert desktop.forward_to_running(["prismix://join?t=x"]) is False  # nothing is running
    (tmp_path / "running.json").write_text(json.dumps({"port": 9, "pid": 1}))
    assert desktop.forward_to_running(["prismix://join?t=x"]) is False  # a leftover file: nobody answers on that port
    posted = []

    def fake_post(url, json=None, timeout=None):  # noqa: A002
        posted.append((url, json))
        return httpx.Response(200, json={"ok": True, "app": "prismix"})

    monkeypatch.setattr(httpx, "post", fake_post)
    assert desktop.forward_to_running(["prismix://join?t=x", "prismix://song/dQw4w9WgXcQ"]) is True
    assert [p[0] for p in posted] == ["http://127.0.0.1:9/api/app-link"] * 2


# ── the windowed desktop build ──

def test_a_windowed_build_gets_streams_to_print_to(tmp_path, monkeypatch):
    import sys

    from prismix import desktop

    monkeypatch.setattr(desktop, "DATA_DIR", tmp_path)
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    monkeypatch.setattr(sys, "stdin", None)
    desktop.ensure_streams()
    print("Привет")
    print("warn", file=sys.stderr)
    sys.stdout.flush()
    assert "Привет" in (tmp_path / "prismix-console.log").read_text("utf-8")
    assert sys.stdin.read() == ""
    sys.stdout.close()  # the sink is ours; the real streams come back with monkeypatch


def test_the_js_api_exposes_no_public_window():
    from prismix.nowplaying import NowPlaying

    assert not [n for n in vars(NowPlaying()) if not n.startswith("_")]


def test_a_playlist_link_from_an_old_cloud_is_never_passed_on():
    def handler(request):  # an older server: ignores "playlist" and answers with a plain member link
        return httpx.Response(200, json={"name": "x", "link": "https://c.example/join?t=" + "t" * 43})

    c = cloud.Cloud("https://c.example", "k" * 43, transport=httpx.MockTransport(handler))
    with pytest.raises(cloud.CloudError):
        c.invite("Mine", playlist="p1")
    assert c.invite("Mine").startswith("https://")  # a normal invite still works


def test_a_scoped_invite_asks_the_cloud_for_one_playlist():
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"link": "https://c.example/join?t=" + "t" * 43, "scoped": True, "code": "ABCD-EFGH"})

    c = cloud.Cloud("https://c.example", "k" * 43, transport=httpx.MockTransport(handler))
    assert c.invite("Mine", playlist="p1").startswith("https://") and seen["playlist"] == "p1"
    assert c.invite_code("Mine", playlist="p1") == "ABCD-EFGH"


def test_a_guest_pulls_the_playlist_and_never_writes(monkeypatch):
    from prismix import playlists

    puts = []

    def handler(request):
        if request.method == "PUT":
            puts.append(1)
            return httpx.Response(403)
        if request.url.path.endswith("whoami"):
            return httpx.Response(200, json={"role": "guest", "playlist": "p1"})
        return httpx.Response(200, json={"rev": "r", "playlists": []})

    monkeypatch.setattr(playlists, "absorb", lambda remote: [{"id": "p1", "name": "x", "items": []}])
    c = cloud.Cloud("https://c.example", "k" * 43, transport=httpx.MockTransport(handler))
    assert cloud.sync_playlists(c) is True and not puts


def test_recorded_stems_reach_the_cloud_and_leave_it_when_deleted(tmp_path, monkeypatch):
    import numpy as np

    from prismix import recordings

    seed_song(tmp_path, monkeypatch)
    mdir = tmp_path / VID / "htdemucs_ft"
    meta = json.loads((mdir / "meta.json").read_text())
    meta["duration"] = 2.0
    (mdir / "meta.json").write_text(json.dumps(meta))
    monkeypatch.setattr(cloud.pipeline, "encode_flac", lambda s, dest: dest.write_bytes(b"flac"))
    monkeypatch.setattr(cloud.pipeline, "peaks", lambda s: np.ones(8, dtype="float32"))
    fake = FakeCloud()
    cloud.publish(cloud_for(fake), VID, "htdemucs_ft")
    monkeypatch.setattr(cloud, "current", lambda: cloud_for(fake))
    added = recordings.add_midi(VID, "htdemucs_ft", "keys", "Verse", [(60, 0.1, 0.9)])["stems"][-1]["name"]
    fake.puts.clear()
    assert cloud.push_stems(VID, "htdemucs_ft")
    assert fake.puts == [f"stems/{added}.m4a"]  # only the new stem is sent
    assert fake.committed["stems"] == ["vocals", "drums", added]
    assert f"stems/{added}.m4a" in {f["path"] for f in fake.committed["files"]}
    # the mix of the song does not take your take in
    assert fake.files["mix.m4a"] == b"vocals+drums" * 10

    recordings.remove(VID, "htdemucs_ft", added)
    assert cloud.push_stems(VID, "htdemucs_ft")
    assert fake.committed["stems"] == ["vocals", "drums"]
    assert {f["path"] for f in fake.committed["files"]} == {"cover.jpg", "mix.m4a", "stems/drums.m4a", "stems/vocals.m4a"}


def test_a_downloaded_song_keeps_its_recorded_stems_marked(tmp_path, monkeypatch):
    import numpy as np

    monkeypatch.setattr(cloud, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.zeros((2, 4410), dtype="float32"))
    monkeypatch.setattr(cloud.pipeline, "peaks", lambda s: np.ones(8, dtype="float32"))
    fake = FakeCloud()
    _committed(fake, ("vocals", "rec_verse_3fa9"))
    cloud.download(cloud_for(fake), VID)
    stems = {s["name"]: s for s in library.read_meta(VID, fake.committed.get("model") or "htdemucs_ft")["stems"]}
    assert stems["rec_verse_3fa9"]["recorded"] and stems["rec_verse_3fa9"]["label"] == "verse"
    assert "recorded" not in stems["vocals"]


def test_sync_voices_only_transfers_vocal_parts_and_preserves_local_tracks(tmp_path, monkeypatch):
    import numpy as np

    from prismix import voices

    fake = FakeCloud()
    cl = cloud_for(fake)
    model = "htdemucs_ft"
    seed_song(tmp_path, monkeypatch)
    cloud.publish(cl, VID, model)
    old = dict(fake.files)
    fake.puts.clear()
    seed_song(tmp_path / "singer", monkeypatch, stems=("vocals_male", "vocals_female", "drums"))
    assert cloud.sync_voices(cl, VID, model)["changed"]
    assert fake.puts == ["stems/vocals_male.m4a", "stems/vocals_female.m4a"]
    assert fake.committed["stems"] == ["vocals_male", "vocals_female", "drums"]
    assert "stems/vocals.m4a" not in {f["path"] for f in fake.committed["files"]}
    assert all(fake.files[n] == old[n] for n in ["mix.m4a", "cover.jpg", "stems/drums.m4a"])
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.ones((2, 4410), dtype="float32"))

    def index():
        return cloud.voice_updates(cl, [{"id": VID, "models": [model], "rev": fake.rev}])[0]

    assert index()["voiceCheck"] == model
    assert cloud.sync_voices(cl, VID, model)["changed"]
    assert "voiceCheck" not in index()
    assert voices.status(VID, model)["singers"]
    assert [s["file"] for s in library.read_meta(VID, model)["stems"]] == ["vocals_male.m4a", "vocals_female.m4a", "drums.flac"]
    assert (tmp_path / VID / model / "vocals.flac").is_file()
    assert not cloud.sync_voices(cl, VID, model)["changed"]


def test_damaged_cloud_vocal_part_keeps_local_mix(tmp_path, monkeypatch):
    fake = FakeCloud()
    seed_song(tmp_path, monkeypatch)
    _committed(fake, stems=("vocals_lead", "vocals_backing", "drums"))
    fake.committed["model"] = model = "htdemucs_ft"
    fake.files["stems/vocals_lead.m4a"] = b"damaged"
    before = library.read_meta(VID, model)
    with pytest.raises(cloud.CloudError, match="damaged"):
        cloud.sync_voices(cloud_for(fake), VID, model)
    assert library.read_meta(VID, model) == before


def test_download_upgrades_existing_vocals_without_replacing_mix(tmp_path, monkeypatch):
    import numpy as np

    cl = cloud_for(FakeCloud())
    model = "htdemucs_ft"
    seed_song(tmp_path / "mac", monkeypatch, stems=("vocals_lead", "vocals_backing", "drums"))
    cloud.publish(cl, VID, model)
    seed_song(tmp_path / "windows", monkeypatch)
    folder = library.model_dir(VID, model)
    monkeypatch.setattr(cloud.pipeline, "decode", lambda path: np.ones((2, 4410), dtype="float32"))
    cloud.download(cl, VID)
    assert cloud._vocal_names(library.read_meta(VID, model)) == ["vocals_lead", "vocals_backing"]
    assert (folder / "drums.flac").read_bytes() == b"x"
    assert (folder / "vocals.flac").read_bytes() == b"x"
