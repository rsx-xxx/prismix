import numpy as np
import pytest

from prismix import harmony

SR = 22050


def tone(freq, seconds=6, amp=0.3):
    t = np.arange(int(SR * seconds)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def test_a_third_above_is_a_second_voice():
    assert harmony.compare(tone(440), tone(554.4), SR)["harmony"] is True


def test_an_octave_double_is_not():
    r = harmony.compare(tone(220), tone(440), SR)
    assert r["harmony"] is False and r["apart"] < 0.1


def test_a_unison_copy_is_not():
    assert harmony.compare(tone(330), tone(330), SR)["harmony"] is False


def test_bleed_far_under_the_lead_is_not():
    assert harmony.compare(tone(440), tone(554.4, amp=0.003), SR)["harmony"] is False


def test_silence_in_the_backing_is_not():
    assert harmony.compare(tone(440), np.zeros(SR * 6, dtype=np.float32), SR)["harmony"] is False


def test_windows_pick_the_loudest_without_overlap():
    rate = 100
    quiet = np.full(rate * 100, 0.01, dtype=np.float32)
    quiet[rate * 40:rate * 60] = 0.5
    quiet[rate * 80:rate * 100] = 0.4
    spans = harmony.pick_windows(quiet, rate, count=2, seconds=20)
    assert spans == [(40 * rate, 60 * rate), (80 * rate, 100 * rate)]


def test_a_short_vocal_is_one_window():
    assert harmony.pick_windows(np.ones(100, dtype=np.float32), 100) == [(0, 100)]


def test_detect_keeps_and_reuses_the_verdict(tmp_path, monkeypatch):
    from prismix import library, pipeline, voices

    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "abcdefghijk"
    d = library.model_dir(vid, "bs_roformer_sw")
    d.mkdir(parents=True)
    (d / "vocals.flac").write_bytes(b"x")
    wav = np.tile(tone(440, 30, 0.3), (2, 1))
    wav = np.concatenate([wav] * 1, axis=1)
    monkeypatch.setattr(pipeline, "decode", lambda p: np.repeat(wav, 2, axis=1)[:, : 44100 * 25].astype(np.float32))
    calls = []

    def fake(v, r):
        calls.append(1)
        return v, v * 0
    monkeypatch.setattr(voices, "separate", fake)
    first = harmony.detect(vid, "bs_roformer_sw")
    assert first["harmony"] is False and calls
    n = len(calls)
    assert harmony.detect(vid, "bs_roformer_sw") == first and len(calls) == n  # reused, nothing run again
    with pytest.raises(Exception):  # noqa: B017
        harmony.detect("zzzzzzzzzzz", "bs_roformer_sw")
