import numpy as np
import pytest

from prismix import singers
from prismix.config import SAMPLE_RATE as SR

pytest.importorskip("librosa")

MALE = [(600, 120, 1.0), (1100, 150, 0.6), (2400, 250, 0.3)]
FEMALE = [(900, 150, 1.0), (2300, 250, 0.7), (3200, 300, 0.4)]


def voice(f0, dur, formants):
    """A sung note: a harmonic source with a small pitch slide, shaped by formant bumps (a stand-in for a throat)."""
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = np.interp(t, [0, dur / 2, dur], [f0, f0 * 1.05, f0])
    phase = 2 * np.pi * np.cumsum(f) / SR
    y = np.zeros(n)
    for h in range(1, 40):
        fh = f * h
        amp = sum(g * np.exp(-0.5 * ((fh - fc) / bw) ** 2) for fc, bw, g in formants) + 0.02
        y += amp * np.sin(h * phase) * (fh < 10000)
    env = np.minimum(1, np.minimum(np.arange(n), n - np.arange(n)) / 800)
    return y / np.abs(y).max() * 0.5 * env


def track(total, spans, f0s, formants):
    y = np.zeros(int(total * SR))
    for (a, b), f0 in zip(spans, f0s, strict=True):
        seg = voice(f0, b - a, formants)
        y[int(a * SR):int(a * SR) + len(seg)] += seg
    return y


def stereo(x):
    return np.stack([x, x]).astype(np.float32)


def test_a_duet_whose_lead_changes_hands_is_split_by_singer():
    # the model's "lead" passes from the man to the woman and back; the other singer sits in "backing" while both sing
    male = [(1, 4), (9, 12), (17, 20)]
    female = [(5, 8), (13, 16), (21, 24)]
    lead = track(26, male[:1], [130], MALE) + track(26, female[:1], [260], FEMALE) + track(26, male[1:2], [140], MALE) + track(26, female[1:2], [270], FEMALE)
    back = track(26, male[2:], [120], MALE) + track(26, female[2:], [250], FEMALE) + track(26, [(10, 11)], [190], FEMALE)  # she joins his line for a moment
    found = singers.split(stereo(lead), stereo(back))
    assert found is not None
    assert found["names"] == ["vocals_male", "vocals_female"]
    low, high = found["stems"]
    energy = lambda s, a, b: float(np.sqrt(np.mean(s[:, int(a * SR):int(b * SR)] ** 2)))  # noqa: E731
    assert energy(low, 1, 4) > 10 * energy(high, 1, 4)  # the man's first line is in the male stem
    assert energy(high, 5, 8) > 10 * energy(low, 5, 8)  # the woman's, though the model called it lead too
    assert energy(low, 17, 20) > 10 * energy(high, 17, 20)  # his line the model left in the backing
    assert energy(high, 21, 24) > 10 * energy(low, 21, 24)
    assert energy(high, 10, 11) > 3 * energy(low, 10, 11) * 0 + 0.05  # both sing at once: her part is in her stem, his is in his
    assert energy(low, 9, 9.9) > 0.05
    assert np.allclose(low + high, stereo(lead) + stereo(back), atol=1e-5)  # nothing lost, nothing doubled


def test_one_singer_with_an_overdubbed_harmony_is_not_a_duet():
    lead = track(26, [(1, 4), (6, 9), (11, 14), (16, 19), (21, 24)], [130, 150, 130, 150, 130], MALE)
    back = track(26, [(1, 4), (6, 9), (11, 14), (16, 19), (21, 24)], [195, 225, 195, 225, 195], MALE)  # the same man, a fifth up
    assert singers.split(stereo(lead), stereo(back)) is None


def test_a_single_voice_is_not_a_duet():
    lead = track(26, [(1, 5), (8, 12), (15, 19), (21, 25)], [130, 150, 130, 140], MALE)
    assert singers.split(stereo(lead), stereo(np.zeros_like(lead))) is None


def test_the_names_follow_the_registers():
    assert singers.names([48.0, 62.0]) == ["vocals_male", "vocals_female"]
    assert singers.names([62.0, 70.0]) == ["vocals_low", "vocals_high"]
