"""Band cloud client: sign in with an invite link, publish processed songs, read the committed library.

The cloud is a private store. Every invite link lets its holder play and publish, and anyone signed in can issue
more of them; removing a song stays with the cloud's admin. Songs stay invisible until their commit. This module holds the credential in the user data folder,
talks to the API with it, and proxies reads so the desktop page never needs the token.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx

from . import analysis, export, library, pipeline, playlists, recordings, tabdata, tagging, voices
from .config import DATA_DIR, DEFAULT_MODEL, LIBRARY_DIR, MODELS, SAMPLE_RATE

CRED_FILE = DATA_DIR / "band_cloud.json"
PART_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$")
STEM_FORMAT = "m4a128"  # AAC plays in every phone browser; 128k keeps a six-stem song near 25 MB
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
TIMEOUT = httpx.Timeout(30.0, read=600.0)


class CloudError(Exception):
    """A failure whose message is safe to show to the user."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def parse_credential(text: str) -> tuple[str, str]:
    """(origin, token) from an invite link: https://host/join?t=... or prismix://join?o=https://host&t=..."""
    text = text.strip()
    parts = urlsplit(text)
    if parts.scheme not in ("https", "http", "prismix"):
        raise CloudError("Paste the invite link")
    query = parse_qs(parts.query)
    token = (query.get("t") or [""])[0].strip()
    base = (query.get("o") or [""])[0].strip() if parts.scheme == "prismix" else f"{parts.scheme}://{parts.netloc}"
    base_parts = urlsplit(base)
    host = base_parts.hostname or ""
    if not host or base_parts.scheme not in ("https", "http") or (base_parts.scheme == "http" and host not in LOCAL_HOSTS):
        raise CloudError("The cloud address must be https")
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", token):
        raise CloudError("That link does not look right")
    return f"{base_parts.scheme}://{base_parts.netloc}", token


CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # the same as the server's: no 0/O, 1/I/L


def normalize_code(text: str) -> str | None:
    """A typed join code (`k7m2-qx9p`, `K7M2 QX9P`, `K7M2QX9P`) as `K7M2QX9P`; None when the text cannot be one."""
    code = re.sub(r"[\s-]+", "", text or "").upper()
    return code if len(code) == 8 and all(c in CODE_ALPHABET for c in code) else None


def clean_host(host: str) -> str:
    """`band.example`, `https://band.example/` or a pasted page address as the origin `https://band.example`."""
    host = (host or "").strip()
    if not host:
        raise CloudError("Type the cloud address")
    parts = urlsplit(host if "://" in host else f"https://{host}")
    name = parts.hostname or ""
    if not name or parts.scheme not in ("https", "http") or (parts.scheme == "http" and name not in LOCAL_HOSTS):
        raise CloudError("The cloud address must be https")
    return f"{parts.scheme}://{parts.netloc}"


def redeem_code(origin: str, code: str, transport: httpx.BaseTransport | None = None) -> str:
    """Trades a join code for a member link at the cloud. The code works once, so a wrong one is only ever a refusal."""
    typed = normalize_code(code)
    if typed is None:
        raise CloudError("That code does not look right: it is 8 letters and digits, like K7M2-QX9P")
    try:
        with httpx.Client(base_url=origin, timeout=TIMEOUT, transport=transport) as http:
            r = http.post("/api/v1/redeem", json={"code": typed})
    except httpx.HTTPError:
        raise CloudError("The cloud is not answering", 502) from None
    if r.status_code == 429:
        raise CloudError("Too many tries, wait a few minutes", 429)
    if r.status_code == 401:
        raise CloudError("That code is wrong, already used, or expired. Ask for a new one", 401)
    if r.status_code in (400, 404, 405):
        raise CloudError("This cloud does not take codes yet. Use the invite link", 501)
    if r.status_code != 200:
        raise CloudError(f"The cloud answered {r.status_code}", 502)
    try:
        return f"{origin}/join?t={r.json()['token']}"
    except (ValueError, KeyError, TypeError):
        raise CloudError("The cloud sent an unexpected answer", 502) from None


def default_host() -> str:
    """The address a typed code goes to when none is given: the signed-in cloud, else the first known band's."""
    cred = load_credential()
    return urlsplit(cred[0]).netloc if cred else next(iter(BANDS))


# What each known cloud is called and how it looks. The cloud itself only has an address, so this is keyed by it.
BANDS = {"band.deltaclans.win": {"name": "TigerKiss", "logo": "tigerkiss.png"}}


def band_for(host: str) -> dict:
    return BANDS.get(host, {"name": "Band cloud", "logo": ""})


def valid_path(rel: str) -> bool:
    parts = rel.split("/")
    return 1 <= len(parts) <= 3 and all(PART_RE.match(p) for p in parts)


# ── credential ──

def load_credential() -> tuple[str, str] | None:
    try:
        data = json.loads(CRED_FILE.read_text("utf-8"))
        return data["url"], data["token"]
    except (OSError, ValueError, KeyError):
        return None


def save_credential(url: str, token: str) -> None:
    CRED_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CRED_FILE.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"url": url, "token": token}, f)
    os.replace(tmp, CRED_FILE)


