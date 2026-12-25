"""On-disk cache. Layout:

    library/<video_id>/info.json          title, channel, duration, ...
    library/<video_id>/source.<ext>       original download (re-used for other models)
    library/<video_id>/thumb.jpg
    library/<video_id>/<model>/meta.json  written last => its presence means "complete"
    library/<video_id>/<model>/<stem>.flac
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .config import LIBRARY_DIR, MODELS

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
YT_HOSTS = {
    "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
    "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com",
}


def parse_video_id(text: str) -> str | None:
    """Extract a YouTube video id from a URL or a bare id. None if it is not one."""
    text = text.strip()
    if VIDEO_ID_RE.match(text):
        return text
    if "://" not in text:
        text = "https://" + text
    try:
        url = urlparse(text)
    except ValueError:
        return None
    host = (url.hostname or "").lower()
    if host not in YT_HOSTS:
        return None
    candidate = None
    if host.endswith("youtu.be"):
        candidate = url.path.lstrip("/").split("/")[0]
    elif url.path == "/watch":
        candidate = parse_qs(url.query).get("v", [None])[0]
    else:
        m = re.match(r"^/(?:shorts|embed|live|v)/([^/?]+)", url.path)
        candidate = m.group(1) if m else None
    return candidate if candidate and VIDEO_ID_RE.match(candidate) else None


def video_dir(video_id: str) -> Path:
    if not VIDEO_ID_RE.match(video_id):
        raise ValueError("invalid video id")
    return LIBRARY_DIR / video_id


def model_dir(video_id: str, model: str) -> Path:
    if model not in MODELS:
        raise ValueError("unknown model")
    return video_dir(video_id) / model


def _read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None


_KARAOKE_RE = re.compile(r"\s*[(\[]\s*(?:караоке|karaoke)\s*[)\]]\s*", re.I)


def clean_title(title: str) -> str:
    """A song title without the "(Караоке)" tag karaoke uploads carry; never empties the title."""
    cleaned = re.sub(r"\s{2,}", " ", _KARAOKE_RE.sub(" ", title)).strip(" -–—")
    return cleaned or title


# YouTube auto-generates "<Artist> - Topic" channels for label uploads; the suffix is localized (and sometimes typed with look-alike letters).
_TOPIC_RE = re.compile(r"\s*[-–—]\s*(?:[TТ][oо][pр][iі][cс]|Топик|Топік|Тема)\s*$", re.I)


def clean_channel(name: str) -> str:
    """An artist or channel name without YouTube's " - Topic" tag; never empties the name."""
    cleaned = _TOPIC_RE.sub("", name or "").strip()
    return cleaned or (name or "")


SPOTIFY_MATCHES = ".spotify-matches.json"


def spotify_hint(video_id: str) -> tuple[str, str] | None:
    """Spotify's own (artist, title) for a video that was matched from a Spotify link, else None."""
    cache = _read_json(LIBRARY_DIR / SPOTIFY_MATCHES) or {}
    for hit in cache.values():
        if hit.get("id") == video_id and (sp := hit.get("spotify")):
            return sp["artist"], sp["title"]
    return None


def read_info(video_id: str) -> dict | None:
    info = _read_json(video_dir(video_id) / "info.json")
    if info and isinstance(info.get("title"), str):
        info["title"] = clean_title(info["title"])
    if info and isinstance(info.get("channel"), str):
        info["channel"] = clean_channel(info["channel"])
    return info


def rename(video_id: str, title: str) -> dict | None:
    """Give an uploaded file its own title. Tags found for the old title no longer apply."""
    info = _read_json(video_dir(video_id) / "info.json")
    if not info or not info.get("upload"):
        return None
    info["title"] = title.strip()
    (video_dir(video_id) / "info.json").write_text(json.dumps(info, ensure_ascii=False), "utf-8")
    (video_dir(video_id) / "tags.json").unlink(missing_ok=True)
    return read_info(video_id)


SETUP_INTS = {"semitones": (-12, 12), "chordKey": (-12, 12), "capo": (0, 11)}


