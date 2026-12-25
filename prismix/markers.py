"""Where the music really starts, for the timeline.

Two independent signals, cached as `library/<id>/markers.json`:
- energy: the first moment the instrumental stems (everything but vocals) are sustainedly audible. A spoken
  intro separates into the vocals stem, so it does not count;
- SponsorBlock (https://sponsor.ajay.app, community-made): non-music, sponsor and intro segments of a YouTube video.
  Only a 4-character hash prefix of the video id is sent, never the id itself.

`default_skips` is what playback jumps over until somebody marks skips by hand. It uses SponsorBlock's non-music segments and the
near-silence at the two ends, not the energy start: that one also passes over a quiet or a cappella opening, which is music.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time

import httpx
import numpy as np

from . import library, uploads
from .config import MODELS

log = logging.getLogger(__name__)
SCHEMA = 1
SB_API = "https://sponsor.ajay.app/api/skipSegments"
SB_CATEGORIES = ["sponsor", "selfpromo", "intro", "interaction", "music_offtopic", "preview"]
NON_MUSIC = {"sponsor", "selfpromo", "interaction", "music_offtopic"}
HOP = 0.25  # seconds per energy frame
SUSTAIN = 3.0  # music must hold this long to count as the start
BELOW_PEAK_DB = 20.0  # audible = within this many dB of the track's loud level
RETRY_SB = 3600
SILENT_DB = 45.0  # silent = this many dB under the track's loud level, all stems together
MIN_SILENCE = 2.0  # seconds of silence at either end worth skipping
MIN_SKIP = 1.0
BAR_SLACK = 0.1  # a bar line this far on the wrong side of a border still counts as that border


def leading_end(segments: list[dict], slack: float = 3.0) -> float:
    """End of the chain of segments that begins at (about) the start of the video; 0 if none does."""
    pos = 0.0
    changed = True
    while changed:
        changed = False
        for s in segments:
            if s["s"] <= pos + slack and s["e"] > pos:
                pos = s["e"]
                changed = True
    return pos


def onset(power: np.ndarray, hop: float = HOP) -> float:
    """First time `power` (one value per frame) is sustainedly within BELOW_PEAK_DB of its loud level."""
    if not len(power) or not np.any(power > 0):
        return 0.0
    db = 10 * np.log10(power + 1e-12)
    loud = np.percentile(db[db > -80], 80) if np.any(db > -80) else 0.0
    ok = db > loud - BELOW_PEAK_DB
    need = max(1, int(SUSTAIN / hop))
    run = np.convolve(ok.astype(float), np.ones(need), mode="valid") / need
    hits = np.flatnonzero(run >= 0.9)
    return float(hits[0] * hop) if len(hits) else 0.0


def _frame_power(path, hop: float = HOP) -> np.ndarray:
    import soundfile as sf

    data, sr = sf.read(path, dtype="float32", always_2d=True)
    mono = data.mean(axis=1)
    n = int(sr * hop)
    frames = len(mono) // n
    return (mono[: frames * n].reshape(frames, n) ** 2).mean(axis=1)


def silent_ends(power: np.ndarray, hop: float = HOP) -> list[float]:
    """[seconds of near-silence at the start, second at which the silence at the end begins]."""
    total = len(power) * hop
    if not np.any(power > 0):
        return [0.0, total]
    db = 10 * np.log10(power + 1e-12)
    heard = np.flatnonzero(db > np.percentile(db, 80) - SILENT_DB)
    return [float(heard[0] * hop), float((heard[-1] + 1) * hop)]


def silence(video_id: str) -> list[float] | None:
    """`silent_ends` of the whole song (vocals included), or None when no stems are on disk."""
    for model in MODELS:
        files = sorted(library.model_dir(video_id, model).glob("*.flac"))
        if files:
            parts = [_frame_power(f) for f in files]
            n = min(len(p) for p in parts)
            return silent_ends(np.sum([p[:n] for p in parts], axis=0))
    return None


def energy_start(video_id: str) -> float | None:
    """Music start from the separated stems, or None when no stems are on disk."""
    for model in MODELS:
        d = library.model_dir(video_id, model)
        files = sorted(d.glob("*.flac"))
        if not files:
            continue
        inst = [f for f in files if f.stem != "vocals"]
        parts = [_frame_power(f) for f in (inst or files)]
        n = min(len(p) for p in parts)
        start = onset(np.sum([p[:n] for p in parts], axis=0))
        # with a vocals-only track the instrumental stems are near-silent noise: use the whole mix then
        return start
    return None


def sponsorblock(video_id: str) -> list[dict]:
    prefix = hashlib.sha256(video_id.encode()).hexdigest()[:4]
    r = httpx.get(f"{SB_API}/{prefix}", params={"categories": json.dumps(SB_CATEGORIES), "actionTypes": json.dumps(["skip", "full"])},
                  timeout=8, headers={"User-Agent": "prismix (personal use)"})
    if r.status_code == 404:
        return []
    r.raise_for_status()
    out = []
    for video in r.json():
        if video.get("videoID") != video_id:
            continue
        for s in video.get("segments", []):
            a, b = s.get("segment", (0, 0))
            if b > a and s.get("category") in SB_CATEGORIES and s.get("actionType") != "full":
                out.append({"s": round(float(a), 2), "e": round(float(b), 2), "cat": s["category"]})
    return sorted(out, key=lambda x: x["s"])


_lock = threading.Lock()  # one song at a time: the page asks for the markers and the setup together


def get(video_id: str) -> dict:
    with _lock:
        return _get(video_id)


def _get(video_id: str) -> dict:
    """Cached markers: {start, energy, sb: [{s, e, cat}], sbOk}. `start` is where the music begins, in seconds."""
    path = library.video_dir(video_id) / "markers.json"
    cached = library._read_json(path) or {}
    if cached.get("schema") != SCHEMA:
        cached = {}
    changed = False
    if "energy" not in cached:
        cached["energy"] = energy_start(video_id)
        changed = True
    if cached.get("silence") is None and (ends := silence(video_id)):
        cached["silence"] = ends
        changed = True
    youtube = not uploads.is_upload(video_id)
    stale = not cached.get("sbOk") and time.time() - cached.get("sbTried", 0) > RETRY_SB
    if youtube and stale:
        cached["sbTried"] = time.time()
        try:
            cached["sb"], cached["sbOk"] = sponsorblock(video_id), True
        except (httpx.HTTPError, ValueError) as e:
            log.info("SponsorBlock unavailable: %s", e)
            cached.setdefault("sb", [])
            cached["sbOk"] = False
        changed = True
    elif not youtube:
        cached.update(sb=[], sbOk=True)
    if changed:
        cached["schema"] = SCHEMA
        path.write_text(json.dumps(cached), "utf-8")
    sb = cached.get("sb", [])
    start = max(cached.get("energy") or 0.0, leading_end([s for s in sb if s["cat"] in NON_MUSIC]))
    return {"start": round(start, 2) if start >= 2 else 0.0, "energy": cached.get("energy"),
            "sb": [s for s in sb if s["cat"] in NON_MUSIC], "sbOk": cached.get("sbOk", False)}


def non_music(sb: list[dict], ends: list[float] | None, duration: float, bars: list[float]) -> list[dict]:
    """The stretches without music as skips ({s, e}). Borders inside the song move inward to bar lines, so no music is cut."""
    raw = [(s["s"], s["e"]) for s in sb if s.get("cat") in NON_MUSIC]
    if ends and duration > 0:
        if ends[0] >= MIN_SILENCE:
            raw.append((0.0, ends[0]))
        if duration - ends[1] >= MIN_SILENCE:
            raw.append((ends[1], duration))
    out = []
    for span in library.clean_skips([{"s": s, "e": min(e, duration) if duration else e} for s, e in raw]):
        s, e = span["s"], span["e"]
        s = 0.0 if s <= 0.5 else next((b for b in bars if b >= s - BAR_SLACK), s)
        e = duration if duration and e >= duration - 1 else next((b for b in reversed(bars) if b <= e + BAR_SLACK), e)
        if e - s >= MIN_SKIP:
            out.append({"s": round(s, 3), "e": round(e, 3)})
    if duration and duration - sum(x["e"] - x["s"] for x in out) < duration / 2:
        return []  # that much "non-music" is a bad reading, not a song to play in pieces
    return out


def default_skips(video_id: str) -> list[dict]:
    """What playback jumps over while the song has no skips of its own, from the cached markers (nothing is computed here)."""
    d = library.video_dir(video_id)
    cached = library._read_json(d / "markers.json") or {}
    structure = library._read_json(d / "structure.json") or {}
    duration = (library.read_info(video_id) or {}).get("duration") or 0
    beats, bars = structure.get("beats") or [], structure.get("bars") or []
    lines = [beats[int(b)] for b in bars if 0 <= b < len(beats)]
    return non_music(cached.get("sb") or [], cached.get("silence"), float(duration), lines)


def skipped_seconds(video_id: str) -> float:
    """How much of the song playback leaves out: by its own skips, or by the default ones."""
    setup = library.read_setup(video_id)
    spans = setup["skips"] if "skips" in setup else default_skips(video_id)
    return round(sum(x["e"] - x["s"] for x in spans), 2)


_filling = threading.Lock()


def fill(video_ids: list[str]) -> None:
    """Find the markers of songs that have none yet, one by one, so playlist times count their default skips. One run at a time."""
    if not _filling.acquire(blocking=False):
        return
    try:
        for vid in video_ids:
            d = library.video_dir(vid)
            if (d / "info.json").is_file() and (library._read_json(d / "markers.json") or {}).get("silence") is None:
                try:
                    get(vid)
                except Exception:  # one unreadable song must not stop the rest
                    log.warning("markers failed for %s", vid, exc_info=True)
    finally:
        _filling.release()
