"""Who sings it: the vocals split by the people who sing, not by which voice happens to be loudest.

A lead/backing model labels a voice by how prominent it is, so in a duet the lead passes from one singer to the other and each
singer's lines land in both stems. This module takes the model's two outputs, cuts each into sung phrases, and sorts the phrases
by who is singing them: a voice's register and its timbre (the cepstral envelope, which follows the singer's throat and not the
note). When two clearly different singers are found, the two outputs are put back together by singer: a phrase goes to its
singer's stem wherever the model had put it. One person overdubbing their own harmony has the same timbre in every phrase, so
that never counts as a second singer and is left to the ordinary lead/backing split.

The split is a partition: the two stems add up to the vocal the model saw, with short crossfades where the singer changes.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .config import SAMPLE_RATE

RATE = 22050  # analysis rate
HOP = 512
MIN_FRAMES = 6  # a note shorter than this (about 0.14 s) is a blip
JOIN = 4  # gaps up to this many frames (about 0.1 s) inside a note are one breath
JUMP = 2.5  # semitones: a bigger step between neighbouring frames is a new note, maybe a new singer
GATE = 0.12  # frames under this share of the signal's usual loud level are not singing (separation bleed)
N_CEP = 10  # cepstral coefficients of the spectral envelope kept as the timbre (c1..c10)
GRID = np.geomspace(250.0, 5000.0, 28)  # where the envelope is read, Hz

MIN_SECONDS = 3.0  # each singer sings at least this long
MIN_SHARE = 0.15  # ... and this share of all the singing
MIN_PITCH_GAP = 3.5  # semitones between the two singers' median pitch
MIN_TIMBRE = 1.6  # separation of the two timbre clusters, in units of their own spread
SPREAD_FLOOR = 3.0  # dB-cepstrum units: the least spread two phrases of one singer are taken to have
PITCH_WEIGHT = 2.0  # the register counts for more than any one cepstral coefficient
CEP_USED = slice(1, 6)  # c2..c6: c1 is the spectral tilt, which the separation itself bends; the higher ones are vowel detail
FADE = 0.02  # s, crossfade where the singer changes
FEMALE_HZ, MALE_HZ = 185.0, 175.0  # medians over/under which a voice is called female/male


@dataclass
class Phrase:
    src: int  # 0: the lead output, 1: the backing output
    a: int  # first and last-plus-one frame
    b: int
    pitch: float  # median pitch, semitones (MIDI units)
    feat: np.ndarray  # mean cepstrum, c1..cN

    @property
    def seconds(self) -> float:
        return (self.b - self.a) * HOP / RATE


def _mono(x: np.ndarray) -> np.ndarray:
    return x.mean(axis=0) if x.ndim == 2 else x


def _resample(x: np.ndarray, rate: int) -> np.ndarray:
    if rate == RATE:
        return x.astype(np.float32)
    import librosa

    return librosa.resample(x.astype(np.float32), orig_sr=rate, target_sr=RATE)


def phrases_of(f0: np.ndarray, cep: np.ndarray, src: int, offset: int = 0, level: np.ndarray | None = None) -> list[Phrase]:
    """Sung phrases of one signal from its pitch track (nan = not sung), per-frame timbre (frames, N_CEP; nan where not sung) and
    per-frame level. A phrase is a run of sung frames that holds one note: it ends at a silence and wherever the pitch jumps, because
    two singers trading lines (or one taking the other's note an octave up) change pitch with no silence between them. Frames far
    under the signal's own level are not singing: what the separation leaks into the quieter output must not become a phrase."""
    voiced = ~np.isnan(f0)
    if level is not None and voiced.any():
        voiced &= level >= GATE * float(np.percentile(level[voiced], 90))
    semis = np.full(len(f0), np.nan)
    semis[voiced] = 12 * np.log2(f0[voiced] / 440.0) + 69
    n = len(voiced)
    out: list[Phrase] = []
    i = 0
    while i < n:
        if not voiced[i]:
            i += 1
            continue
        a = i  # one note: from here until a silence longer than JOIN or a jump of the pitch
        j, last = i, i
        while j < n:
            if voiced[j]:
                if j > last and abs(semis[j] - semis[last]) > JUMP and j - last <= 2:
                    break
                last = j
            elif j - last > JOIN:
                break
            j += 1
        b = last + 1
        ok = voiced[a:b] & ~np.isnan(cep[a:b]).any(axis=1)
        if b - a >= MIN_FRAMES and ok.sum() >= MIN_FRAMES // 2:
            out.append(Phrase(src, a + offset, b + offset, float(np.median(semis[a:b][voiced[a:b]])), cep[a:b][ok].mean(axis=0)))
        i = max(b, i + 1)
    return out


def envelope(y: np.ndarray, f0: np.ndarray) -> np.ndarray:
    """The spectral envelope of each sung frame, read between the harmonics of the voice and so independent of the note sung, as
    cepstral coefficients (frames, N_CEP); nan for frames that are not sung. A plain MFCC would follow the pitch as much as the singer."""
    import librosa
    from scipy.fft import dct

    mag = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP))
    bin_hz = RATE / 2048
    n = min(mag.shape[1], len(f0))
    out = np.full((len(f0), N_CEP), np.nan, dtype=np.float32)
    for t in range(n):
        f = f0[t]
        if np.isnan(f) or f > 1000:
            continue
        h = np.arange(1, int(5000 / f) + 1)
        if len(h) < 4:
            continue
        idx = np.clip(np.rint(h * f / bin_hz).astype(int), 1, mag.shape[0] - 2)
        peak = np.maximum.reduce([mag[idx - 1, t], mag[idx, t], mag[idx + 1, t]])
        env = np.interp(GRID, h * f, 20 * np.log10(peak + 1e-6))
        out[t] = dct(env - env.mean(), norm="ortho")[1:N_CEP + 1]
    return out


