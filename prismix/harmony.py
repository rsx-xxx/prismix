"""Is there a second voice with a melody of its own? Decided before anything is split, so a song with a single singer is never offered
(or given) a lead/backing split that only produces a copy of the lead and some bleed.

The loudest stretches of the vocal stem (choruses, where harmonies live) are run through the lead-vs-backing model and the two results are
tracked for pitch. The backing counts as a second voice when it is audible, sung (pitched) for a good part of the time the lead sings, and
not a unison or octave double of the lead: a harmony moves at other intervals. The verdict is kept in `harmony.json` beside the song.
"""
from __future__ import annotations

import json
import logging
import time

import numpy as np

from . import library, pipeline, singers, voices
from .config import MODELS, SAMPLE_RATE

log = logging.getLogger(__name__)

VERSION = 2
WINDOWS, SECONDS = 3, 20
PITCH_RATE = 22050
HOP = 512
MIN_REL_DB = -20.0  # backing at least this far under the lead in level; bleed from the separation sits far below
MIN_COVER = 0.25  # backing is pitched for at least this share of the frames in which the lead is
MIN_APART = 0.4  # of the frames both sing, this share is a different pitch class (not a unison or an octave)
MIN_BOTH = 100  # frames (about 2.3 s) in which both sing, below which nothing can be said
UNISON = 0.8  # semitones: closer than this to a whole number of octaves counts as the same note


def _path(video_id: str):
    return library.video_dir(video_id) / "harmony.json"


def read(video_id: str) -> dict | None:
    try:
        data = json.loads(_path(video_id).read_text("utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and data.get("v") == VERSION else None


def model_of(video_id: str) -> str | None:
    """The split of this song that has a vocal stem, if any."""
    for m in MODELS:
        if m != "mix" and voices.status(video_id, m)["hasVocals"]:
            return m
    return None


def pick_windows(mono: np.ndarray, rate: int, count: int = WINDOWS, seconds: int = SECONDS) -> list[tuple[int, int]]:
    """Start and end samples of the loudest stretches, no two overlapping."""
    size, hop = seconds * rate, 5 * rate
    if len(mono) <= size:
        return [(0, len(mono))] if len(mono) else []
    starts = list(range(0, len(mono) - size + 1, hop))
    level = {s: float(np.sqrt(np.mean(mono[s:s + size] ** 2))) for s in starts}
    chosen: list[int] = []
    for s in sorted(starts, key=lambda s: -level[s]):
        if all(abs(s - c) >= size for c in chosen):
            chosen.append(s)
        if len(chosen) == count:
            break
    return [(s, s + size) for s in sorted(chosen)]


def _f0(y: np.ndarray) -> np.ndarray:
    import librosa

    f0, _, _ = librosa.pyin(y, fmin=65, fmax=1100, sr=PITCH_RATE, frame_length=2048, hop_length=HOP)
    return f0


def compare(lead: np.ndarray, back: np.ndarray, rate: int = SAMPLE_RATE) -> dict:
    """How much of a second, different voice the backing holds next to the lead (both mono). Pure signal maths, no models."""
    import librosa

    if rate != PITCH_RATE:
        lead, back = (librosa.resample(x.astype(np.float32), orig_sr=rate, target_sr=PITCH_RATE) for x in (lead, back))
    rms = lambda x: float(np.sqrt(np.mean(x.astype(np.float64) ** 2)) + 1e-12)  # noqa: E731
    rel = 20 * np.log10(rms(back) / rms(lead))
    fl, fb = _f0(lead), _f0(back)
    n = min(len(fl), len(fb))
    fl, fb = fl[:n], fb[:n]
    vl, vb = ~np.isnan(fl), ~np.isnan(fb)
    both = vl & vb
    cover = float(vb[vl].mean()) if vl.any() else 0.0
    apart = 0.0
    if both.sum():
        semis = 12 * np.log2(fb[both] / fl[both])
        off = np.abs(((semis + 6) % 12) - 6)  # distance to the nearest whole number of octaves
        apart = float((off > UNISON).mean())
    ok = bool(rel >= MIN_REL_DB and cover >= MIN_COVER and both.sum() >= MIN_BOTH and apart >= MIN_APART)
    return {"rel": round(float(rel), 1), "cover": round(cover, 2), "apart": round(apart, 2), "both": int(both.sum()),
            "harmony": ok, "score": round(max(0.0, min(1.0, cover * apart)) if rel >= MIN_REL_DB else 0.0, 2)}


def detect(video_id: str, model: str, report: pipeline.Report = lambda *_: None, force: bool = False) -> dict:
    """Run the check and keep the verdict; a verdict made by this version is reused unless `force`."""
    if not force and (old := read(video_id)):
        return old
    mdir = library.model_dir(video_id, model)
    path = mdir / "vocals.flac"
    if not path.is_file():
        raise voices.VoicesError("This track has no vocal stem")
    vocals = pipeline.decode(path)
    mono = vocals.mean(axis=0)
    spans = pick_windows(mono, SAMPLE_RATE)
    found, phrases = [], []
    for i, (a, b) in enumerate(spans):
        report("harmony", i / max(1, len(spans)), "Listening for a second voice")
        lead, back = voices.separate(vocals[:, a:b], lambda *_: None)
        found.append({**compare(lead.mean(axis=0), back.mean(axis=0)), "at": round(a / SAMPLE_RATE, 1)})
        phrases += singers.describe(lead, 0) + singers.describe(back, 1)
    two = singers.cluster(phrases)  # two different people sing (a duet), however the lead and backing are shared between them
    second = any(w["harmony"] for w in found)
    result = {"v": VERSION, "harmony": second or two is not None, "second": second, "duet": two is not None,
              "singers": {k: two[k] for k in ("pitch", "seconds", "timbre")} if two else None,
              "score": max((w["score"] for w in found), default=0.0) if not two else max(0.6, max((w["score"] for w in found), default=0.0)),
              "windows": found, "time": time.time()}
    tmp = _path(video_id).with_suffix(".tmp")
    tmp.write_text(json.dumps(result), "utf-8")
    tmp.replace(_path(video_id))
    return result


def run(video_id: str, model: str, report: pipeline.Report = lambda *_: None, split: bool = True) -> dict:
    """Detect, and split the vocals when a second voice is there (and `split`). Returns the verdict plus whether the split happened."""
    verdict = detect(video_id, model, report)
    did = False
    status = voices.status(video_id, model)
    if split and verdict["harmony"] and not status["split"]:
        voices.split(video_id, model, report)
        did = True
    elif split and verdict.get("duet") and status["split"] and not status["singers"]:  # a duet that was cut into lead and backing
        try:
            voices.split(video_id, model, report, force=True)
            did = True
        except voices.VoicesError:  # the whole song did not bear out what the loudest stretches said: it keeps its lead and backing
            log.info("duet check of %s did not hold for the whole song", video_id)
    return {**verdict, "split": did}
