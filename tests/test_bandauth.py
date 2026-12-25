import hashlib
import importlib.util
import json
import threading
from pathlib import Path

import httpx
import pytest

SPEC = importlib.util.spec_from_file_location("bandauth", Path(__file__).parent.parent / "server" / "bandauth.py")
bandauth = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bandauth)

ADMIN = "a" * 43


@pytest.fixture()
def cloud(tmp_path):
    (tmp_path / "state").mkdir()
    (tmp_path / "state" / "tokens.json").write_text(
        json.dumps({"admin_sha256": hashlib.sha256(ADMIN.encode()).hexdigest(), "members": []}))
    app = bandauth.App(tmp_path / "data", tmp_path / "state")
    srv = bandauth.Server(("127.0.0.1", 0), bandauth.make_handler(app))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    client = httpx.Client(base_url=f"http://127.0.0.1:{srv.server_address[1]}")
    yield client, app
    srv.shutdown()
    client.close()


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def issue(client, token, label=None):
    return client.post("/api/v1/members", headers=bearer(token), json={"label": label} if label else None)


def test_admin_link_is_not_an_invite(cloud):
    client, _ = cloud
    r = client.get("/join", params={"t": ADMIN})
    assert r.status_code == 403 and "admin" in r.json()["error"]


def test_join_tells_member_admin_and_stranger_apart(cloud):
    # Current Android builds ask GET /join. Prismix 0.70.1, still the published
    # app, instead commits song AAAAAAAAAAA: 403 means a member, 400 the admin token.
    client, _ = cloud
    member = issue(client, ADMIN).json()["link"].split("t=")[1]
    assert client.get("/join", params={"t": member}).status_code == 200
    assert client.get("/join", params={"t": ADMIN}).status_code == 403
    assert client.get("/join", params={"t": "c" * 43}).status_code == 401
    assert client.post("/api/v1/songs/AAAAAAAAAAA/commit", headers=bearer(member), json={}).status_code == 403
    assert client.post("/api/v1/songs/AAAAAAAAAAA/commit", headers=bearer(ADMIN), json={}).status_code == 400


def test_admin_issues_a_member_link_that_joins(cloud):
    client, app = cloud
    r = issue(client, ADMIN, "Vasya")
    assert r.status_code == 200
    body = r.json()
    assert body["name"].startswith("Vasya-")
    token = body["link"].split("t=")[1]
    assert body["link"].endswith(f"/join?t={token}")
    assert app.tokens.lookup(token) == (body["name"], "member")
    assert client.get("/join", params={"t": token}).status_code == 200


def test_a_member_can_issue_but_not_delete(cloud):
    client, app = cloud
    first = issue(client, ADMIN).json()["link"].split("t=")[1]
    second = issue(client, first, "friend")
    assert second.status_code == 200
    stored = {m["name"]: m for m in app.tokens._data["members"]}
    assert stored[second.json()["name"]]["invited_by"] == app.tokens.lookup(first)[0]
    assert client.delete("/api/v1/songs/AAAAAAAAAAA", headers=bearer(first)).status_code == 403


def test_anonymous_cannot_issue(cloud):
    client, _ = cloud
    assert client.post("/api/v1/members").status_code == 401
    assert issue(client, "b" * 43).status_code == 401


def test_a_refused_write_says_it_closes_the_connection(cloud):
    # the server drops the connection after refusing a write it did not read; a keep-alive client must be told, not left to race it
    client, _ = cloud
    r = client.post("/api/v1/members")
    assert r.status_code == 401 and r.headers.get("connection") == "close"


def test_label_is_sanitised(cloud):
    client, _ = cloud
    name = issue(client, ADMIN, "../../é x!").json()["name"]
    assert bandauth.NAME_RE.match(name)


def test_issuing_is_limited_per_issuer(cloud):
    client, _ = cloud
    for _ in range(bandauth.INVITES_PER_HOUR):
        assert issue(client, ADMIN).status_code == 200
    assert issue(client, ADMIN).status_code == 429


def make_code(client, token, label=None):
    r = client.post("/api/v1/members", headers=bearer(token), json={"kind": "code", **({"label": label} if label else {})})
    assert r.status_code == 200
    return r.json()["code"]


