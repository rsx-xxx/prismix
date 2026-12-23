"""Lead and backing vocals, or the two singers of a duet: the vocal stem split in two, so a harmony can be heard, muted or learned apart.

A duet is split by who sings (see singers.py), not by which voice is louder: the lead passes from one singer to the other, so a
lead/backing split would scatter both singers' lines over both stems. Only when the vocals are one singer (with or without overdubbed
harmony) is the split lead and backing.

A BS-RoFormer karaoke model (anvuew's, trained on lead-vs-backing data) takes the lead voice out of the separated vocal stem; what
is left of the vocals is the backing. The weights are downloaded on first use from Hugging Face and never bundled (they are GPL-3.0).
The whole vocal stem stays on disk as `vocals.flac`, because lyrics alignment and transcription read it; the player gets the two parts.

Splitting the backing into single voices (soprano, alto, ...) is not possible with any open model today: that is left to notation.
"""
from __future__ import annotations

import json
import logging
import threading
from functools import lru_cache

import numpy as np

from . import library, pipeline, singers
from .config import MODELS

log = logging.getLogger(__name__)

REPO = "anvuew/karaoke_bs_roformer"
REVISION = "0d4423d42e12cf2ba39ae09171028507b8a2a7be"  # pinned: a moved or replaced upstream file is never loaded unseen
CKPT, CONF = "karaoke_bs_roformer_anvuew.ckpt", "karaoke_bs_roformer_anvuew.yaml"
LEAD, BACK = "vocals_lead", "vocals_backing"
SINGERS_VERSION = 2  # 1: whole phrases (a lead that changes hands inside one phrase was not told apart); 2: note by note
_lock = threading.Lock()


class VoicesError(RuntimeError):
    """Message is safe to show to the user."""


def is_voice(name: str) -> bool:
    return name == "vocals" or name.startswith("vocals_")


def is_split(names: list[str]) -> bool:
    return any(n.startswith("vocals_") for n in names)


@lru_cache(maxsize=1)
def _load():
    import torch
    import yaml
    from bs_roformer import get_model_from_config
    from bs_roformer.inference import SafeLoaderWithTuple
    from huggingface_hub import hf_hub_download
    from ml_collections import ConfigDict

    ckpt = hf_hub_download(REPO, CKPT, revision=REVISION)
    conf = hf_hub_download(REPO, CONF, revision=REVISION)
    with open(conf, encoding="utf-8") as f:
        cfg = ConfigDict(yaml.load(f, Loader=SafeLoaderWithTuple))
    model = get_model_from_config("bs_roformer", cfg)
    model.load_state_dict(torch.load(ckpt, map_location="cpu"))
    model.eval()
    return model, cfg


def unload() -> None:
    _load.cache_clear()


def duet_parts(names):
    return any(set(pair) <= set(names) for pair in (("vocals_male", "vocals_female"), ("vocals_low", "vocals_high")))


def whole_vocals(video_id: str, model: str):
    """A cloud copy can carry AAC vocals or only the two separated parts."""
    folder = library.model_dir(video_id, model)
    for name in ("vocals.flac", "vocals.m4a"):
        if (folder / name).is_file():
            return pipeline.decode(folder / name)
    meta = library.read_meta(video_id, model) or {}
    parts = [s for s in meta.get("stems", []) if is_voice(s["name"])]
    if len(parts) != 2:
        raise VoicesError("This track has no vocal stem")
    a, b = [pipeline.decode(folder / s["file"]) for s in parts]
    n = min(a.shape[1], b.shape[1])
    return a[:, :n] + b[:, :n]


def status(video_id: str, model: str) -> dict:
    """{"hasVocals", "split", "singers"} of a processed track: whether there is a vocal stem to split, whether it already is, and
    whether the split is by singer (a duet) rather than lead and backing."""
    meta = library.read_meta(video_id, model)
    names = [s["name"] for s in (meta or {}).get("stems", [])]
    return {"hasVocals": "vocals" in names or is_split(names), "split": is_split(names),
            "oneSinger": ((meta or {}).get("voices") or {}).get("checked", 0) >= SINGERS_VERSION,
            "singers": duet_parts(names) or (((meta or {}).get("voices") or {}).get("v", 1) >= SINGERS_VERSION and bool(((meta or {}).get("voices") or {}).get("singers")))}


