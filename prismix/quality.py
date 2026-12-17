"""Separation quality presets, the saved choice, and size/time estimates for this machine.

Quality only changes how thoroughly the model runs (test-time shifts and window overlap, which average away
artifacts), never the stem files: they stay 16-bit FLAC, so size is the same at every level and only time grows.
"""
from __future__ import annotations

import json
import os
import threading
from dataclasses import dataclass
from functools import lru_cache

from . import hardware, library
from .config import DATA_DIR, MIX_MODEL, MODELS

SETTINGS_FILE = DATA_DIR / "settings.json"
_lock = threading.Lock()


@dataclass(frozen=True)
class Quality:
    id: str
    label: str
    hint: str
    shifts: int       # htdemucs: random-shift passes averaged (0 = a single plain pass)
    overlap: float    # htdemucs: window overlap
    roformer: int     # BS-RoFormer: multiplier on the model's own window overlap
    clean: int        # 1-4: how much leakage and artifacts are averaged away, for the settings panel
    detail: str       # what that means for the result, in plain words


QUALITIES: dict[str, Quality] = {q.id: q for q in (
    Quality("fast", "Fast", "A single light pass: quickest, a little more bleed between stems", 0, 0.10, 1,
            1, "One pass over each window with little overlap. Fine for practice and a quick look; expect some drums in the vocal and some vocal in the bass, and faint seams where windows meet."),
    Quality("standard", "Standard", "Balanced: the default", 1, 0.25, 1,
            2, "One pass with a quarter of overlap. Clean for most songs; dense or loud mixes may leave a little bleed between stems."),
    Quality("high", "High", "Averages more passes: cleaner stems, about 3× the time", 2, 0.50, 2,
            3, "Two shifted passes averaged with half overlap. Noticeably less bleed and fewer swishy artifacts, good for making backing tracks."),
    Quality("max", "Max", "Most thorough: the cleanest stems, several times slower", 3, 0.50, 4,
            4, "Three shifted passes averaged with half overlap. The least bleed and the smoothest stems this model can give; worth it for a song you will keep."),
)}
DEFAULT_QUALITY = "standard"
BASE = QUALITIES[DEFAULT_QUALITY]

# Seconds of work per second of music at Standard, per model class and device, when nothing was measured yet.
_PRIOR = {"cuda": (0.04, 0.12), "mps": (0.25, 0.7), "cpu": (1.6, 5.0)}  # (htdemucs bag, roformer)
_FLAC_MB_PER_MIN_STEM = 2.2  # 16-bit stereo 44.1 kHz, typical music
TYPICAL_SEC = 240


def _read() -> dict:
    try:
        return json.loads(SETTINGS_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {}


def _write(data: dict) -> None:
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), "utf-8")
    tmp.replace(SETTINGS_FILE)


@dataclass(frozen=True)
class Profile:
    """A way of splitting that Default mode can use: one model run at one quality."""
    id: str
    label: str
    model: str
    quality: str
    stems: int
    hint: str
    detail: str


PROFILES: dict[str, Profile] = {p.id: p for p in (
    Profile("deep", "Deep", "bs_roformer_sw", "max", 6,
            "6 stems, the cleanest result, slowest",
            "The 6-stem model (vocals, drums, bass, guitar, piano, other) with every window averaged four times. The least bleed between stems and the smoothest sound, but several times slower than Balanced: meant for a fast graphics card or a patient wait."),
    Profile("balanced", "Balanced", "bs_roformer_sw", "standard", 6,
            "6 stems, one pass: good quality at a sensible speed",
            "The same 6-stem model with a single pass per window. Almost as clean as Deep on most songs, in a quarter of the time."),
    Profile("light", "Light", "htdemucs_ft", "fast", 4,
            "4 stems, quickest, lightest on memory",
            "The 4-stem model (vocals, drums, bass, the rest) in one light pass. Quickest, and needs the least memory, so it suits older or smaller computers; guitar and piano stay together in \"the rest\"."),
)}
AUTO = "auto"
AUTO_BUDGET_SEC = 8 * 60  # Auto takes the best profile that splits a typical song within this long
_NEED_GB = {"cuda": 6.0, "mps": 8.0, "cpu": 8.0}  # memory the 6-stem model wants (graphics memory on CUDA, else system)
_ROFORMER_MODEL = "bs_roformer_sw"
_MODEL_RANK = {"htdemucs_ft": 1, "htdemucs_6s": 2, _ROFORMER_MODEL: 3}  # which split is the better one