def test_a_code_trades_for_a_member_once(cloud):
    client, app = cloud
    code = make_code(client, ADMIN, "Petya")
    assert bandauth.normalize_code(code) and len(code) == 9 and code[4] == "-"
    assert app.tokens.members() == []  # no member exists until the code is used
    r = client.post("/api/v1/redeem", json={"code": code.lower().replace("-", " ")})
    assert r.status_code == 200
    body = r.json()
    assert body["name"].startswith("Petya-") and body["link"].endswith(f"/join?t={body['token']}")
    assert app.tokens.lookup(body["token"]) == (body["name"], "member")
    assert client.get("/join", params={"t": body["token"]}).status_code == 200
    assert client.post("/api/v1/redeem", json={"code": code}).status_code == 401  # spent


def test_a_member_may_make_a_code_for_somebody_else(cloud):
    client, app = cloud
    member = issue(client, ADMIN).json()["link"].split("t=")[1]
    got = client.post("/api/v1/redeem", json={"code": make_code(client, member)}).json()
    stored = {m["name"]: m for m in app.tokens._data["members"]}
    assert stored[got["name"]]["invited_by"] == app.tokens.lookup(member)[0]


def test_codes_expire_and_are_stored_hashed(cloud):
    client, app = cloud
    code = make_code(client, ADMIN)
    assert code.replace("-", "") not in json.dumps(app.tokens._data)
    assert app.tokens.redeem(code, now=__import__("time").time() + bandauth.CODE_TTL + 5) is None


def test_wrong_codes_are_refused_and_rate_limited(cloud):
    client, _ = cloud
    assert client.post("/api/v1/redeem", json={"code": "nonsense"}).status_code == 401
    assert client.post("/api/v1/redeem", content=b"not json").status_code == 400
    for _ in range(12):
        client.post("/api/v1/redeem", json={"code": "AAAA-AAAA"})
    assert client.post("/api/v1/redeem", json={"code": "AAAA-AAAA"}).status_code == 429


def test_anonymous_cannot_make_a_code(cloud):
    client, _ = cloud
    assert client.post("/api/v1/members", json={"kind": "code"}).status_code == 401


def _songs_and_playlists(client, app):
    for sid, title in (("AAAAAAAAAAB", "One"), ("AAAAAAAAAAC", "Two")):
        d = app.library.songs / sid
        d.mkdir(parents=True)
        (d / "manifest.json").write_text(json.dumps({"title": title, "files": [], "models": []}))
    app.library.regenerate_index()
    pls = [{"id": "p1", "name": "Mine", "items": [{"id": "AAAAAAAAAAB"}]}, {"id": "p2", "name": "Other", "items": [{"id": "AAAAAAAAAAC"}]}]
    assert client.put("/api/v1/playlists.json", headers=bearer(ADMIN), json={"playlists": pls}).status_code == 200


def _guest(client, playlist="p1"):
    r = client.post("/api/v1/members", headers=bearer(ADMIN), json={"label": "Friend", "playlist": playlist})
    assert r.status_code == 200
    return r.json()["link"].split("t=")[1]


