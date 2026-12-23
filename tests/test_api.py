import json

from fastapi.testclient import TestClient

from prismix import analysis, jobs, library, pipeline, playlists, server

VID = "dQw4w9WgXcQ"


def make_client(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path)
    # a queued job must not load a real model on the seeded stand-in files (that hangs or crashes the interpreter)
    monkeypatch.setattr(jobs.JobManager, "_execute", lambda self, job: job.update("done", 1.0, "Ready"))
    return TestClient(server.create_app())


def seed(tmp_path, model="htdemucs_6s"):
    d = tmp_path / VID / model
    d.mkdir(parents=True)
    (tmp_path / VID / "info.json").write_text(json.dumps({"id": VID, "title": "T", "duration": 5, "added": 1}))
    (d / "meta.json").write_text(json.dumps({"id": VID, "stems": [{"file": "a.flac"}]}))
    (d / "a.flac").write_bytes(b"x")


def test_cached_request_skips_job(tmp_path, monkeypatch):
    seed(tmp_path)
    with make_client(tmp_path, monkeypatch) as c:
        r = c.post("/api/process", json={"url": f"https://youtu.be/{VID}", "model": "htdemucs_6s", "tasks": "stems"})
        assert r.json() == {"cached": True, "videoId": VID, "model": "htdemucs_6s"}
        assert [i["id"] for i in c.get("/api/library").json()] == [VID]


