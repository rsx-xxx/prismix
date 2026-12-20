"""Stems the user records themselves, beside the ones the separation made: a take from the microphone (a voice or an instrument) or a
MIDI take played on a keyboard or guitar and sounded by a simple synthesiser.

A recorded stem is an ordinary stem of the song (its own FLAC and its entry in meta.json, so it plays, solos, mutes, exports and
publishes like the rest) marked `recorded`. Its name always begins with `rec_`: that is all the band cloud and the phones need to know
it by, and the one thing that makes it deletable. The stems the separation made can never be deleted here.
"""
from __future__ import annotations

import json
import re
import secrets
import tempfile
from pathlib import Path

import numpy as np

from . import library, pipeline, synth
from .config import MODELS, SAMPLE_RATE

PREFIX = "rec_"
KINDS = ("voice", "mic", "keys", "guitar", "bass")
MAX_STEMS = 12
NAME_RE = re.compile(r"^rec_[A-Za-z0-9_]{1,60}$")


class RecordingError(RuntimeError):
    """Message is safe to show to the user."""


def is_recorded(name: str) -> bool:
    return name.startswith(PREFIX)


def label_of(name: str) -> str:
    """What a recorded stem is called on screen: `rec_anna_harmony_3fa9` is "anna harmony"."""
    body = re.sub(r"_[0-9a-f]{4}$", "", name[len(PREFIX):] if is_recorded(name) else name)
    return body.replace("_", " ").strip() or name


def new_name(kind: str, label: str, taken: set[str]) -> str:
    """`rec_<label or kind>_<4 hex>`, ASCII only (the cloud accepts nothing else) and not in `taken`."""
    slug = re.sub(r"[^a-z0-9]+", "_", label.lower().encode("ascii", "ignore").decode()).strip("_")[:24] or kind
    while True:
        name = f"{PREFIX}{slug}_{secrets.token_hex(2)}"
        if name not in taken:
            return name


def place(samples: np.ndarray, offset: float, length: int) -> np.ndarray:
    """A take that started `offset` seconds into the song, as audio exactly as long as the song. A negative offset (the take began
    before the song's start, or the correction for latency overshot) drops that much from the front."""
    shift = int(round(offset * SAMPLE_RATE))
    out = np.zeros((2, length), dtype=np.float32)
    if shift < 0:
        samples, shift = samples[:, -shift:], 0
    n = max(0, min(samples.shape[1], length - shift))
    out[:, shift:shift + n] = samples[:, :n]
    return out


def _length(meta: dict) -> int:
    seconds = float(meta.get("duration") or 0)
    if seconds <= 0:
        raise RecordingError("This track has no length on record")
    return int(round(seconds * SAMPLE_RATE))


def _store(video_id: str, model: str, kind: str, label: str, samples: np.ndarray) -> dict:
    """Write the (2, n) take as a new stem and list it in meta.json. Returns the new metadata."""
    if model not in MODELS:
        raise RecordingError("Unknown model")
    meta = library.read_meta(video_id, model)
    if not meta:
        raise RecordingError("This track is not split into stems yet")
    taken = {s["name"] for s in meta["stems"]}
    if sum(is_recorded(n) for n in taken) >= MAX_STEMS:
        raise RecordingError(f"There are already {MAX_STEMS} recorded stems on this song: delete one first")
    peak = float(np.abs(samples).max())
    if peak < 1e-4:
        raise RecordingError("Nothing was heard in the recording")
    mdir = library.model_dir(video_id, model)
    name = new_name(kind, label, taken)
    pipeline.encode_flac(samples, mdir / f"{name}.flac")
    meta["stems"].append({"name": name, "file": f"{name}.flac", "recorded": True, "kind": kind,
                          "label": label.strip() or label_of(name),
                          "peaks": [int(round(float(v) * 255)) for v in pipeline.peaks(samples) / max(peak, 1e-6)]})
    (mdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
    return meta


def add_audio(video_id: str, model: str, kind: str, label: str, wav: bytes, offset: float) -> dict:
    """A microphone take: `wav` is what the page recorded (any rate, mono), `offset` the song second its first sample belongs to."""
    if kind not in ("voice", "mic"):
        raise RecordingError("Unknown kind of recording")
    meta = library.read_meta(video_id, model) if model in MODELS else None
    if not meta:
        raise RecordingError("This track is not split into stems yet")
    length = _length(meta)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "take.wav"
        path.write_bytes(wav)
        try:
            samples = pipeline.decode(path)
        except pipeline.PipelineError:
            raise RecordingError("The recording could not be read") from None
    return _store(video_id, model, kind, label, place(samples, offset, length))


def add_midi(video_id: str, model: str, kind: str, label: str, notes: list[tuple[int, float, float]]) -> dict:
    """A MIDI take, sounded by the synthesiser, as a stem."""
    if kind not in synth.VOICES:
        raise RecordingError("Unknown instrument")
    meta = library.read_meta(video_id, model) if model in MODELS else None
    if not meta:
        raise RecordingError("This track is not split into stems yet")
    length = _length(meta)
    return _store(video_id, model, kind, label, synth.render(notes, kind, length))


def remove(video_id: str, model: str, name: str) -> dict:
    """Delete a recorded stem. Only stems recorded here are ever deleted: the separated stems are refused."""
    if model not in MODELS:
        raise RecordingError("Unknown model")
    meta = library.read_meta(video_id, model)
    if not meta:
        raise RecordingError("This track is not split into stems yet")
    entry = next((s for s in meta["stems"] if s["name"] == name), None)
    if entry is None:
        raise RecordingError("There is no such stem")
    if not (entry.get("recorded") and is_recorded(name) and NAME_RE.match(name)):
        raise RecordingError("Only stems you recorded can be deleted")
    mdir = library.model_dir(video_id, model)
    meta["stems"] = [s for s in meta["stems"] if s["name"] != name]
    (mdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
    (mdir / f"{name}.flac").unlink(missing_ok=True)
    return meta