def clear_credential() -> None:
    CRED_FILE.unlink(missing_ok=True)


# ── API ──

@dataclass
class Cloud:
    url: str
    token: str
    transport: httpx.BaseTransport | None = None  # tests plug a fake server in here

    def __post_init__(self) -> None:
        self.http = httpx.Client(base_url=self.url, headers={"Authorization": f"Bearer {self.token}"}, timeout=TIMEOUT,
                                 transport=self.transport)

    def close(self) -> None:
        self.http.close()

    def request(self, method: str, path: str, **kw) -> httpx.Response:
        try:
            r = self.http.request(method, path, **kw)
        except httpx.HTTPError:
            raise CloudError("The cloud is not answering", 502) from None
        if r.status_code == 401:
            raise CloudError("The cloud refused this link", 401)
        if r.status_code == 403:
            raise CloudError("Only the cloud admin can do that", 403)
        if r.status_code == 429:
            raise CloudError("Too many requests, try again in a few minutes", 429)
        return r

    def index(self) -> list[dict]:
        r = self.request("GET", "/api/v1/index.json")
        if r.status_code != 200:
            raise CloudError(f"The cloud answered {r.status_code}", 502)
        return r.json().get("songs", [])

    def manifest(self, song_id: str) -> dict | None:
        r = self.request("GET", f"/api/v1/songs/{song_id}/manifest.json")
        return r.json() if r.status_code == 200 else None

    def put_file(self, song_id: str, rel: str, data: bytes, sha: str) -> None:
        r = self.request("PUT", f"/api/v1/songs/{song_id}/files/{rel}", content=data, headers={"X-Sha256": sha})
        if r.status_code != 200:
            raise CloudError(f"Upload of {rel} failed ({r.status_code})", 502)

    def delete_song(self, song_id: str) -> None:
        r = self.request("DELETE", f"/api/v1/songs/{song_id}")
        if r.status_code == 404:
            return  # already gone
        if r.status_code not in (200, 204):
            raise CloudError(f"The cloud could not delete this song ({r.status_code})", 502)

    def playlists(self) -> tuple[str, list[dict]] | None:
        """(revision, playlists) held by the cloud; None when it does not store playlists (an older cloud)."""
        r = self.request("GET", "/api/v1/playlists.json")
        if r.status_code in (400, 404, 405):  # a cloud server without the playlists endpoint answers 404, or 400 "bad path"
            return None
        if r.status_code != 200:
            raise CloudError(f"The cloud answered {r.status_code}", 502)
        body = r.json()
        items = body.get("playlists") if isinstance(body, dict) else None
        return str(body.get("rev") or ""), items if isinstance(items, list) else []

    def put_playlists(self, items: list[dict], rev: str) -> bool:
        """Replaces the cloud's playlists if nobody changed them since `rev`; False when somebody did (412)."""
        r = self.request("PUT", "/api/v1/playlists.json", json={"playlists": items}, headers={"If-Match": f'"{rev}"'} if rev else {})
        if r.status_code == 412:
            return False
        if r.status_code != 200:
            raise CloudError(f"The cloud could not save the playlists ({r.status_code})", 502)
        return True

    def whoami(self) -> dict:
        """{"name", "role", "playlist"}: role is "admin", "member" or "guest" (a guest of one playlist). An older cloud has no such call: a member."""
        r = self.request("GET", "/api/v1/whoami")
        if r.status_code != 200:
            return {"role": "member", "playlist": None}
        try:
            return r.json()
        except ValueError:
            return {"role": "member", "playlist": None}

    def invite_code(self, label: str = "", playlist: str | None = None) -> str:
        """A one-time join code (8 letters and digits) for somebody else; valid for a week. With `playlist`, it opens that playlist only."""
        body = {"label": label, "kind": "code", **({"playlist": playlist} if playlist else {})}
        r = self.request("POST", "/api/v1/members", json=body)
        if r.status_code == 404 and playlist:
            raise CloudError("The playlist is not in the cloud yet", 404)
        if r.status_code in (400, 404, 405):
            raise CloudError("This cloud cannot issue codes yet", 501)
        if r.status_code != 200:
            raise CloudError(f"The cloud could not issue a code ({r.status_code})", 502)
        if playlist and r.status_code == 200 and r.json().get("scoped") is not True:
            raise CloudError("This cloud cannot share a single playlist yet: update the cloud server", 501)
        code = r.json().get("code")
        if not isinstance(code, str):
            raise CloudError("This cloud cannot issue codes yet", 501)  # an older server ignores the kind and returns a link
        return code

    def invite(self, label: str = "", playlist: str | None = None) -> str:
        """A fresh member link for somebody else; any signed-in user may ask for one. With `playlist`, the link opens that playlist only:
        its songs can be played and controlled, nothing else can be seen or changed."""
        r = self.request("POST", "/api/v1/members", json={"label": label, **({"playlist": playlist} if playlist else {})})
        if r.status_code == 404 and playlist:
            raise CloudError("The playlist is not in the cloud yet", 404)
        if playlist and r.status_code == 200 and r.json().get("scoped") is not True:
            # an older cloud ignores the playlist and would hand out a link to everything: never pass that on
            raise CloudError("This cloud cannot share a single playlist yet: update the cloud server", 501)
        if r.status_code in (400, 404, 405):
            raise CloudError("This cloud cannot issue invites yet", 501)
        if r.status_code != 200:
            raise CloudError(f"The cloud could not issue an invite ({r.status_code})", 502)
        return r.json()["link"]

    def commit(self, song_id: str, body: dict) -> dict:
        r = self.request("POST", f"/api/v1/songs/{song_id}/commit", json=body)
        if r.status_code == 409:
            raise CloudError("The cloud did not receive every file, try again", 409)
        if r.status_code != 200:
            raise CloudError(f"Commit failed ({r.status_code})", 502)
        return r.json()


