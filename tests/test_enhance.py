import pytest

from prismix import enhance, quality


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, "SETTINGS_FILE", tmp_path / "settings.json")


def test_off_by_default_whatever_the_machine():
    assert enhance.level() == "off" and enhance.notation() is False


def test_level_and_notation_are_stored_and_validated():
    enhance.configure("split", True)
    assert enhance.level() == "split" and enhance.notation() is True
    enhance.configure(level="detect")
    assert enhance.level() == "detect" and enhance.notation() is True
    with pytest.raises(ValueError):
        enhance.configure("everything")


def test_what_0_98_stored_still_reads():
    quality._write({"detail": "full"})
    assert enhance.level() == "split" and enhance.notation() is True
    quality._write({"detail": "voices", "detailAuto": False})
    assert enhance.level() == "split" and enhance.notation() is False


def _library(monkeypatch, verdict, split=False):
    from pathlib import Path

    from prismix import analysis, harmony, library, prefetch, tabdata, tabs, voices

    monkeypatch.setattr(analysis, "read_structure", lambda v: {"bars": []})
    monkeypatch.setattr(tabdata, "read", lambda v: {})
    monkeypatch.setattr(tabdata, "outdated", lambda v: False)
    monkeypatch.setattr(tabs, "read", lambda v: {})
    monkeypatch.setattr(library, "video_dir", lambda v: Path("/nonexistent") / v)
    monkeypatch.setattr(harmony, "model_of", lambda v: "htdemucs_ft")
    monkeypatch.setattr(harmony, "read", lambda v: verdict)
    monkeypatch.setattr(voices, "status", lambda v, m: {"hasVocals": True, "split": split})
    return prefetch


def test_prefetch_checks_for_a_second_voice_only_when_asked(monkeypatch):
    prefetch = _library(monkeypatch, None)
    enhance.configure("off")
    assert "harmony" not in prefetch.missing("abcdefghijk")
    enhance.configure("detect")
    assert "harmony" in prefetch.missing("abcdefghijk")


def test_a_checked_song_is_split_only_at_the_top_level(monkeypatch):
    prefetch = _library(monkeypatch, {"harmony": True, "score": 0.5})
    enhance.configure("detect")
    assert "harmony" not in prefetch.missing("abcdefghijk")
    enhance.configure("split")
    assert "harmony" in prefetch.missing("abcdefghijk")


def test_a_single_voice_song_is_never_asked_again(monkeypatch):
    prefetch = _library(monkeypatch, {"harmony": False, "score": 0.0})
    enhance.configure("split")
    assert "harmony" not in prefetch.missing("abcdefghijk")