def separate(vocals: np.ndarray, report: pipeline.Report) -> tuple[np.ndarray, np.ndarray]:
    """(lead, backing) of a (2, n) vocal signal. Backing is what the model leaves of the vocals once the lead is taken out."""
    import torch

    report("model", 0.0, "Loading the lead-vocal model (first run downloads ~600 MB)")
    try:
        model, cfg = _load()
    except (OSError, ImportError, RuntimeError) as e:
        raise VoicesError(f"Could not load the lead-vocal model ({e.__class__.__name__}). Check the internet connection and free disk space.") from e
    device = pipeline.pick_device()
    base = report
    report = lambda stage, frac, _msg: base(stage, frac, "Splitting lead and backing")  # noqa: E731
    q = pipeline.for_model("bs_roformer_sw")
    tensor = torch.from_numpy(vocals)
    try:
        _, out = pipeline._run_roformer(model, cfg, tensor, device, report, q, n_out=1)
    except RuntimeError as e:
        if device == "cpu":
            raise VoicesError(f"Splitting the vocals failed: {e}") from e
        log.warning("voice split on %s failed (%s); retrying on CPU", device, e)
        _, out = pipeline._run_roformer(model, cfg, tensor, "cpu", report, q, n_out=1)
    lead = out[0]
    return lead, vocals - lead


def split(video_id: str, model: str, report: pipeline.Report = lambda *_: None, force: bool = False) -> dict:
    """Write the vocal parts (vocals_lead and vocals_backing, or one stem per singer of a duet) beside the stems and swap them in
    for "vocals" in the stem list. Returns the new metadata. A track with one voice only keeps its single vocal stem (and says so).
    `force` splits again a song whose vocals were split before (a duet that was cut into lead and backing is cut by singer)."""
    if model not in MODELS:
        raise VoicesError("Unknown model")
    with _lock:
        meta = library.read_meta(video_id, model)
        if not meta:
            raise VoicesError("This track is not split into stems yet")
        names = [s["name"] for s in meta["stems"]]
        if is_split(names) and not force:
            return meta
        mdir = library.model_dir(video_id, model)
        vocals = whole_vocals(video_id, model)
        whole = "vocals.flac" if (mdir / "vocals.flac").is_file() else "vocals.m4a"
        if not (mdir / whole).is_file():
            whole = "vocals.flac"
            pipeline.encode_flac(vocals, mdir / whole)
        lead, back = separate(vocals, report)
        report("singers", 0.0, "Listening for who sings what")
        duet = singers.split(lead, back)
        rms = float(np.sqrt(np.mean(vocals ** 2))) or 1.0
        if duet:
            parts = dict(zip(duet["names"], duet["stems"], strict=True))
            note = {"whole": whole, "model": REPO, "singers": duet["names"], "pitch": duet["pitch"], "v": SINGERS_VERSION}
        else:
            if is_split(names):  # remember the answer, so the song is not offered the same check again
                meta["voices"] = {**(meta.get("voices") or {}), "checked": SINGERS_VERSION}
                (mdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
                raise VoicesError("Only one singer was found (the other voice would need a clearly different range and tone), so the song keeps its lead and backing split")
            if pipeline.is_empty(back, rms):
                raise VoicesError("No backing voices were heard: this track's vocals are a single voice")
            parts = {LEAD: lead, BACK: back}
            note = {"whole": whole, "model": REPO}
        scale = max(max(float(np.abs(x).max()) for x in parts.values()), 1e-6)
        entries = []
        for name, samples in parts.items():
            report("encode", 0.9, f"Encoding {name}")
            pipeline.encode_flac(samples, mdir / f"{name}.flac")
            entries.append({"name": name, "file": f"{name}.flac",
                            "peaks": [int(round(float(v) * 255)) for v in pipeline.peaks(samples) / scale]})
        stale = [s for s in meta["stems"] if s["name"].startswith("vocals_")]
        at = next(i for i, s in enumerate(meta["stems"]) if s["name"] == "vocals" or s["name"].startswith("vocals_"))
        rest = [s for s in meta["stems"] if not (s["name"] == "vocals" or s["name"].startswith("vocals_"))]
        meta["stems"] = rest[:at] + entries + rest[at:]
        for s in stale:
            if s["name"] not in parts:
                (mdir / s["file"]).unlink(missing_ok=True)
        meta["voices"] = note
        (mdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
        report("done", 1.0, "Ready")
        return meta
