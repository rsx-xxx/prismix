"""The user's own Soundslice account: find the slices that belong to a song and bring their notation in.

Soundslice has no OAuth; its data API takes an application id and password (an "API key", which Soundslice gives to
Teacher and Licensing plan accounts) over HTTP Basic. The key is kept in a file only this user can read. With it, the
account's slices are listed, the ones that look like the open song are ranked, and the chosen slice's own notation
file (or, for a scanned or edited slice, Soundslice's MusicXML export) goes through the same fit as any imported score.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from urllib.parse import urlsplit

import httpx

from . import library, pipeline, spotify, tabdata, tabfiles, tabs
from .config import DATA_DIR

log = logging.getLogger(__name__)

API = "https://www.soundslice.com/api/v1"
KEY_FILE = DATA_DIR / "soundslice.json"
TTL = 300.0  # seconds the account's slice list is reused
MIN_MATCH = 0.45
HASH_RE = re.compile(r"^[A-Za-z0-9]{3,12}$")
_lock = threading.Lock()
_cache: dict = {"at": 0.0, "slices": []}


class SoundsliceError(RuntimeError):
    """Message is safe to show to the user."""


def _key() -> tuple[str, str] | None:
    try:
        data = json.loads(KEY_FILE.read_text("utf-8"))
        return (data["app"], data["password"]) if data.get("app") and data.get("password") else None
    except (OSError, ValueError, KeyError):
        return None


def connected() -> bool:
    return _key() is not None


def _request(path: str, auth: tuple[str, str] | None = None) -> httpx.Response:
    auth = auth or _key()
    if not auth:
        raise SoundsliceError("Connect your Soundslice account first")
    try:
        return httpx.get(f"{API}{path}", auth=auth, timeout=20, headers={"User-Agent": "prismix"})
    except httpx.HTTPError as e:
        raise SoundsliceError(f"Could not reach Soundslice: {e}") from e


def connect(app_id: str, password: str) -> dict:
    """Checks the key against the account, then keeps it (owner-only file)."""
    app_id, password = app_id.strip(), password.strip()
    if not app_id or not password:
        raise SoundsliceError("Enter both the application ID and the password of your Soundslice API key")
    r = _request("/slices/", (app_id, password))
    if r.status_code in (401, 403):
        raise SoundsliceError("Soundslice did not accept that key. Check the application ID and password.")
    if r.status_code != 200:
        raise SoundsliceError(f"Soundslice answered {r.status_code}")
    KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = KEY_FILE.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"app": app_id, "password": password}, f)
    tmp.replace(KEY_FILE)
    with _lock:
        _cache.update(at=time.time(), slices=_clean_list(r.json()))
        return {"connected": True, "slices": len(_cache["slices"])}


def disconnect() -> None:
    KEY_FILE.unlink(missing_ok=True)
    with _lock:
        _cache.update(at=0.0, slices=[])


def _clean_list(raw) -> list[dict]:
    return [{"hash": s["scorehash"], "name": str(s.get("name") or ""), "artist": str(s.get("artist") or ""), "recordings": int(s.get("recording_count") or 0)}
            for s in raw if isinstance(s, dict) and s.get("scorehash") and s.get("has_notation")]


def slices(force: bool = False) -> list[dict]:
    with _lock:
        if not force and _cache["slices"] and time.time() - _cache["at"] < TTL:
            return _cache["slices"]
    r = _request("/slices/")
    if r.status_code in (401, 403):
        raise SoundsliceError("Soundslice no longer accepts the saved key. Connect again.")
    if r.status_code != 200:
        raise SoundsliceError(f"Soundslice answered {r.status_code}")
    got = _clean_list(r.json())
    with _lock:
        _cache.update(at=time.time(), slices=got)
    return got


def _score(info: dict, s: dict) -> float:
    hay = tabs._norm(f"{s['artist']} {s['name']}")
    best = 0.0
    for artist, title in tabs.guess_query(info) or [("", tabs._norm(info.get("title") or ""))]:
        if not title:
            continue
        want = f"{artist} {title}".strip()
        r = SequenceMatcher(None, hay, want).ratio()
        if title in hay:
            r = max(r, 0.6 + 0.4 * len(title) / max(len(hay), 1))
        best = max(best, r)
    return best


def find(video_id: str) -> list[dict]:
    """The account's slices that look like this song, best first (at most 6)."""
    info = library.read_info(video_id)
    if not info:
        raise ValueError("no such song")
    ranked = sorted(((_score(info, s), s) for s in slices()), key=lambda x: -x[0])
    return [{**s, "score": round(sc, 2), "url": f"https://www.soundslice.com/slices/{s['hash']}/"} for sc, s in ranked[:6] if sc >= MIN_MATCH]


def _suffix(url: str, data: bytes) -> str:
    ext = os.path.splitext(urlsplit(url).path)[1].lower()
    if ext in tabfiles.EXTS:
        return ext
    if data[:2] == b"PK":
        return ".mxl" if b"META-INF/container.xml" in data[:2000] else ".gp"
    if data[:1] == b"\x18" or b"GUITAR PRO" in data[:40].upper():
        return ".gp5"
    return ".musicxml"


