"""Turn a recorded MIDI take into audio: a plain additive synthesis, one voice per note. It stands in for the instrument the player
had in mind (keys, guitar, bass), so the take can be heard, muted and shared as a stem like any other. It is a sketch of the sound,
not a sampled instrument."""
from __future__ import annotations

import numpy as np

from .config import SAMPLE_RATE

# kind -> (partial amplitudes, decay seconds of the fundamental, higher partials die faster by this exponent, release seconds)
VOICES = {
    "keys": ([1.0, 0.45, 0.28, 0.16, 0.09, 0.05], 2.6, 0.7, 0.12),
    "guitar": ([1.0, 0.7, 0.5, 0.36, 0.25, 0.16, 0.1], 1.2, 0.9, 0.08),
    "bass": ([1.0, 0.55, 0.3, 0.15], 1.5, 0.8, 0.1),
}
TAIL = 2.5  # s: a note is never rendered longer than this past its end
ATTACK = 0.006


def note(pitch: int, length: float, velocity: float, kind: str, rate: int = SAMPLE_RATE) -> np.ndarray:
    """One note held `length` seconds, then released; mono float32."""
    amps, decay, spread, release = VOICES[kind]
    hz = 440.0 * 2 ** ((pitch - 69) / 12)
    total = min(length + release * 4, TAIL + length)
    n = max(1, int(total * rate))
    t = np.arange(n, dtype=np.float64) / rate
    held = np.minimum(1.0, t / ATTACK) * np.where(t <= length, 1.0, np.exp(-(t - length) / release))
    out = np.zeros(n)
    for k, a in enumerate(amps, start=1):
        if hz * k >= rate / 2 * 0.9:
            break
        out += a * np.sin(2 * np.pi * hz * k * t) * np.exp(-t * k ** spread / decay)
    return (out * held * velocity).astype(np.float32)


def render(notes: list[tuple[int, float, float]], kind: str, length: int, rate: int = SAMPLE_RATE, velocity: float = 0.7) -> np.ndarray:
    """(2, length) float32 audio of notes given as (MIDI pitch, start s, end s), normalised to a comfortable level."""
    if kind not in VOICES:
        raise ValueError(f"no voice for {kind}")
    mono = np.zeros(length, dtype=np.float32)
    for pitch, a, b in notes:
        start = int(max(0.0, a) * rate)
        if start >= length or b <= a:
            continue
        s = note(pitch, b - a, velocity, kind, rate)
        end = min(length, start + len(s))
        mono[start:end] += s[: end - start]
    peak = float(np.abs(mono).max())
    if peak > 0.6:  # many notes at once: scale the whole take down together rather than clip
        mono *= 0.6 / peak
    return np.stack([mono, mono])