def connect(link: str) -> Cloud:
    origin, token = parse_credential(link)
    cloud = Cloud(origin, token)
    try:
        cloud.index()  # a refused link fails here, before it is saved
    except CloudError:
        cloud.close()
        raise
    return cloud


def accept_link(link: str, host: str = "", transport: httpx.BaseTransport | None = None) -> None:
    """Sign in from a clicked or pasted invite link, or from a typed join code (then `host` names the cloud)."""
    if normalize_code(link) and "://" not in link:
        link = redeem_code(clean_host(host or default_host()), link, transport)
    cl = connect(link)
    save_credential(cl.url, cl.token)
    cl.close()


def current() -> Cloud | None:
    cred = load_credential()
    return Cloud(*cred) if cred else None


# ── downloading: a cloud song becomes an ordinary library song ──

def _fetch(cloud: Cloud, song_id: str, entry: dict, dest) -> None:
    """Streams one cloud file to disk and checks it against the manifest's hash."""
    digest = hashlib.sha256()
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with cloud.http.stream("GET", f"/files/{song_id}/{entry['path']}") as r:
            if r.status_code == 401:
                raise CloudError("The cloud refused this link", 401)
            if r.status_code != 200:
                raise CloudError(f"Download of {entry['path']} failed ({r.status_code})", 502)
            with open(dest, "wb") as f:
                for chunk in r.iter_bytes(1 << 16):
                    digest.update(chunk)
                    f.write(chunk)
    except httpx.HTTPError:
        raise CloudError("The cloud is not answering", 502) from None
    if digest.hexdigest() != entry["sha256"]:
        raise CloudError(f"{entry['path']} arrived damaged, try again", 502)


def _move(src: Path, dest: Path) -> None:
    """Windows scanners can briefly hold a file open after a download or decode."""
    for delay in (0.1, 0.25, 0.5, 1.0):
        try:
            src.replace(dest)
            return
        except PermissionError:
            time.sleep(delay)
    src.replace(dest)