def describe(sig: np.ndarray, src: int, rate: int = SAMPLE_RATE, offset: int = 0) -> list[Phrase]:
    """The sung phrases of one separated vocal signal ((n,) or (2, n))."""
    import librosa

    y = _resample(_mono(sig), rate)
    if not len(y) or float(np.abs(y).max()) < 1e-4:
        return []
    f0, _, _ = librosa.pyin(y, fmin=65, fmax=1100, sr=RATE, frame_length=2048, hop_length=HOP)
    level = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
    n = min(len(f0), len(level))
    return phrases_of(f0[:n], envelope(y, f0)[:n], src, offset, level[:n])


def _kmeans2(x: np.ndarray, w: np.ndarray, rng: np.random.Generator, tries: int = 8) -> np.ndarray:
    """Weighted 2-means labels (0/1), best of several starts."""
    best, best_cost = np.zeros(len(x), dtype=int), np.inf
    for _ in range(tries):
        c = x[rng.choice(len(x), 2, replace=False)].copy()
        lab = np.full(len(x), -1)
        for _ in range(30):
            d = ((x[:, None, :] - c[None]) ** 2).sum(-1)
            new = d.argmin(1)
            if (new == lab).all():
                break
            lab = new
            for k in (0, 1):
                if (lab == k).any():
                    c[k] = np.average(x[lab == k], axis=0, weights=w[lab == k])
        cost = float((w * ((x - c[lab]) ** 2).sum(-1)).sum())
        if cost < best_cost and len(set(lab)) == 2:
            best, best_cost = lab.copy(), cost
    return best


def separation(x: np.ndarray, w: np.ndarray, lab: np.ndarray) -> float:
    """How far apart the two clusters' timbres are: per coefficient, the distance between the centres over the pooled spread (never
    taken as smaller than SPREAD_FLOOR, so near-identical phrases do not look far apart for having almost no spread), combined as
    a root of sum of squares. About 1 for one voice cut in two."""
    a, b = lab == 0, lab == 1
    ca, cb = np.average(x[a], axis=0, weights=w[a]), np.average(x[b], axis=0, weights=w[b])
    va, vb = np.average((x[a] - ca) ** 2, axis=0, weights=w[a]), np.average((x[b] - cb) ** 2, axis=0, weights=w[b])
    spread = np.maximum(np.sqrt((va + vb) / 2), SPREAD_FLOOR)
    return float(np.sqrt((((ca - cb) / spread) ** 2).sum()))


