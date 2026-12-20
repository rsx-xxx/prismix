"""How much extra detail Prismix adds to songs beyond the plain stem split, and whether it does so for the whole library.

Levels: "off" (the stems as split), "voices" (the vocal stem also split into lead and backing), "full" (that plus notation written from
the recording: vocal parts and lead/rhythm guitar). The level and the switch for working through existing songs on start live in settings.json.
"""
from __future__ import annotations

from . import hardware, quality

LEVELS = ("off", "voices", "full")
VOICES_SINCE = 1  # schema of the "voices" step: bump to redo songs when the split improves


def level() -> str:
    chosen = quality._read().get("detail")
    if chosen in LEVELS:
        return chosen
    return "voices" if hardware.detect().device in ("cuda", "mps") else "off"  # on a plain CPU the split takes minutes per song: opt-in


def auto_apply() -> bool:
    """Work through the songs already in the library in the background (on by default)."""
    return quality._read().get("detailAuto", True) is not False


def configure(detail: str | None = None, auto: bool | None = None) -> None:
    if detail is not None and detail not in LEVELS:
        raise ValueError("Unknown level")
    with quality._lock:
        data = quality._read()
        if detail is not None:
            data["detail"] = detail
        if auto is not None:
            data["detailAuto"] = bool(auto)
        quality._write(data)


def report() -> dict:
    return {"level": level(), "auto": auto_apply(), "levels": list(LEVELS)}