def download(cloud: Cloud, song_id: str, progress=lambda step, done, total: None) -> dict:
    """Fetch a committed song and lay it out like a locally processed one, so it opens in the full studio.
    The phone-sized AAC stems stand in for the lossless ones; nothing needs processing on this computer."""
    manifest = cloud.manifest(song_id)
    if not manifest:
        raise CloudError("That song is not in the cloud", 404)
    model = manifest.get("model") if manifest.get("model") in MODELS else DEFAULT_MODEL
    final = library.video_dir(song_id)
    local = library.read_info(song_id) or {}
    if local.get("id") == song_id:
        for existing in MODELS:
            if (meta := library.read_meta(song_id, existing)) and meta.get("stems"):
                if existing == model and _voice_rank(manifest.get("stems", [])) > _voice_rank(_vocal_names(meta)):
                    sync_voices(cloud, song_id, existing, manifest=manifest)
                return {"id": song_id, "model": existing}
    files = {f["path"]: f for f in manifest.get("files", []) if valid_path(f.get("path", "")) and isinstance(f.get("sha256"), str)}
    names = [n for n in manifest.get("stems", []) if PART_RE.match(n)]
    # A single-stem song has only its mix, which is then the one stem.
    parts = [(n, f"stems/{n}.m4a") for n in names] or [("mix", "mix.m4a")]
    if any(rel not in files for _, rel in parts):
        raise CloudError("The cloud copy of this song is incomplete", 502)

    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f"{song_id}-", suffix=".partial", dir=LIBRARY_DIR))
    try:
        mdir = tmp / model
        wanted = [(rel, mdir / f"{name}.m4a") for name, rel in parts]
        wanted.extend((rel, tmp / name) for rel, name in (
            ("cover.jpg", "thumb.jpg"), ("structure.json", "structure.json"),
            ("lyrics.json", "lyrics.json"), ("tab.json", "tabdata.json")) if rel in files)
        for i, (rel, dest) in enumerate(wanted):
            progress(rel, i, len(wanted))
            _fetch(cloud, song_id, files[rel], dest)
        progress("finish", len(wanted), len(wanted))
        # Retain only the waveform for each stem, not six full stereo PCM buffers.
        waves = {}
        scale = 0.0
        duration = float(manifest.get("duration") or 0)
        for name, _ in parts:
            samples = pipeline.decode(mdir / f"{name}.m4a")
            duration = duration or len(samples[0]) / SAMPLE_RATE
            scale = max(scale, float(abs(samples).max()))
            waves[name] = pipeline.peaks(samples)
            del samples
        entries = [{"name": n, "file": f"{n}.m4a", "peaks": [int(round(float(v) * 255)) for v in wave / (scale or 1.0)],
                    **({"recorded": True, "label": recordings.label_of(n)} if recordings.is_recorded(n) else {})}
                   for n, wave in waves.items()]
        info = {"id": song_id, "title": library.clean_title(manifest.get("title") or song_id), "channel": library.clean_channel(manifest.get("artist") or ""),
                "duration": duration, "added": int(time.time()), "fromCloud": True}
        (tmp / "info.json").write_text(json.dumps({**info, **local, "id": song_id, "fromCloud": True}, ensure_ascii=False), "utf-8")
        if setup := library.clean_setup(manifest.get("setup")):
            (tmp / "setup.json").write_text(json.dumps(setup), "utf-8")
        (mdir / "meta.json").write_text(json.dumps({**info, "model": model, "quality": manifest.get("quality"), "sampleRate": SAMPLE_RATE, "stems": entries}, ensure_ascii=False), "utf-8")
        if manifest.get("rev") is not None:
            vocal_names = [n for n, _ in parts if voices.is_voice(n)]
            (mdir / "voice-sync.json").write_text(_voice_stamp(cloud, manifest["rev"], vocal_names), "utf-8")
        if final.exists():
            # Preserve local edits and sources. Publish metadata last so an interrupted
            # repair cannot make a partially downloaded model look ready.
            for item in tmp.iterdir():
                if item != mdir and item.name != "info.json" and not (final / item.name).exists():
                    _move(item, final / item.name)
            target = final / model
            if not target.exists():
                _move(mdir, target)
            elif not (library.read_meta(song_id, model) or {}).get("stems"):
                for entry in entries:
                    _move(mdir / entry["file"], target / entry["file"])
                _move(mdir / "meta.json", target / "meta.json")
            _move(tmp / "info.json", final / "info.json")
            shutil.rmtree(tmp, ignore_errors=True)
        else:
            _move(tmp, final)
        if (library.read_info(song_id) or {}).get("id") != song_id or not (library.read_meta(song_id, model) or {}).get("stems"):
            raise CloudError("The downloaded song is missing library files. Try again.")
        # A setup kept from before this download is not in sync yet: without a stamp the next opening joins the two.
        if manifest.get("rev") is not None and library.read_setup(song_id) == library.clean_setup(manifest.get("setup")):
            _write_setup_stamp(song_id, manifest["rev"], library.read_setup(song_id))
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return {"id": song_id, "model": model}


# ── publishing ──

def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def song_files(video_id: str, model: str):
    """Yields (path, produce) for what a cloud song holds: the full mix, each stem, and a cover. `produce` renders lazily."""
    meta = library.read_meta(video_id, model)
    if not meta:
        raise CloudError("That song is not processed yet", 404)
    names = [s["name"] for s in meta["stems"]]
    if not all(PART_RE.match(n) for n in names):
        raise CloudError("Unusable stem name")

    def render(stems: list[str]):
        return lambda: export.render(export.ExportSpec(video_id, model, stems, format=STEM_FORMAT))[0]

    yield "mix.m4a", render([n for n in names if not recordings.is_recorded(n)] or names)  # the song as it was: your takes are stems, not the mix
    if len(names) > 1:
        for n in names:
            yield f"stems/{n}.m4a", render([n])
    _, cover = tagging.for_track(video_id)
    thumb = library.video_dir(video_id) / "thumb.jpg"
    art = cover if cover and cover.is_file() else thumb if thumb.is_file() else None
    if art:
        yield "cover.jpg", lambda: art.read_bytes()
    # What the phone's player needs for chords, lyrics and tab. Each is optional: a song without them still plays.
    if analysis.read_structure(video_id):
        yield "structure.json", lambda: (library.video_dir(video_id) / "structure.json").read_bytes()
    if (library.video_dir(video_id) / "lyrics.json").is_file():
        yield "lyrics.json", lambda: (library.video_dir(video_id) / "lyrics.json").read_bytes()
    try:
        tab = tabdata.lookup(video_id)
    except (tabdata.TabDataError, ValueError, OSError):
        tab = None
    if tab and tab.get("found"):
        yield "tab.json", lambda: json.dumps(tab, ensure_ascii=False, separators=(",", ":")).encode()