def import_slice(video_id: str, scorehash: str) -> dict:
    """Bring one slice of the account in as a part of the song's tab, lined up with the recording."""
    if not HASH_RE.match(scorehash):
        raise SoundsliceError("Not a Soundslice slice")
    data, name = b"", ""
    try:
        r = _request(f"/slices/{scorehash}/notation-file/")
        if r.status_code in (401, 403):
            raise SoundsliceError("Soundslice refused that slice. Is it in your account?")
        url = (r.json().get("url") if r.status_code == 200 else "") or ""
        if url.startswith("https://"):
            got = httpx.get(url, timeout=60, follow_redirects=True)
            if got.status_code == 200:
                data, name = got.content, f"slice{_suffix(url, got.content)}"
    except (ValueError, httpx.HTTPError) as e:
        log.info("soundslice original notation unavailable: %s", e)
    if not data:  # a scanned or hand-edited slice has no original file: ask for Soundslice's own MusicXML
        r = _request(f"/slices/{scorehash}/musicxml/")
        if r.status_code != 200 or not r.content:
            raise SoundsliceError("That slice has no notation to read")
        data, name = r.content, "slice.musicxml"
    meta = next((s for s in slices() if s["hash"] == scorehash), None) or {"name": scorehash, "artist": ""}
    title = " ".join(meta["name"].split()) or scorehash
    try:
        return tabfiles.import_file(video_id, name, data, {
            "source": "soundslice", "origin": f"soundslice:{scorehash}", "url": f"https://www.soundslice.com/slices/{scorehash}/",
            "label": title, "artist": meta["artist"], "title": title,
        })
    except (tabfiles.FileError, tabdata.TabDataError) as e:
        raise SoundsliceError(str(e)) from e


# ───────────────────────── lists ─────────────────────────
# A Soundslice list becomes a Prismix playlist: each slice is matched to a YouTube recording (the app plays recordings, not
# scores), and remembered, so the slice's own notation is added to that song as soon as the song has been analysed.

LINKS_FILE = DATA_DIR / "soundslice-links.json"
_LIST_RE = re.compile(r"(?:lists?[/-]|in-list-|list=)([A-Za-z0-9]{3,12})(?:[/?#&]|$)")
_URI_RE = re.compile(r"^soundslice:(?:list:)?([A-Za-z0-9]{3,12})$")
MAX_SLICES = 150
_links_lock = threading.Lock()


def parse_list(text: str) -> str | None:
    """The list id in a Soundslice list link, or `soundslice:<id>`; None for anything else."""
    text = text.strip()
    if m := _URI_RE.match(text):
        return m[1]
    try:
        url = urlsplit(text if "://" in text else f"https://{text}")
    except ValueError:
        return None
    if (url.hostname or "").lower() not in ("soundslice.com", "www.soundslice.com"):
        return None
    m = _LIST_RE.search(url.path + ("?" + url.query if url.query else ""))
    return m[1] if m else None


def _list(list_id: str, depth: int = 0) -> tuple[str, list[dict]]:
    r = _request(f"/lists/{list_id}/")
    if r.status_code in (401, 403, 404):
        raise SoundsliceError("Soundslice has no list like that in your account")
    if r.status_code not in (200, 201):
        raise SoundsliceError(f"Soundslice answered {r.status_code}")
    body = r.json()
    out = [{"hash": s["scorehash"], "name": str(s.get("name") or "")} for s in body.get("slices") or []
           if isinstance(s, dict) and s.get("scorehash") and s.get("is_accessible", True)]
    if depth < 2:
        for sub in body.get("sublists") or []:
            if isinstance(sub, dict) and HASH_RE.match(str(sub.get("id") or "")) and len(out) < MAX_SLICES:
                out += _list(str(sub["id"]), depth + 1)[1]
    return str(body.get("name") or "Soundslice list"), out


def _read_links() -> dict:
    try:
        data = json.loads(LINKS_FILE.read_text("utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def link(video_id: str, scorehash: str) -> None:
    with _links_lock:
        data = _read_links()
        data[video_id] = scorehash
        LINKS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = LINKS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), "utf-8")
        tmp.replace(LINKS_FILE)


def resolve_list(list_id: str) -> dict:
    """{"title", "cover", "items"} in the shape of `pipeline.playlist`; every slice is matched to a YouTube video."""
    title, found = _list(list_id)
    known = {s["hash"]: s for s in slices()}
    found = list({s["hash"]: s for s in found}.values())[:MAX_SLICES]

    def one(s: dict) -> dict | None:
        meta = known.get(s["hash"], {})
        song = {"id": f"ss-{s['hash']}", "title": meta.get("name") or s["name"], "artist": meta.get("artist", ""), "duration": 0}
        hit = spotify.match(song)
        return {**hit, "slice": s["hash"]} if hit else None

    with ThreadPoolExecutor(spotify.WORKERS) as pool:
        matched = [m for m in pool.map(one, found) if m]
    if not matched:
        raise pipeline.PipelineError("No YouTube recording found for the slices of that list")
    return {"title": title, "cover": "", "items": matched}


def attach_linked(video_id: str) -> bool:
    """Adds the slice a list import linked to this song, once the song has been analysed. Never raises: it runs after a job."""
    scorehash = _read_links().get(video_id)
    if not scorehash or not connected():
        return False
    try:
        import_slice(video_id, scorehash)
        return True
    except (SoundsliceError, ValueError, tabdata.TabDataError, OSError) as e:
        log.info("soundslice: slice %s was not added to %s: %s", scorehash, video_id, e)
        return False
