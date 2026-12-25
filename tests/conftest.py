import pytest

from prismix import band, cloud, config, markers, prefetch, tagging


@pytest.fixture(autouse=True)
def testclient_is_local(monkeypatch):
    """Starlette's TestClient reports host "testclient"; treat it as the desktop host."""
    monkeypatch.setattr(band, "is_loopback", lambda h: h == "testclient")
    monkeypatch.setattr(tagging, "ONLINE", False)
    monkeypatch.setattr(markers, "sponsorblock", lambda video_id: [])
    monkeypatch.setattr(prefetch.Prefetcher, "_todo", lambda self: [])  # no lookups on the network from tests


@pytest.fixture(autouse=True)
def no_real_band_cloud(monkeypatch, tmp_path):
    """The suite must never see the developer's band-cloud sign-in: it would pull their playlists in and push test ones out."""
    monkeypatch.setattr(cloud, "CRED_FILE", tmp_path / "no-band-cloud.json")


@pytest.fixture(autouse=True)
def no_real_prefs(monkeypatch, tmp_path):
    """What the app remembers (name, fingerings, last session) must never be read from or written to the developer's own data folder."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path / "prefs-data")


@pytest.fixture(autouse=True)
def fixed_machine(monkeypatch, tmp_path):
    """The split profile depends on the computer running the tests; pin a strong one and keep the developer's saved choice out."""
    from prismix import hardware, quality

    monkeypatch.setattr(quality, "SETTINGS_FILE", tmp_path / "quality-settings.json")
    monkeypatch.setattr(hardware, "detect", lambda: hardware.Machine("cuda", "Test GPU", 16, 32.0, 24.0))
    quality._auto.cache_clear()
    yield
    quality._auto.cache_clear()