def publish(cloud: Cloud, video_id: str, model: str, progress=lambda step, done, total: None) -> dict:
    """Render, upload and commit one song. Files the cloud already has with the same hash are not sent again."""
    if model not in MODELS:
        raise CloudError("Unknown model")
    info = library.read_info(video_id) or {}
    meta = library.read_meta(video_id, model) or {}
    found, _ = tagging.for_track(video_id)
    before = cloud.manifest(video_id) or {}
    previous = {f["path"]: f["sha256"] for f in before.get("files", [])}
    plan = list(song_files(video_id, model))
    files = []
    for i, (rel, produce) in enumerate(plan):
        progress(rel, i, len(plan))
        data = produce()
        digest = sha256(data)
        if previous.get(rel) != digest:
            cloud.put_file(video_id, rel, data, digest)
        files.append({"path": rel, "sha256": digest, "bytes": len(data)})
    progress("commit", len(plan), len(plan))
    setup = _setup_for(video_id, before)
    committed = cloud.commit(video_id, {
        "id": video_id,
        "title": library.clean_title(found.get("title") or info.get("title", "")),
        "artist": library.clean_channel(found.get("artist") or info.get("channel", "")),
        "duration": float(info.get("duration") or 0),
        "model": model,
        "quality": meta.get("quality"),
        "stems": [s["name"] for s in meta.get("stems", [])] if len(meta.get("stems", [])) > 1 else [],
        "files": files,
        "setup": setup,
    })
    if library.read_setup(video_id) != setup:
        library.write_setup(video_id, setup)
    _write_setup_stamp(video_id, committed.get("rev"), setup)
    return committed


def _vocal_names(meta):
    return [s["name"] for s in meta["stems"] if voices.is_voice(s["name"])]


def _voice_rank(names):
    if voices.duet_parts(names):
        return 2
    return int({voices.LEAD, voices.BACK} <= set(names))


def _voice_stamp(cloud, rev, names):
    return json.dumps([cloud.url, rev, names])


def voice_updates(cloud: Cloud, songs: list[dict]) -> list[dict]:
    """Only check an existing song when its cloud revision or local vocal parts changed."""
    for song in songs:
        vid = song.get("id", "")
        if not library.VIDEO_ID_RE.fullmatch(vid):
            continue
        for model in song.get("models") or [song.get("model")]:
            if model not in MODELS or not (meta := library.read_meta(vid, model)):
                continue
            names = _vocal_names(meta)
            if not names:
                continue
            marker = library.model_dir(vid, model) / "voice-sync.json"
            if song.get("rev") is not None:
                try:
                    if marker.read_text("utf-8") == _voice_stamp(cloud, song["rev"], names):
                        continue
                except OSError:
                    pass
            song["voiceCheck"] = model
            break
    return songs


def sync_voices(cloud: Cloud, vid: str, model: str, *, manifest=None) -> dict:
    """Prefer the more detailed split. Never replace the rest of either mix."""
    manifest = manifest or cloud.manifest(vid)
    meta = library.read_meta(vid, model)
    if not manifest or not meta or manifest.get("model") != model:
        return {"changed": False}
    local = _vocal_names(meta)
    remote = [n for n in manifest.get("stems", []) if voices.is_voice(n)]
    if not local or not remote:
        return {"changed": False}
    folder = library.model_dir(vid, model)
    rev = manifest.get("rev")
    delta = _voice_rank(local) - _voice_rank(remote)
    if delta > 0:
        # Keep the original full mix, remote recordings, tabs and setup byte for byte.
        files = [f for f in manifest["files"] if f["path"] not in {f"stems/{n}.m4a" for n in remote}]
        for name in local:
            if not PART_RE.fullmatch(name):
                raise CloudError("Invalid vocal part")
            rel = f"stems/{name}.m4a"
            data = export.render(export.ExportSpec(vid, model, [name], format=STEM_FORMAT))[0]
            digest = sha256(data)
            cloud.put_file(vid, rel, data, digest)
            files.append({"path": rel, "sha256": digest, "bytes": len(data)})
        names = list(manifest["stems"])
        at = names.index(remote[0])
        names = [n for n in names if n not in remote]
        names[at:at] = local
        keep = ("id", "title", "artist", "duration", "model", "models", "quality", "setup")
        body = {k: manifest[k] for k in keep if k in manifest}
        rev = cloud.commit(vid, {**body, "stems": names, "files": files}).get("rev")
    elif delta < 0:
        files = {f["path"]: f for f in manifest["files"]}
        waves = {}
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            for name in remote:
                rel = f"stems/{name}.m4a"
                if not PART_RE.fullmatch(name) or rel not in files:
                    raise CloudError("Incomplete vocal split in the cloud")
                dest = Path(tmp) / f"{name}.m4a"
                _fetch(cloud, vid, files[rel], dest)
                waves[name] = pipeline.peaks(pipeline.decode(dest))
            scale = max(float(w.max()) for w in waves.values()) or 1.0
            parts = [{"name": n, "file": f"{n}.m4a", "peaks": [round(float(x) * 255) for x in wave / scale]}
                     for n, wave in waves.items()]
            if library.read_meta(vid, model) != meta:
                raise CloudError("The local song changed. Sync again.")
            for part in parts:
                _move(Path(tmp) / part["file"], folder / part["file"])
            at = next(i for i, s in enumerate(meta["stems"]) if voices.is_voice(s["name"]))
            meta["stems"] = [s for s in meta["stems"] if not voices.is_voice(s["name"])]
            meta["stems"][at:at] = parts
            meta["voices"] = {"v": voices.SINGERS_VERSION, "singers": remote if voices.duet_parts(remote) else []}
            path = Path(tmp) / "meta.json"
            path.write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
            _move(path, folder / "meta.json")
            local = remote
    (folder / "voice-sync.json").write_text(_voice_stamp(cloud, rev, local), "utf-8")
    return {"changed": bool(delta), "checked": True, "downloaded": delta < 0}