# What each model runs at when it is chosen by hand and is not the active profile's model.
MODE_QUALITY = {_ROFORMER_MODEL: "max", "htdemucs_ft": "fast"}


def fits(p: Profile, m: hardware.Machine) -> bool:
    """False when the model would not fit in this computer's memory."""
    return p.model != _ROFORMER_MODEL or m.model_gb >= _NEED_GB.get(m.device, 8.0)


def stored_profile() -> str:
    chosen = _read().get("profile")
    return chosen if chosen in PROFILES else AUTO


def set_profile(profile: str) -> None:
    if profile != AUTO and profile not in PROFILES:
        raise ValueError("Unknown profile")
    with _lock:
        data = _read()
        if profile == AUTO:
            data.pop("profile", None)
        else:
            data["profile"] = profile
        _write(data)
    _auto.cache_clear()


def profile_time(p: Profile, dev: str, seconds: float = TYPICAL_SEC) -> int:
    rtf, _ = _rtf(p.model, dev)
    return round(rtf * cost(QUALITIES[p.quality], p.model) * seconds + 8)  # + download/decode/encode overhead


@lru_cache(maxsize=1)
def _auto() -> tuple[str, str]:
    """The best profile this computer can run comfortably, and why. Stable for the whole session."""
    m = hardware.detect()
    too_big = [p for p in PROFILES.values() if not fits(p, m)]
    for p in PROFILES.values():  # best first
        if p in too_big:
            continue
        t = profile_time(p, m.device)
        if t <= AUTO_BUDGET_SEC or p.id == "light":
            took = f"{t} s" if t < 90 else f"about {round(t / 60)} min"
            if too_big:
                return p.id, f"{m.model_gb:.0f} GB of memory is too little for the 6-stem model"
            if p.id == "light":
                return p.id, f"the 6-stem model would take too long here, this splits a typical song in {took}"
            return p.id, f"fits in memory and splits a typical song in {took}"
    return "light", "no profile fits this computer"


def active() -> Profile:
    chosen = stored_profile()
    return PROFILES[chosen if chosen != AUTO else _auto()[0]]


def for_model(model: str) -> Quality:
    """The active profile's model runs at its quality; the other model at its own fixed one; anything older at Standard."""
    p = active()
    if model == p.model:
        return QUALITIES[p.quality]
    return QUALITIES[MODE_QUALITY.get(model, DEFAULT_QUALITY)]


def default_model() -> str:
    return active().model


def upgrade_needed(models: list[str], have: dict[str, str]) -> str | None:
    """What bringing a song up to Default takes: "resplit" (same model, lower quality), "stems" (no split as good) or None.
    A song already split as well as Default, or better, is left alone."""
    best = default_model()
    top = for_model(best)
    if best in models:
        done = QUALITIES.get(have.get(best) or "")
        return "resplit" if (done.clean if done else 0) < top.clean else None
    held = [_MODEL_RANK[m] for m in models if m in _MODEL_RANK and m != MIX_MODEL]
    return None if any(r >= _MODEL_RANK.get(best, 0) for r in held) else "stems"


