import pytest

from prismix import enhance, quality


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, "SETTINGS_FILE", tmp_path / "settings.json")


def test_level_is_stored_and_validated():
    enhance.configure("full", False)
    assert enhance.level() == "full" and enhance.auto_apply() is False
    enhance.configure(auto=True)
    assert enhance.level() == "full" and enhance.auto_apply() is True
    with pytest.raises(ValueError):
        enhance.configure("everything")


def test_default_follows_the_machine(monkeypatch):
    from prismix import hardware

    for device, want in (("mps", "voices"), ("cuda", "voices"), ("cpu", "off")):
        monkeypatch.setattr(hardware, "detect", lambda d=device: hardware.Machine(d, "x", 8, 16.0, None))
        assert enhance.level() == want


def test_prefetch_asks_for_the_voice_split_only_when_wanted(monkeypatch):
    from prismix import analysis, library, prefetch, tabdata, tabs, voices

    monkeypatch.setattr(analysis, "read_structure", lambda v: {"bars": []})
    monkeypatch.setattr(prefetch.lyrics, "SCHEMA", prefetch.lyrics.SCHEMA)
    monkeypatch.setattr(tabdata, "read", lambda v: {})
    monkeypatch.setattr(tabdata, "outdated", lambda v: False)
    monkeypatch.setattr(tabs, "read", lambda v: {})
    monkeypatch.setattr(library, "video_dir", lambda v: __import__("pathlib").Path("/nonexistent") / v)
    monkeypatch.setattr(voices, "status", lambda v, m: {"hasVocals": m == "htdemucs_ft", "split": False})
    enhance.configure("off", True)
    assert "voices" not in prefetch.missing("abcdefghijk")
    enhance.configure("voices", True)
    assert "voices" in prefetch.missing("abcdefghijk")
    enhance.configure("voices", False)
    assert "voices" not in prefetch.missing("abcdefghijk")