def test_bad_inputs(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        assert c.post("/api/process", json={"url": "https://example.com"}).status_code == 400
        assert c.post("/api/process", json={"url": VID, "model": "nope"}).status_code == 400
        assert c.get("/api/library/..%2f/htdemucs_6s").status_code == 404


def test_delete(tmp_path, monkeypatch):
    seed(tmp_path)
    with make_client(tmp_path, monkeypatch) as c:
        assert c.delete(f"/api/library/{VID}").status_code == 200
        assert c.get("/api/library").json() == []


def test_analyze_unknown_is_404_and_complete_is_cached(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        assert c.post("/api/analyze", json={"videoId": VID, "model": "htdemucs_6s"}).status_code == 404
        seed(tmp_path)
        (tmp_path / VID / "structure.json").write_text(f'{{"version": {analysis.SCHEMA}}}')
        assert c.post("/api/analyze", json={"videoId": VID, "model": "htdemucs_6s"}).json() == {"cached": True}


def test_process_tasks_validation(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        assert c.post("/api/process", json={"url": VID, "model": "mix"}).status_code == 400
        assert c.post("/api/process", json={"url": VID, "tasks": "nope"}).status_code == 422


def test_chords_task_uses_mix_model(tmp_path, monkeypatch):
    seed(tmp_path, "mix")
    with make_client(tmp_path, monkeypatch) as c:
        r = c.post("/api/process", json={"url": VID, "tasks": "chords"}).json()
        assert r["model"] == "mix"


def test_config_and_playlist_host_check(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISMIX_GOOGLE_CLIENT_ID", "abc")
    with make_client(tmp_path, monkeypatch) as c:
        assert c.get("/api/config").json() == {"googleClientId": "abc"}
        assert c.get("/api/playlist", params={"url": "https://example.com/x"}).status_code == 400


def test_tabs_requires_analysis(tmp_path, monkeypatch):
    seed(tmp_path)
    with make_client(tmp_path, monkeypatch) as c:
        assert c.post("/api/tabs", json={"videoId": VID}).status_code == 422
        assert c.post("/api/tabs", json={"videoId": VID, "url": "https://example.com"}).status_code == 422


def test_version_links_to_its_release(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        v = c.get("/api/version").json()
        assert v["version"] and v["url"].endswith(f"/releases/tag/v{v['version']}")


def test_playlists_crud(tmp_path, monkeypatch):
    seed(tmp_path)
    with make_client(tmp_path, monkeypatch) as c:
        pl = c.post("/api/playlists", json={"name": "  Set   1 ", "items": [{"id": VID, "title": "T"}, {"id": "bad"}]}).json()
        assert pl["name"] == "Set 1" and [i["id"] for i in pl["items"]] == [VID]
        other = "aaaaaaaaaaa"
        assert len(c.post(f"/api/playlists/{pl['id']}/items", json=[{"id": other}, {"id": VID}]).json()["items"]) == 2
        assert c.patch(f"/api/playlists/{pl['id']}", json={"name": "B", "order": [other, VID]}).json()["items"][0]["id"] == other
        assert c.get(f"/api/playlists/{pl['id']}/status").json()[VID] == {"ready": True}
        assert c.post(f"/api/playlists/{pl['id']}/process?model=htdemucs_6s&tasks=stems").json() == {"queued": 1}
        assert len(c.delete(f"/api/playlists/{pl['id']}/items/{other}").json()["items"]) == 1
        assert c.delete(f"/api/playlists/{pl['id']}").status_code == 200
        assert c.get("/api/playlists").json() == []
        assert c.patch("/api/playlists/nope", json={"name": "x"}).status_code == 404


def test_playlist_process_skips_cloud_copy_with_another_model(tmp_path, monkeypatch):
    seed(tmp_path)
    (tmp_path / VID / "info.json").write_text(json.dumps({"id": VID, "title": "Synced", "fromCloud": True}))
    with make_client(tmp_path, monkeypatch) as c:
        pl = c.post("/api/playlists", json={"name": "Set", "items": [{"id": VID}]}).json()
        for model in ("htdemucs_ft", "htdemucs_6s"):
            assert c.post(f"/api/playlists/{pl['id']}/process?model={model}").json() == {"queued": 0}
        assert c.get("/api/jobs").json() == []


def test_queue_listing_endpoint(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        r = c.get("/api/jobs")
        assert r.status_code == 200 and r.json() == []
        assert c.post("/api/jobs/nope/promote").status_code == 404


def test_update_check_forces_a_fresh_look(monkeypatch):
    from prismix import updates

    seen = []
    monkeypatch.setattr(updates, "check", lambda force=False, client=None: seen.append(force) or {"available": False, "latest": "0.0.1", "url": "", "download": None})
    r = TestClient(server.create_app()).post("/api/update/check")
    assert r.status_code == 200 and seen == [True] and r.json()["available"] is False


def test_phone_may_edit_playlists_but_nothing_else(tmp_path, monkeypatch):
    from prismix import band
    monkeypatch.setattr(band, "is_loopback", lambda h: False)  # every caller is a phone on the LAN
    with make_client(tmp_path, monkeypatch) as c:
        pl = c.post("/api/playlists", json={"name": "Set"}).json()
        assert c.patch(f"/api/playlists/{pl['id']}", json={"name": "B"}).status_code == 200
        assert c.post(f"/api/playlists/{pl['id']}/items", json=[{"id": VID}]).status_code == 200
        assert c.delete(f"/api/playlists/{pl['id']}/items/{VID}").status_code == 200
        assert c.delete(f"/api/playlists/{pl['id']}").status_code == 200
        assert c.post("/api/playlists/import", json={"url": "https://youtube.com/playlist?list=x"}).status_code == 403
        assert c.post("/api/playlists/abcdef0123/process").status_code == 403
        assert c.delete(f"/api/library/{VID}").status_code == 403
        assert c.get("/api/band").status_code == 403


def test_each_mode_runs_at_its_own_quality(tmp_path, monkeypatch):
    from prismix import quality

    monkeypatch.setattr(quality, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(quality, "device", lambda: "cpu")
    with make_client(tmp_path, monkeypatch) as c:
        assert c.get("/api/models").json()["default"] == "bs_roformer_sw"
        assert c.get("/api/quality", params={"model": "bs_roformer_sw"}).json()["current"] == "max"
        r = c.get("/api/quality", params={"model": "htdemucs_ft"}).json()
        assert r["current"] == "fast"
        times = [lv["timeSec"] for lv in r["levels"]]
        assert times == sorted(times) and times[0] < times[-1]
        assert c.get("/api/quality").json()["current"] == "max"
        assert c.get("/api/quality", params={"model": "mix"}).status_code == 400


def test_quality_cost_and_speed(tmp_path, monkeypatch):
    from prismix import quality

    monkeypatch.setattr(quality, "SETTINGS_FILE", tmp_path / "settings.json")
    q = quality.QUALITIES
    assert quality.cost(q["standard"], "htdemucs_ft") == 1
    assert quality.cost(q["high"], "htdemucs_ft") > 2
    quality.record_speed("htdemucs_ft", "cpu", q["high"], 600, 200)
    assert quality._rtf("htdemucs_ft", "cpu")[1] is True


def test_reprocess_gives_songs_without_a_default_split_one(tmp_path, monkeypatch):
    from prismix import band

    monkeypatch.setattr(band, "is_loopback", lambda h: True)
    seed(tmp_path, "htdemucs_ft")
    with make_client(tmp_path, monkeypatch) as c:
        h = {"host": "testserver"}
        plan = c.post("/api/library/reprocess", json={"dryRun": True}, headers=h).json()
        assert plan["songs"] == 1 and plan["seconds"] > 0 and plan["titles"] == ["T"]
        assert c.get("/api/jobs").json() == []  # a dry run queues nothing
        assert c.post("/api/library/reprocess", json={}, headers=h).json()["songs"] == 1
        assert [(j["kind"], j["model"]) for j in c.get("/api/jobs").json()] == [("stems", "bs_roformer_sw")]


def test_reprocess_skips_songs_already_in_default_mode(tmp_path, monkeypatch):
    from prismix import band

    monkeypatch.setattr(band, "is_loopback", lambda h: True)
    seed(tmp_path, "bs_roformer_sw")
    (tmp_path / VID / "bs_roformer_sw" / "meta.json").write_text(json.dumps({"id": VID, "quality": "max", "stems": [{"file": "a.flac"}]}))
    with make_client(tmp_path, monkeypatch) as c:
        assert c.post("/api/library/reprocess", json={}, headers={"host": "testserver"}).json()["songs"] == 0


def test_playlist_cover_set_cleared_and_validated(tmp_path, monkeypatch):
    seed(tmp_path)
    pic = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    with make_client(tmp_path, monkeypatch) as c:
        pl = c.post("/api/playlists", json={"name": "A", "items": [{"id": VID}], "cover": pic}).json()
        assert pl["cover"] == pic
        assert c.patch(f"/api/playlists/{pl['id']}", json={"cover": "javascript:alert(1)"}).json()["cover"] == ""
        assert c.patch(f"/api/playlists/{pl['id']}", json={"cover": pic}).json()["cover"] == pic
        assert c.patch(f"/api/playlists/{pl['id']}", json={"name": "B"}).json()["cover"] == pic  # untouched by a rename
        assert c.get("/api/playlists").json()[0]["cover"] == pic
        assert c.patch(f"/api/playlists/{pl['id']}", json={"cover": ""}).json()["cover"] == ""


def test_import_keeps_the_original_cover(tmp_path, monkeypatch):
    seed(tmp_path)
    monkeypatch.setattr(pipeline, "playlist", lambda url: {"title": "T", "cover": "https://i.ytimg.com/x.jpg", "items": [{"id": VID, "title": "S"}]})
    monkeypatch.setattr(playlists, "fetch_cover", lambda url: url)
    with make_client(tmp_path, monkeypatch) as c:
        pl = c.post("/api/playlists/import", json={"url": "https://www.youtube.com/playlist?list=PL123456789"}).json()
        assert pl["cover"] == "https://i.ytimg.com/x.jpg"


def test_cover_merge_survives_cloud_round_trip():
    from prismix import playlists
    pic = "data:image/png;base64,iVBORw0KGgo="
    got = playlists.merge([{"id": "0123456789", "name": "A", "items": [], "updated": 5, "cover": pic}], [])
    assert got[0]["cover"] == pic
    assert playlists.fetch_cover("https://evil.example/x.jpg") == ""  # only the known image hosts are fetched


def test_a_phone_can_ask_the_host_for_a_song_and_the_host_is_told(tmp_path, monkeypatch):
    from prismix import band, notify
    monkeypatch.setattr(band, "is_loopback", lambda h: False)
    shown = []
    monkeypatch.setattr(notify, "banner", lambda title, body, **kw: shown.append((title, body)))
    with make_client(tmp_path, monkeypatch) as c:
        r = c.post("/api/request", json={"url": f"https://youtu.be/{VID}", "title": "Song", "by": "Pixel"})
        assert r.status_code == 200 and r.json()["job"]["by"] == "Pixel"
        assert shown[0] == ("Song requested", "Pixel added Song to the queue")
        assert c.post("/api/process", json={"url": VID}).status_code == 403  # custom processing stays the host's
        assert c.post("/api/request", json={"url": "https://example.com"}).status_code == 400