def machine_report() -> dict:
    """The computer, every profile with its time here, and which one Auto picks: for the settings panel."""
    m = hardware.detect()
    chosen = stored_profile()
    auto_id, why = _auto()
    live = active()
    _, measured = _rtf(live.model, m.device)
    return {
        "machine": m.to_json(),
        "profile": chosen,
        "auto": {"id": auto_id, "why": why},
        "active": live.id,
        "measured": measured,
        "seconds": TYPICAL_SEC,
        "profiles": [
            {"id": p.id, "label": p.label, "hint": p.hint, "detail": p.detail, "stems": p.stems,
             "fits": fits(p, m), "timeSec": profile_time(p, m.device),
             "how": _how(QUALITIES[p.quality], p.model)}
            for p in PROFILES.values()
        ],
    }


def cost(q: Quality, model: str) -> float:
    """Work relative to Standard for the same song."""
    if model == "bs_roformer_sw":
        return q.roformer / BASE.roformer
    passes = lambda x: max(x.shifts, 1) / (1 - x.overlap)  # noqa: E731
    return passes(q) / passes(BASE)


def device() -> str:
    return hardware.detect().device


def _prior(model: str, dev: str) -> float:
    demucs, roformer = _PRIOR.get(dev, _PRIOR["cpu"])
    rtf = roformer if model == "bs_roformer_sw" else demucs
    if dev == "cpu":
        rtf *= 8 / max(os.cpu_count() or 8, 1)  # the table assumes 8 cores
    return rtf


def record_speed(model: str, dev: str, q: Quality, seconds: float, audio_sec: float) -> None:
    """Remember how fast this machine really is (normalised to Standard) so estimates converge on it."""
    if audio_sec < 20 or seconds <= 0:
        return
    rtf = seconds / audio_sec / cost(q, model)
    key = f"{model}|{dev}"
    with _lock:
        data = _read()
        speed = data.setdefault("speed", {})
        old = speed.get(key)
        speed[key] = round(rtf if old is None else 0.6 * old + 0.4 * rtf, 4)
        _write(data)


def _rtf(model: str, dev: str) -> tuple[float, bool]:
    measured = (_read().get("speed") or {}).get(f"{model}|{dev}")
    return (measured, True) if measured else (_prior(model, dev), False)


def _flac_mb_per_min_stem(model: str) -> float:
    """Average over this library's finished splits of the model, else a typical value."""
    total = secs = 0.0
    for d in library.LIBRARY_DIR.glob(f"*/{model}"):
        meta = library._read_json(d / "meta.json")
        if not meta or not meta.get("duration") or not meta.get("stems"):
            continue
        try:
            total += sum((d / s["file"]).stat().st_size for s in meta["stems"])
        except OSError:
            continue
        secs += meta["duration"] * len(meta["stems"])
    return total / 1e6 / (secs / 60) if secs > 120 else _FLAC_MB_PER_MIN_STEM


def _how(q: Quality, model: str) -> str:
    """The knobs behind a level, for the curious."""
    if model == "bs_roformer_sw":
        return f"Window overlap ×{q.roformer}"
    passes = max(q.shifts, 1)
    return f"{passes} pass{'es' if passes > 1 else ''} averaged · {round(q.overlap * 100)}% overlap"


def estimates(model: str, seconds: float = TYPICAL_SEC) -> dict:
    """Per-quality size and time for a song of `seconds` on this machine."""
    dev = device()
    rtf, measured = _rtf(model, dev)
    stems = len(MODELS[model].stems)
    size_mb = _flac_mb_per_min_stem(model) * stems * seconds / 60
    return {
        "model": model,
        "device": dev,
        "cores": os.cpu_count() or 1,
        "measured": measured,
        "seconds": seconds,
        "sizeMB": round(size_mb, 1),
        "stems": stems,
        "stemMB": round(_flac_mb_per_min_stem(model), 2),
        "format": "FLAC, 16-bit, 44.1 kHz, lossless",
        "levels": [
            {"id": q.id, "label": q.label, "hint": q.hint,
             "cost": round(cost(q, model), 1), "clean": q.clean, "detail": q.detail,
             "how": _how(q, model),
             "timeSec": round(rtf * cost(q, model) * seconds + 8)}  # + download/decode/encode overhead
            for q in QUALITIES.values()
        ],
    }
