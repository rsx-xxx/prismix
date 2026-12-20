"""What Prismix does by itself, beyond the plain stem split, with the vocals of the songs in the library.

Harmony: "off" (nothing happens unless you press a button; the default), "detect" (songs are checked in the background for a second
voice with a melody of its own; the ones that have one are offered for splitting) or "split" (those songs are also split, in the
background). Notation: also write vocal and guitar parts from the recording (needs the optional autotab extra). The choices live in settings.json.
"""
from __future__ import annotations

from . import quality

LEVELS = ("off", "detect", "split")
_LEGACY = {"voices": "split", "full": "split"}  # what 0.98 stored


def _stored() -> dict:
    return quality._read()


def level() -> str:
    chosen = _stored().get("detail")
    chosen = _LEGACY.get(chosen, chosen)
    return chosen if chosen in LEVELS else "off"


def notation() -> bool:
    data = _stored()
    return bool(data.get("notation", data.get("detail") == "full"))


def configure(level: str | None = None, notation: bool | None = None) -> None:
    if level is not None and level not in LEVELS:
        raise ValueError("Unknown level")
    with quality._lock:
        data = quality._read()
        if level is not None:
            data["detail"] = level
        if notation is not None:
            data["notation"] = bool(notation)
        data.pop("detailAuto", None)
        quality._write(data)


def report() -> dict:
    return {"level": level(), "notation": notation(), "levels": list(LEVELS)}