def push_stems(video_id: str, model: str) -> bool:
    """Make the cloud copy of the song carry the same recorded stems as this computer: new ones are rendered and uploaded, deleted ones
    are left out of the committed manifest (which is what removes them from the cloud). Nothing else is sent again. Quiet when offline,
    signed out or the song is not in the cloud; True when the cloud was updated."""
    cloud = current()
    if not cloud:
        return False
    try:
        manifest = cloud.manifest(video_id)
        meta = library.read_meta(video_id, model)
        if not manifest or not meta or manifest.get("model") != model:
            return False
        names = [s["name"] for s in meta["stems"]]
        # A recording edit must not undo a split made on another computer.
        remote = manifest.get("stems") or []
        if _voice_rank(remote) > _voice_rank(names):
            names = [n for n in remote if not recordings.is_recorded(n)] + [n for n in names if recordings.is_recorded(n)]
        originals = [n for n in names if not recordings.is_recorded(n)]
        if not all(PART_RE.match(n) for n in names):
            return False
        if len(names) > 1 and not set(originals) <= set(manifest.get("stems") or []):
            publish(cloud, video_id, model)  # a one-stem song has no stem files in the cloud yet: send the whole song once
            return True
        files = [f for f in manifest.get("files", []) if not (f["path"].startswith("stems/") and recordings.is_recorded(f["path"][6:].rsplit(".", 1)[0]))]
        have = {f["path"]: f["sha256"] for f in manifest.get("files", [])}
        for n in names:
            if not recordings.is_recorded(n):
                continue
            rel = f"stems/{n}.m4a"
            data = export.render(export.ExportSpec(video_id, model, [n], format=STEM_FORMAT))[0]
            digest = sha256(data)
            if have.get(rel) != digest:
                cloud.put_file(video_id, rel, data, digest)
            files.append({"path": rel, "sha256": digest, "bytes": len(data)})
        keep = ("id", "title", "artist", "duration", "model", "quality")
        cloud.commit(video_id, {**{k: manifest[k] for k in keep if k in manifest}, "stems": names if len(names) > 1 else [],
                                "files": files, "setup": _setup_for(video_id, manifest)})
        return True
    except (CloudError, httpx.HTTPError, ValueError, OSError, export.ExportError):
        return False
    finally:
        cloud.close()