def test_a_guest_sees_only_their_playlist(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    g = _guest(client)
    assert client.get("/join", params={"t": g}).status_code == 200
    who = client.get("/api/v1/whoami", headers=bearer(g)).json()
    assert who["role"] == "guest" and who["playlist"] == "p1"
    assert [s["id"] for s in client.get("/api/v1/index.json", headers=bearer(g)).json()["songs"]] == ["AAAAAAAAAAB"]
    assert [p["id"] for p in client.get("/api/v1/playlists.json", headers=bearer(g)).json()["playlists"]] == ["p1"]
    # a member still sees everything
    member = issue(client, ADMIN).json()["link"].split("t=")[1]
    assert len(client.get("/api/v1/index.json", headers=bearer(member)).json()["songs"]) == 2


def test_a_guest_reads_only_the_songs_of_their_playlist(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    g = _guest(client)
    h = bearer(g)
    me = (g.split("-")[0] and next(m["name"] for m in app.tokens.members() if m["playlist"]), "guest")
    for path in ("/api/v1/songs/AAAAAAAAAAB/manifest.json", "/files/AAAAAAAAAAB/x.m4a"):
        assert bandauth.decide(app, "GET", path, me, 200)[0] == 200
    assert bandauth.decide(app, "GET", "/files/AAAAAAAAAAC/x.m4a", me, 200)[0] == 403
    assert client.get("/api/v1/songs/AAAAAAAAAAB/bundle.zip", headers=h).status_code != 403
    assert client.get("/api/v1/songs/AAAAAAAAAAC/bundle.zip", headers=h).status_code == 403


def test_a_guest_changes_nothing_and_invites_no_one(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    g = _guest(client)
    h = bearer(g)
    assert client.delete("/api/v1/songs/AAAAAAAAAAB", headers=h).status_code == 403
    assert client.put("/api/v1/playlists.json", headers=h, json={"playlists": []}).status_code == 403
    assert client.put("/api/v1/songs/AAAAAAAAAAB/files/x.json", headers={**h, "X-Sha256": "0" * 64}, content=b"{}").status_code == 403
    assert client.post("/api/v1/songs/AAAAAAAAAAB/commit", headers=h, json={}).status_code == 403
    assert client.post("/api/v1/members", headers=h, json={"label": "x"}).status_code == 403


def test_a_playlist_change_reaches_the_guest(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    g = _guest(client)
    rev, pls = app.playlists_read()
    pls[0]["items"].append({"id": "AAAAAAAAAAC"})
    assert app.playlists_write(pls, rev)
    assert [s["id"] for s in client.get("/api/v1/index.json", headers=bearer(g)).json()["songs"]] == ["AAAAAAAAAAB", "AAAAAAAAAAC"]


def test_a_guest_index_preserves_playlist_order(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    g = _guest(client)
    rev, pls = app.playlists_read()
    pls[0]["items"] = [{"id": "AAAAAAAAAAC"}, {"id": "AAAAAAAAAAB"}]
    assert app.playlists_write(pls, rev)
    body = client.get("/api/v1/index.json", headers=bearer(g)).json()
    assert body["ordered"] is True
    assert [s["id"] for s in body["songs"]] == ["AAAAAAAAAAC", "AAAAAAAAAAB"]
    member = issue(client, ADMIN).json()["link"].split("t=")[1]
    assert "ordered" not in client.get("/api/v1/index.json", headers=bearer(member)).json()


def test_a_guest_code_makes_a_guest_and_an_unknown_playlist_is_refused(cloud):
    client, app = cloud
    _songs_and_playlists(client, app)
    code = client.post("/api/v1/members", headers=bearer(ADMIN), json={"kind": "code", "playlist": "p2"}).json()["code"]
    got = client.post("/api/v1/redeem", json={"code": code}).json()
    who = client.get("/api/v1/whoami", headers=bearer(got["token"])).json()
    assert who["role"] == "guest" and who["playlist"] == "p2"
    assert client.post("/api/v1/members", headers=bearer(ADMIN), json={"playlist": "nope"}).status_code == 404


def test_the_committed_manifest_keeps_the_playing_setup(cloud):
    client, app = cloud
    data = b"{}"
    digest = hashlib.sha256(data).hexdigest()
    h = bearer(ADMIN)
    assert client.put("/api/v1/songs/AAAAAAAAAAA/files/x.json", headers={**h, "X-Sha256": digest}, content=data).status_code == 200
    r = client.post("/api/v1/songs/AAAAAAAAAAA/commit", headers=h, json={
        "id": "AAAAAAAAAAA", "title": "T", "duration": 100,
        "files": [{"path": "x.json", "sha256": digest, "bytes": len(data)}],
        "setup": {"semitones": -2, "junk": 1, "skips": [{"s": 20, "e": 30}, {"s": 10, "e": 25}, {"s": 5, "e": 5.1}, {"s": "x", "e": 9}]},
    })
    assert r.status_code == 200
    assert r.json()["setup"] == {"semitones": -2, "skips": [{"s": 10.0, "e": 30.0}]}
    stored = app.library.live_manifest("AAAAAAAAAAA")
    assert stored["setup"] == {"semitones": -2, "skips": [{"s": 10.0, "e": 30.0}]}
