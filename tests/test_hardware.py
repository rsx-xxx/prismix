from fastapi.testclient import TestClient

from prismix import band, hardware, library, quality, server

Machine = hardware.Machine


def pin(monkeypatch, machine):
    monkeypatch.setattr(hardware, "detect", lambda: machine)
    quality._auto.cache_clear()


def test_strong_gpu_gets_deep(monkeypatch):
    pin(monkeypatch, Machine("cuda", "RTX", 16, 32.0, 24.0))
    assert quality.active().id == "deep"
    assert quality.default_model() == "bs_roformer_sw" and quality.for_model("bs_roformer_sw").id == "max"


def test_apple_silicon_gets_balanced(monkeypatch):
    pin(monkeypatch, Machine("mps", "Apple M2", 8, 16.0, None))
    assert quality.active().id == "balanced"
    assert quality.for_model("bs_roformer_sw").id == "standard"
    assert quality.for_model("htdemucs_ft").id == "fast"  # the other model keeps its own quality


def test_small_cpu_machine_gets_light(monkeypatch):
    pin(monkeypatch, Machine("cpu", "Old i5", 4, 8.0, None))
    assert quality.active().id == "light"
    assert quality.default_model() == "htdemucs_ft" and quality.for_model("htdemucs_ft").id == "fast"
    # the deeper model is still there when picked by hand, at its own quality
    assert quality.for_model("bs_roformer_sw").id == "max"


def test_low_memory_never_gets_the_big_model(monkeypatch):
    pin(monkeypatch, Machine("cuda", "GT 1030", 8, 16.0, 2.0))
    assert quality.active().id == "light"
    assert "too little" in quality._auto()[1]
    pin(monkeypatch, Machine("mps", "Apple M1", 8, 4.0, None))
    assert quality.active().id == "light"


def test_chosen_profile_overrides_auto_and_is_remembered(monkeypatch):
    pin(monkeypatch, Machine("cuda", "RTX", 16, 32.0, 24.0))
    quality.set_profile("light")
    assert quality.stored_profile() == "light" and quality.active().id == "light"
    quality.record_speed("htdemucs_ft", "cuda", quality.QUALITIES["fast"], 30, 120)  # settings keep both keys
    assert quality.stored_profile() == "light"
    quality.set_profile("auto")
    assert quality.stored_profile() == "auto" and quality.active().id == "deep"
    try:
        quality.set_profile("nonsense")
    except ValueError:
        pass
    else:
        raise AssertionError("an unknown profile must be refused")


def test_upgrade_needed_follows_the_active_profile(monkeypatch):
    pin(monkeypatch, Machine("cuda", "RTX", 16, 32.0, 24.0))
    assert quality.upgrade_needed(["htdemucs_ft"], {"htdemucs_ft": "fast"}) == "stems"
    assert quality.upgrade_needed(["bs_roformer_sw"], {"bs_roformer_sw": "standard"}) == "resplit"
    assert quality.upgrade_needed(["bs_roformer_sw"], {"bs_roformer_sw": "max"}) is None
    pin(monkeypatch, Machine("cpu", "Old i5", 4, 8.0, None))
    assert quality.upgrade_needed(["bs_roformer_sw"], {"bs_roformer_sw": "max"}) is None  # never downgrade a better split
    assert quality.upgrade_needed(["htdemucs_ft"], {"htdemucs_ft": "fast"}) is None
    assert quality.upgrade_needed(["htdemucs_ft"], {}) == "resplit"


def test_hardware_api(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(band, "is_loopback", lambda h: True)
    pin(monkeypatch, Machine("mps", "Apple M2", 8, 16.0, None))
    h = {"host": "testserver"}
    with TestClient(server.create_app()) as c:
        r = c.get("/api/hardware").json()
        assert r["machine"]["device"] == "mps" and r["profile"] == "auto" and r["active"] == "balanced"
        assert [p["id"] for p in r["profiles"]] == ["deep", "balanced", "light"]
        times = [p["timeSec"] for p in r["profiles"]]
        assert times[0] > times[1] > times[2]
        assert c.get("/api/models").json()["profile"]["id"] == "balanced"
        r = c.put("/api/hardware/profile", json={"profile": "light"}, headers=h).json()
        assert r["profile"] == "light" and r["active"] == "light"
        assert c.get("/api/models").json()["default"] == "htdemucs_ft"
        assert c.put("/api/hardware/profile", json={"profile": "x"}, headers=h).status_code == 400