def _setup_stamp(video_id: str) -> dict:
    try:
        raw = json.loads((library.video_dir(video_id) / "setup-sync.json").read_text("utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_setup_stamp(video_id: str, rev, setup: dict) -> None:
    with contextlib.suppress(OSError):
        (library.video_dir(video_id) / "setup-sync.json").write_text(json.dumps({"rev": rev, "setup": setup}), "utf-8")


def _shared_setup(video_id: str, manifest: dict | None) -> dict:
    """The setup the cloud copy holds. A cloud server from before 0.105.17 drops an empty skip list, so "skip nothing" is put back."""
    shared = library.clean_setup((manifest or {}).get("setup"))
    if "skips" not in shared and (_setup_stamp(video_id).get("setup") or {}).get("skips") == []:
        shared["skips"] = []
    return shared


def merge_setup(base: dict | None, local: dict, shared: dict) -> dict:
    """Both sides' changes since `base`, the setup last synced here: what was changed on this computer wins, everything else
    follows the cloud. Without a base (never synced here) nothing counts as removed: the two are joined."""
    if base is None:
        return {**shared, **local}
    keys = [*shared, *(k for k in local if k not in shared)]
    merged = {k: (local if local.get(k) != base.get(k) else shared).get(k) for k in keys}
    return {k: v for k, v in merged.items() if v is not None}


def _setup_for(video_id: str, manifest: dict | None) -> dict:
    """The setup to commit with a song: this computer's changes over what the cloud copy already holds."""
    return merge_setup(_setup_stamp(video_id).get("setup"), library.read_setup(video_id), _shared_setup(video_id, manifest))


def push_setup(video_id: str, setup: dict) -> bool:
    """Share a changed playing setup with the cloud copy of the song, if there is one. Nothing is rendered or uploaded:
    the committed manifest is sent again with the changes. Quiet when offline or not signed in."""
    cloud = current()
    if not cloud:
        return False
    try:
        manifest = cloud.manifest(video_id)
        if not manifest:
            return False
        keep = ("id", "title", "artist", "duration", "model", "quality", "stems", "files")
        local = library.clean_setup(setup)
        merged = merge_setup(_setup_stamp(video_id).get("setup"), local, _shared_setup(video_id, manifest))
        committed = cloud.commit(video_id, {**{k: manifest[k] for k in keep if k in manifest}, "setup": merged})
        if library.read_setup(video_id) == local:  # not edited again while this was on its way
            library.write_setup(video_id, merged)
        _write_setup_stamp(video_id, committed.get("rev"), merged)
        return True
    except (CloudError, httpx.HTTPError, OSError, ValueError):
        return False
    finally:
        cloud.close()


def pull_setup(video_id: str) -> dict | None:
    """The cloud copy of a song's playing setup (key, tuning, skips, …), taken when this copy has not changed since
    the last sync. Otherwise the changes made here are joined with the cloud's and pushed, so neither side is lost. None
    means: keep what is here. Quiet when offline or not signed in."""
    cloud = current()
    if not cloud:
        return None
    try:
        manifest = cloud.manifest(video_id)
        if not manifest or manifest.get("rev") is None:
            return None
        rev = manifest["rev"]
        stamp = _setup_stamp(video_id)
        local = library.read_setup(video_id)
        shared = _shared_setup(video_id, manifest)
        if stamp.get("rev") == rev and stamp.get("setup") == local == shared:
            return None  # already synced at this revision and unchanged here since; edits travel by push_setup
        if local == stamp.get("setup") or (not stamp and not local):
            if local != shared:
                library.write_setup(video_id, shared)
            _write_setup_stamp(video_id, rev, shared)
            return shared
        cloud.close()
        if push_setup(video_id, local):  # changed here since the last sync: share it, keeping what others changed
            return library.read_setup(video_id)
        return None
    except (CloudError, httpx.HTTPError, OSError, ValueError):
        return None
    finally:
        cloud.close()


_tab_seen: dict[str, str] = {}  # song -> hash of the cloud tab already looked at
_tab_tried: dict[str, float] = {}


def _tab_bytes(video_id: str) -> tuple[dict, bytes] | None:
    """This song's tab as shared: the user's edits laid over it, without the local `synced` marks."""
    tab = tabdata.read(video_id)
    if not tab or not tab.get("found"):
        return None
    tab = {**tab, "tracks": {k: {a: b for a, b in p.items() if a != "synced"} for k, p in tab["tracks"].items()}}
    return tab, json.dumps(tab, ensure_ascii=False, separators=(",", ":")).encode()


def push_tab(video_id: str) -> bool:
    """Share the song's tab (an imported file or slice, or the user's edits) with the cloud copy, if there is one, so phones and
    other computers get it. Only tab.json is sent and the committed manifest is sent again with its new hash. What other devices
    added meanwhile is taken first when nothing here would be lost. Quiet when offline, signed out or the song is not in the cloud."""
    pull_tab(video_id, every=0.0)
    cloud = current()
    if not cloud:
        return False
    try:
        manifest = cloud.manifest(video_id)
        shared = _tab_bytes(video_id)
        if not manifest or not shared:
            return False
        tab, data = shared
        digest = sha256(data)
        files = [f for f in manifest.get("files", []) if f.get("path") != "tab.json"]
        if not any(f.get("path") == "tab.json" and f.get("sha256") == digest for f in manifest.get("files", [])):
            cloud.put_file(video_id, "tab.json", data, digest)
        files.append({"path": "tab.json", "sha256": digest, "bytes": len(data)})
        keep = ("id", "title", "artist", "duration", "model", "quality", "stems")
        cloud.commit(video_id, {**{k: manifest[k] for k in keep if k in manifest}, "files": files, "setup": _setup_for(video_id, manifest)})
        _tab_seen[video_id] = digest  # our own tab, nothing to pull back
        tabdata.write_synced(video_id, tabdata.shared_sigs(tab))
        return True
    except (CloudError, httpx.HTTPError, ValueError, OSError):
        return False
    finally:
        cloud.close()


_tab_timers: dict[str, threading.Timer] = {}


def push_tab_soon(video_id: str, delay: float = 4.0) -> None:
    """Share the tab once the user has stopped editing for `delay` seconds (every keystroke saves)."""
    if not load_credential():
        return
    with _sync_lock:
        if old := _tab_timers.pop(video_id, None):
            old.cancel()
        t = _tab_timers[video_id] = threading.Timer(delay, lambda: (_tab_timers.pop(video_id, None), push_tab(video_id)))
        t.daemon = True
        t.start()


def pull_tab(video_id: str, every: float = 120.0) -> bool:
    """Take the cloud copy's tab (imports and edits) when it differs and nothing of this computer's own work would be lost, so
    every device shows the same tabs. Checked at most once per `every` seconds per song. Quiet when offline, signed out or the
    song is not in the cloud."""
    with _sync_lock:
        if time.monotonic() - _tab_tried.get(video_id, -every) < every:
            return False
        _tab_tried[video_id] = time.monotonic()
    cloud = current()
    if not cloud:
        return False
    try:
        manifest = cloud.manifest(video_id)
        entry = next((f for f in (manifest or {}).get("files", []) if f.get("path") == "tab.json" and isinstance(f.get("sha256"), str)), None)
        if not entry or _tab_seen.get(video_id) == entry["sha256"]:
            return False
        with tempfile.TemporaryDirectory(prefix="prismix-tab-") as d:
            dest = Path(d) / "tab.json"
            _fetch(cloud, video_id, entry, dest)
            theirs = json.loads(dest.read_text("utf-8"))
        _tab_seen[video_id] = entry["sha256"]
        if not isinstance(theirs, dict) or not theirs.get("found") or not isinstance(theirs.get("tracks"), dict):
            return False
        mine = tabdata.read(video_id)
        have, want = tabdata.shared_sigs(mine if mine and mine.get("found") else None), tabdata.shared_sigs(theirs)
        if want == have:
            tabdata.write_synced(video_id, have)
            return False
        unsynced = have - tabdata.read_synced(video_id)  # this computer's work the cloud has not seen
        if unsynced and not have <= want:
            return False  # both sides changed: this computer's version stays and goes up with its next change
        return tabdata.adopt(video_id, theirs)
    except (CloudError, httpx.HTTPError, ValueError, OSError):
        return False
    finally:
        cloud.close()


# How the last playlist sync went, for the page: "synced", "unsupported" (the cloud server has no playlists
# endpoint yet), "offline" (not answering) or "off" (not signed in to a cloud); "" before the first try.
playlist_state = ""


def sync_playlists(cloud: Cloud) -> bool:
    """Brings the local playlists and the cloud's together: pull, merge, write both sides. True when they now agree.
    A concurrent writer makes the push fail; the next round merges its change in too."""
    global playlist_state
    for _ in range(3):
        got = cloud.playlists()
        if got is None:
            playlist_state = "unsupported"
            return False
        rev, remote = got
        merged = playlists.absorb(remote)
        if cloud.whoami().get("role") == "guest":
            playlist_state = "synced"  # a guest of one playlist takes it and changes nothing in the cloud
            return True
        if merged == playlists.merge(remote, []) or cloud.put_playlists(merged, rev):
            playlist_state = "synced"
            return True
    return False


def sync_playlists_quiet() -> bool:
    """Same, for the places that must never fail because of the network: nothing happens when offline or signed out."""
    global playlist_state
    cloud = current()
    if not cloud:
        playlist_state = "off"
        return False
    try:
        return sync_playlists(cloud)
    except (CloudError, httpx.HTTPError, ValueError):
        playlist_state = "offline"
        return False
    finally:
        cloud.close()


_last_sync = 0.0
_sync_lock = threading.Lock()


def sync_playlists_throttled(every: float = 60.0) -> bool:
    """Quiet sync, at most once per `every` seconds: the playlist list is read often."""
    global _last_sync
    with _sync_lock:
        if time.monotonic() - _last_sync < every:
            return False
        _last_sync = time.monotonic()
    return sync_playlists_quiet()


class Publisher:
    """Runs publishes in the background and remembers how each one went, so the page can poll."""

    def __init__(self) -> None:
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()

    def start(self, cloud: Cloud, video_id: str, model: str = "", kind: str = "publish") -> str:
        with self.lock:
            for jid, j in self.jobs.items():
                if j["videoId"] == video_id and j["kind"] == kind and j["state"] == "running":
                    cloud.close()
                    return jid
            self.jobs = {k: v for k, v in self.jobs.items() if v["state"] == "running" or time.time() - v["at"] < 600}
            jid = uuid.uuid4().hex[:12]
            job = self.jobs[jid] = {"id": jid, "kind": kind, "videoId": video_id, "model": model, "state": "running", "step": "", "done": 0, "total": 0, "at": time.time(),
                                    "stop": threading.Event()}
        threading.Thread(target=self._run, args=(job, cloud), daemon=True).start()
        return jid

    def _run(self, job: dict, cloud: Cloud) -> None:
        def progress(step, done, total):
            if job["stop"].is_set():
                raise CloudError("Cancelled")  # files already sent stay invisible: a song shows up only at its commit
            job.update(step=step, done=done, total=total)

        try:
            if job["kind"] == "voices":
                job["result"] = sync_voices(cloud, job["videoId"], job["model"])
            elif job["kind"] == "download":
                job["result"] = download(cloud, job["videoId"], progress)
            else:
                job["result"] = publish(cloud, job["videoId"], job["model"], progress)
            job["state"] = "done"
        except (CloudError, export.ExportError, pipeline.PipelineError, ValueError) as e:
            job.update(state="error", error=str(e))
        except OSError as e:
            logging.exception("Cloud %s failed for %s at %s", job["kind"], job["videoId"], job["step"])
            action = "Download" if job["kind"] == "download" else "Upload"
            code = getattr(e, "winerror", None) or e.errno
            job.update(state="error", error=f"{action} failed at {job['step'] or 'manifest'}: {e.strerror or type(e).__name__}" + (f" ({code})" if code else ""))
        except Exception as e:  # noqa: BLE001 - never leave the page polling a job that died
            logging.exception("Cloud %s failed for %s at %s", job["kind"], job["videoId"], job["step"])
            job.update(state="error", error="Publishing failed" if job["kind"] == "publish" else
                       f"Download failed at {job['step'] or 'manifest'}: {type(e).__name__} (see prismix.log)")
        finally:
            job["at"] = time.time()
            cloud.close()

    def cancel(self, jid: str) -> bool:
        job = self.jobs.get(jid)
        if not job or job["state"] != "running":
            return False
        job["stop"].set()
        return True

    def get(self, jid: str) -> dict | None:
        return self.jobs.get(jid)
