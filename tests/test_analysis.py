import numpy as np

from prismix import analysis
from prismix.analysis import BeatMap


def test_parse_chord():
    assert analysis.parse_chord("C#:min7") == (1, "min7")
    assert analysis.parse_chord("Bb") == (10, "maj")
    assert analysis.parse_chord("N") is None


def test_beatmap_extrapolates():
    m = BeatMap(np.array([1.0, 1.5, 2.0]))
    assert m.to_beat(1.25) == 0.5
    assert m.to_beat(0.5) == -1.0
    assert m.to_beat(2.5) == 3.0


def test_chords_snap_and_drop_flicker():
    m = BeatMap(np.arange(8) * 0.5)
    tl = [
        {"start": 0.0, "end": 1.4, "chord": "C"},
        {"start": 1.4, "end": 1.9, "chord": "F"},  # one beat sandwiched between C
        {"start": 1.9, "end": 2.9, "chord": "C"},
        {"start": 2.9, "end": 4.0, "chord": "G"},
    ]
    out = analysis.chords_on_beats(tl, m, 8)
    assert [(c["b"], c["r"]) for c in out] == [(0, 0), (6, 7)]
    assert out[0]["d"] == 6


def test_detect_key_major():
    chords = [{"r": r, "q": q, "b": i, "d": 2} for i, (r, q) in enumerate([(2, "maj"), (7, "maj"), (9, "min"), (2, "maj"), (4, "min")])]
    assert analysis.detect_key(chords)["tonic"] == 2


def test_bars_regularised():
    beats = np.arange(16) * 0.5
    bars, num = analysis._bars(16, beats, np.array([0.0, 2.0, 4.0, 6.0]))
    assert num == 4 and bars == [0, 4, 8, 12]
    bars, num = analysis._bars(16, beats, np.array([1.0, 3.0, 5.0, 7.0]))
    assert bars[:3] == [0, 2, 6] and num == 4  # pickup bar before the first downbeat


def test_transpose_perm_rotates_roots_and_keeps_no_chord():
    perm = analysis._transpose_perm(1)
    assert perm[0 * 14 + 1] == 1 * 14 + 1  # C maj seen a semitone up reads as C# maj in the shifted copy
    assert perm[11 * 14 + 0] == 0 * 14 + 0  # B min wraps to C min
    assert perm[168] == 168 and perm[169] == 169
    assert sorted(perm) == list(range(170))


def test_viterbi_ignores_one_beat_flicker_but_follows_real_changes():
    probs = np.full((16, 170), 0.001)
    path = [5] * 8 + [9] * 8
    for i, c in enumerate(path):
        probs[i, c] = 0.9
    probs[3, 5], probs[3, 40] = 0.3, 0.6  # one beat of doubt, off the beat
    assert analysis.viterbi_beats(probs, {0, 8}) == path


def test_shift_bins_fills_with_floor():
    f = np.arange(12, dtype=float).reshape(6, 2)
    up = analysis._shift_bins(f, 2)
    assert (up[2:] == f[:-2]).all() and (up[:2] == f.min()).all()
    assert (analysis._shift_bins(f, -2)[:-2] == f[2:]).all()


def _bars_for(idx):
    import numpy as np

    n = max(idx) + 6
    beats = np.arange(n) * 0.5
    return analysis._bars(n, beats, np.array([beats[i] for i in idx]))[0]


def test_bars_follow_the_downbeats_through_a_bar_of_five_beats():
    assert _bars_for(range(0, 40, 4)) == list(range(0, 40, 4))
    # the phase moves after a five-beat bar: the later bars stay on the detected downbeats, not on the first phase
    idx = [0, 4, 8, 13, 17, 21, 25, 29, 33, 37, 41, 45]
    assert _bars_for(idx) == idx


def test_a_downbeat_that_was_invented_or_dropped_does_not_move_the_bars():
    assert _bars_for([0, 4, 8, 9, 12, 16, 20, 24, 28, 32]) == list(range(0, 36, 4))
    assert _bars_for([0, 4, 12, 16, 20, 24, 28, 32, 36, 40]) == list(range(0, 44, 4))
    assert _bars_for([2, 6, 10, 14, 18, 22, 26, 30, 34, 38])[:3] == [0, 2, 6]  # a pickup before the first downbeat


def test_a_tab_moves_with_the_bars_when_they_are_counted_again(tmp_path, monkeypatch):
    import json

    from prismix import library, tabdata

    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    vid = "dQw4w9WgXcQ"
    (tmp_path / vid).mkdir()
    tab = {"found": True, "v": tabdata.FORMAT, "source": "file", "map": [0, 1, 2, 3, None], "tracks": {}}
    (tmp_path / vid / "tabdata.json").write_text(json.dumps(tab))
    old = {"bars": [0, 4, 8, 12, 16]}
    new = {"bars": [0, 1, 5, 9, 13]}  # the first bar is a one-beat pickup now
    assert tabdata.remap(vid, old, new)
    assert json.loads((tmp_path / vid / "tabdata.json").read_text())["map"] == [0, 1, 2, 3, None]
    assert tabdata.remap(vid, old, {"bars": [0, 2, 6, 10, 14]})
    assert json.loads((tmp_path / vid / "tabdata.json").read_text())["map"] == [0, 1, 2, 3, None]
    assert tabdata.remap(vid, old, {"bars": [0, 8, 12]})  # two old bars are one bar now
    assert json.loads((tmp_path / vid / "tabdata.json").read_text())["map"] == [0, 0, 1, 2, None]