def cluster(phrases: list[Phrase]) -> dict | None:
    """Two singers among the phrases, or None. {"labels": [0|1 per phrase], "pitch": [median semitones of singer 0, 1], "seconds":
    [..], "timbre": separation}; singer 0 is the lower voice."""
    if len(phrases) < 4:
        return None
    w = np.array([p.seconds for p in phrases])
    feat = np.stack([p.feat for p in phrases]).astype(np.float64)[:, CEP_USED]  # envelope cepstra in dB
    pitch = np.array([p.pitch for p in phrases])
    # the register leads, the timbre confirms: a singer's own high harmony has the throat of that singer, so the timbre must differ too
    scale = np.maximum(feat.std(axis=0), SPREAD_FLOOR)
    zp = (pitch - np.average(pitch, weights=w)) / max(float(pitch.std()), 3.0)
    x = np.hstack([(feat - feat.mean(axis=0)) / scale, PITCH_WEIGHT * zp[:, None]])
    lab = _kmeans2(x, w, np.random.default_rng(7))
    if len(set(lab)) < 2:
        return None
    secs = [float(w[lab == k].sum()) for k in (0, 1)]
    if min(secs) < MIN_SECONDS or min(secs) < MIN_SHARE * sum(secs):
        return None
    med = [float(np.median(pitch[lab == k])) for k in (0, 1)]
    if abs(med[0] - med[1]) < MIN_PITCH_GAP:
        return None
    timbre = separation(feat, w, lab)  # timbre alone, without the pitch column
    if timbre < MIN_TIMBRE:
        return None
    if med[0] > med[1]:  # singer 0 is the lower voice
        lab, med, secs = 1 - lab, med[::-1], secs[::-1]
    return {"labels": [int(v) for v in lab], "pitch": [round(m, 1) for m in med], "seconds": [round(s, 1) for s in secs], "timbre": round(timbre, 2)}


def names(pitch: list[float]) -> list[str]:
    """Stem names of the lower and the higher voice: male and female when the registers say so, else low and high."""
    hz = [440.0 * 2 ** ((p - 69) / 12) for p in pitch]
    if hz[0] <= MALE_HZ and hz[1] >= FEMALE_HZ:
        return ["vocals_male", "vocals_female"]
    return ["vocals_low", "vocals_high"]


def _owner(src_phrases: list[tuple[Phrase, int]], n: int, rate: int) -> np.ndarray:
    """Per sample of a signal of `n` samples, which singer owns it (a partition): each phrase owns up to the middle of the gap
    between it and the next phrase of another singer, so breaths and consonants stay with their singer."""
    owner = np.zeros(n, dtype=np.int8)
    if not src_phrases:
        return owner
    scale = HOP * rate / RATE
    spans = sorted(((p.a * scale, p.b * scale, who) for p, who in src_phrases))
    cuts = []
    for (_, b1, w1), (a2, _, w2) in zip(spans, spans[1:], strict=False):
        if w1 != w2:
            cuts.append((int((b1 + a2) / 2), w2))
    owner[:] = spans[0][2]
    for at, who in cuts:
        owner[max(0, min(n, at)):] = who
    return owner


def assemble(lead: np.ndarray, back: np.ndarray, phrases: list[Phrase], labels: list[int], rate: int = SAMPLE_RATE) -> tuple[np.ndarray, np.ndarray]:
    """(singer 0, singer 1) as (2, n) arrays: the sum of the two equals lead + back."""
    n = lead.shape[-1]
    out = [np.zeros_like(lead), np.zeros_like(lead)]
    fade = max(1, int(FADE * rate))
    kernel = np.ones(fade) / fade
    for src, sig in ((0, lead), (1, back)):
        mine = [(p, lab) for p, lab in zip(phrases, labels, strict=True) if p.src == src]
        if not mine:
            out[0] += sig  # a silent output has nothing to sort: keep it whole
            continue
        mask1 = np.convolve(_owner(mine, n, rate).astype(np.float32), kernel, mode="same")
        out[1] += sig * mask1
        out[0] += sig * (1.0 - mask1)
    return out[0], out[1]


def split(lead: np.ndarray, back: np.ndarray, rate: int = SAMPLE_RATE) -> dict | None:
    """The two singers of a duet as {"names": [...], "stems": [(2, n), (2, n)], ...}, or None when there is one singer (or one voice
    with its own overdubs). `lead` and `back` are the lead/backing model's outputs, (2, n)."""
    phrases = describe(lead, 0, rate) + describe(back, 1, rate)
    found = cluster(phrases)
    if not found:
        return None
    a, b = assemble(lead, back, phrases, found["labels"], rate)
    return {"names": names(found["pitch"]), "stems": [a, b], "pitch": found["pitch"], "seconds": found["seconds"], "timbre": found["timbre"]}