def clean_skips(raw: object) -> list[dict]:
    """Skipped stretches of the song ({s, e} in seconds): valid pairs inside a day-long song, sorted, overlaps merged."""
    spans: list[list[float]] = []
    if isinstance(raw, list):
        for item in raw[:64]:
            if not isinstance(item, dict):
                continue
            s, e = item.get("s"), item.get("e")
            if isinstance(s, bool) or isinstance(e, bool) or not isinstance(s, (int, float)) or not isinstance(e, (int, float)):
                continue
            s, e = max(0.0, float(s)), max(0.0, float(e))
            if e - s >= 0.2:
                spans.append([s, e])
    spans.sort()
    merged: list[dict] = []
    for s, e in spans:
        if merged and s <= merged[-1]["e"]:
            merged[-1]["e"] = max(merged[-1]["e"], e)
        else:
            merged.append({"s": s, "e": e})
    return merged[:64]


def clean_setup(raw: object) -> dict:
    """The part of a song's playing setup worth sharing: the audio key, the chords-only shift, capo, guitar tuning, and the stretches playback skips."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for key, (lo, hi) in SETUP_INTS.items():
        v = raw.get(key)
        if isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi:
            out[key] = v
    if isinstance(raw.get("chordLock"), bool):
        out["chordLock"] = raw["chordLock"]
    t = raw.get("tuning")
    if isinstance(t, str) and re.fullmatch(r"[a-z0-9:,]{1,40}", t):
        out["tuning"] = t
    if isinstance(raw.get("skips"), list):  # an empty list is kept: it says "skip nothing", no list means the default skips
        out["skips"] = clean_skips(raw["skips"])
    return out


def read_setup(video_id: str) -> dict:
    return clean_setup(_read_json(video_dir(video_id) / "setup.json"))


def write_setup(video_id: str, setup: object) -> dict:
    clean = clean_setup(setup)
    (video_dir(video_id) / "setup.json").write_text(json.dumps(clean), "utf-8")
    return clean


def read_meta(video_id: str, model: str) -> dict | None:
    """Stem metadata, only if every stem file is actually on disk."""
    d = model_dir(video_id, model)
    meta = _read_json(d / "meta.json")
    if not meta or not all((d / s["file"]).is_file() for s in meta.get("stems", [])):
        return None
    if isinstance(meta.get("channel"), str):
        meta["channel"] = clean_channel(meta["channel"])
    return meta


def find_source(video_id: str) -> Path | None:
    return next(iter(sorted(video_dir(video_id).glob("source.*"))), None)


_TAB_KINDS = ("vocals", "guitar", "bass", "keys", "drums", "other")
_kinds_cache: dict[str, tuple[float, list[str]]] = {}


def tab_kinds(video_id: str) -> list[str]:
    """Instrument kinds that have a tab for the song (one entry per kind, however many parts), cached by file time."""
    path = video_dir(video_id) / "tabdata.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return []
    hit = _kinds_cache.get(video_id)
    if hit and hit[0] == mtime:
        return hit[1]
    try:
        tracks = json.loads(path.read_text("utf-8")).get("tracks") or {}
    except (OSError, ValueError, AttributeError):
        tracks = {}
    found = {(p.get("kind") if isinstance(p, dict) else None) or re.sub(r"\d+$", "", k) for k, p in tracks.items()}
    kinds = [k for k in _TAB_KINDS if k in found]
    _kinds_cache[video_id] = (mtime, kinds)
    return kinds


def list_library() -> list[dict]:
    items = []
    if not LIBRARY_DIR.is_dir():
        return items
    for d in LIBRARY_DIR.iterdir():
        if not VIDEO_ID_RE.match(d.name):
            continue
        info = read_info(d.name)
        if not info:
            continue
        metas = {m: meta for m in MODELS if (meta := read_meta(d.name, m))}
        if metas:
            models = list(metas)
            analyzed = models if (d / "structure.json").is_file() else []
            qualities = {m: meta["quality"] for m, meta in metas.items() if meta.get("quality")}
            items.append({**info, "models": models, "analyzed": analyzed, "tabs": tab_kinds(d.name), "quality": qualities})
    items.sort(key=lambda i: i.get("added", 0), reverse=True)
    return items


def stamp(video_id: str, stage: str, schema: int) -> None:
    """Record in info.json which Prismix version produced a stage, so outdated results can be found and redone."""
    from . import __version__

    info = read_info(video_id)
    if info is None:
        return
    info["prismix"] = __version__
    info.setdefault("stages", {})[stage] = schema
    (video_dir(video_id) / "info.json").write_text(json.dumps(info, ensure_ascii=False), "utf-8")


def delete(video_id: str) -> bool:
    d = video_dir(video_id)
    if not d.is_dir():
        return False
    shutil.rmtree(d)
    return True
