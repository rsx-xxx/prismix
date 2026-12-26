from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import mimetypes
import os
import re
import sys
import threading
import time
from contextlib import asynccontextmanager
from typing import Literal
from urllib.parse import quote, urlparse

import httpx
from fastapi import (
    BackgroundTasks,
    FastAPI,
    File,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.staticfiles import StaticFiles

from . import (
    REPO,
    __version__,
    analysis,
    autotab,
    browser,
    client,
    cloud,
    enhance,
    export,
    harmony,
    hflogin,
    lan,
    library,
    lyrics,
    markers,
    mashup,
    midi,
    notes,
    notify,
    original,
    perms,
    pipeline,
    playlists,
    quality,
    recordings,
    soundslice,
    spotify,
    tabdata,
    tabfiles,
    tabs,
    updates,
    uploads,
    voices,
)
from . import band as band_mod
from . import prefs as prefs_mod
from .band import Band
from .config import DEFAULT_CHANNEL, LIBRARY_DIR, MIX_MODEL, MODELS, WEB_DIR
from .jobs import JobManager
from .prefetch import Prefetcher

log = logging.getLogger(__name__)


class ReprocessRequest(BaseModel):
    dry_run: bool = Field(default=False, alias="dryRun")


class ProcessRequest(BaseModel):
    url: str
    model: str = Field(default_factory=quality.default_model)
    tasks: Literal["all", "stems", "chords"] = "all"
    urgent: bool = False


# The changes a phone may make: edit playlists, and ask for a song (one job at the default quality, queued behind the host's own; never import, urgent or custom processing).
PLAYLIST_EDIT = re.compile(r"^/api/playlists(?:/[0-9a-f]{10}(?:/items(?:/[A-Za-z0-9_-]{11})?)?)?$|^/api/request$")


class SongRequest(BaseModel):
    """A song another device found and wants the host to prepare, in the background."""
    url: str = Field(max_length=300)
    title: str = Field(default="", max_length=160)
    by: str = Field(default="", max_length=40)


MAX_WAITING = 25  # what other devices may leave in the queue at once


class FolderRequest(BaseModel):
    folder: str


class SoundsliceKey(BaseModel):
    app: str = Field(max_length=200)
    password: str = Field(max_length=200)


class SoundsliceImport(BaseModel):
    video_id: str = Field(alias="videoId")
    hash: str = Field(max_length=12)


class RecordRequest(BaseModel):
    kind: Literal["guitar", "bass", "keys"]
    name: str = Field(default="", max_length=60)
    notes: list[tuple[int, float, float]] = Field(max_length=20000)  # MIDI pitch, start and end in seconds of the song


class RecordedStem(BaseModel):
    kind: Literal["keys", "guitar", "bass"]
    label: str = Field(default="", max_length=60)
    notes: list[tuple[int, float, float]] = Field(max_length=20000)


class PlaylistItem(BaseModel):
    id: str
    title: str = ""
    channel: str = ""
    duration: float = 0


class PlaylistCreate(BaseModel):
    name: str = Field(default="Playlist", max_length=200)
    cover: str = Field(default="", max_length=playlists.MAX_COVER)
    items: list[PlaylistItem] = Field(default_factory=list, max_length=500)


class PlaylistPatch(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    cover: str | None = Field(default=None, max_length=playlists.MAX_COVER)  # "" removes it
    order: list[str] | None = Field(default=None, max_length=500)


class PlaylistImport(BaseModel):
    url: str = Field(min_length=8, max_length=400)
    model: str = Field(default_factory=quality.default_model)
    tasks: Literal["all", "stems"] = "all"


class JoinRequest(BaseModel):
    host: str = Field(min_length=1, max_length=300)


GET_APP_URL = "https://rsx-xxx.github.io/prismix/get/"


class BandConfig(BaseModel):
    name: str | None = Field(default=None, max_length=40)
    token: str | None = Field(default=None, max_length=32)
    locked: bool | None = None


def band_qr(url: str) -> str:
    """SVG QR for the phone link, empty when sharing is off or segno is missing."""
    if not url:
        return ""
    try:
        import io

        import segno
    except ImportError:
        return ""
    buf = io.BytesIO()
    segno.make(url, error="m").save(buf, kind="svg", scale=1, border=2, xmldecl=False, svgns=True)
    svg = buf.getvalue().decode()
    # segno sizes the SVG in pixels without a viewBox, so CSS sizing would crop it instead of scaling it
    return re.sub(r'width="(\d+)" height="(\d+)"', r'viewBox="0 0 \1 \2"', svg, count=1)


class TabsRequest(BaseModel):
    video_id: str = Field(alias="videoId")
    url: str | None = Field(default=None, max_length=300)


class TabEditRequest(BaseModel):
    bars: list[dict] = Field(max_length=1500)


class MashupRequest(BaseModel):
    lyrics: str | None = Field(default=None, max_length=200)
    chords: str | None = Field(default=None, max_length=200)


class AnalyzeRequest(BaseModel):
    video_id: str = Field(alias="videoId")
    model: str
    force: bool = False


class NoteRequest(BaseModel):
    op: str = Field(pattern="^(add|edit|del)$")
    note: dict


class ExportRequest(BaseModel):
    video_id: str = Field(alias="videoId")
    model: str
    stems: list[str] = Field(min_length=1, max_length=8)
    separate: bool = False
    tempo: float = 1.0
    semitones: float = 0.0
    format: str = "flac"
    volumes: dict[str, float] = {}


class UploadRename(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class SkipRange(BaseModel):
    s: float = Field(ge=0, le=86400)
    e: float = Field(ge=0, le=86400)


class SongSetup(BaseModel):
    semitones: int | None = Field(default=None, ge=-12, le=12)
    chord_key: int | None = Field(default=None, alias="chordKey", ge=-12, le=12)
    chord_lock: bool | None = Field(default=None, alias="chordLock")
    capo: int | None = Field(default=None, ge=0, le=11)
    tuning: str | None = Field(default=None, max_length=40)
    skips: list[SkipRange] | None = Field(default=None, max_length=64)


class CloudLogin(BaseModel):
    link: str = Field(max_length=2000)  # an invite link, or a join code
    host: str = Field(default="", max_length=300)  # where a join code goes; empty means the known band cloud


class AppLink(BaseModel):
    link: str = Field(max_length=2000)


class CloudInvite(BaseModel):
    label: str = Field(default="", max_length=32)
    kind: str = Field(default="link", pattern="^(link|code)$")
    playlist: str | None = Field(default=None, max_length=64)  # open this playlist only


class CloudPublish(BaseModel):
    video_id: str = Field(alias="videoId")
    model: str


class CloudDownload(BaseModel):
    video_id: str = Field(alias="videoId")


class OriginalRequest(BaseModel):
    video_id: str = Field(alias="videoId")
    kind: Literal["audio", "video"]
    format: str = "original"
    height: int | None = None


# Windows takes MIME types from the registry, where another program may have claimed .js as text/plain: a browser then
# refuses the page's modules. These are fixed here so the UI loads the same everywhere.
for _ext, _type in ((".js", "text/javascript"), (".mjs", "text/javascript"), (".css", "text/css"), (".json", "application/json"),
                    (".svg", "image/svg+xml"), (".wasm", "application/wasm"), (".woff2", "font/woff2")):
    mimetypes.add_type(_type, _ext)


class MediaFiles(StaticFiles):
    """Stems never change once written, so let the browser cache them hard."""

    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        if path.endswith((".flac", ".m4a")):
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path.endswith(".jpg"):
            resp.headers["Cache-Control"] = "public, max-age=86400, stale-while-revalidate=604800"  # covers rarely change; phones re-fetch dozens per scroll otherwise
        else:
            resp.headers["Cache-Control"] = "no-cache"
        return resp


class WebFiles(StaticFiles):
    """The UI is served to phones that keep the page open for days: always revalidate."""

    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        resp.headers["Cache-Control"] = "no-cache"
        return resp


def create_app() -> FastAPI:
    jobs = JobManager()
    prefetcher = Prefetcher(jobs)

    def _finished(job) -> None:
        """A song another device asked for is ready (or failed): tell whoever is at the host, quietly."""
        if (not job.error and job.kind in ("voices", "singers", "harmony")
                and voices.status(job.video_id, job.model)["split"] and (cl := cloud.current())):
            app.state.publisher.start(cl, job.video_id, job.model, kind="voices")
        if not job.by:
            return
        meta = None
        with contextlib.suppress(Exception):
            meta = library.read_meta(job.video_id, job.model)
        title = (meta or {}).get("title") or job.label or "A song"
        if job.error:
            if job.error != "Cancelled":
                notify.banner("Could not prepare a song", f"{title}, asked for by {job.by}: {job.error}", ident="prismix-request")
        else:
            notify.banner("Song ready", f"{title}, asked for by {job.by}", ident="prismix-request")

    jobs.on_finish = _finished

    def busy() -> str | None:
        """Why the app must not restart right now, or None."""
        if any(not j.finished for j in jobs.listing()):
            return "splitting songs"
        if any(j["state"] == "running" for j in list(app.state.publisher.jobs.values())):
            return "syncing the band cloud"
        return None

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
        jobs.start()
        prefetcher.start()
        threading.Thread(target=pipeline.backfill_covers, name="covers", daemon=True).start()
        threading.Thread(target=cloud.sync_playlists_quiet, name="playlists-sync", daemon=True).start()
        updates.auto(busy, lambda: os._exit(0))
        yield
        await prefetcher.stop()
        await jobs.stop()

    _titles: dict[str, str | None] = {}
    app = FastAPI(title="Prismix", lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.band = band = Band()
    app.state.upstream = None  # the host this desktop has joined, if any

    @app.middleware("http")
    async def own_hosts_only(request: Request, call_next):
        # Another local app may live at https://nsgen.localhost/: a request for any other *.localhost name is not ours.
        host = (request.headers.get("host") or "").rsplit(":", 1)[0].strip("[]").lower()
        if host.endswith(".localhost") and host != "stems.localhost":
            return Response(f"{host} is not Prismix", status_code=421)
        return await call_next(request)

    @app.middleware("http")
    async def lan_guard(request: Request, call_next):
        # Phones on the LAN may read the library and play it, never change or delete it.
        if not band_mod.is_loopback(request.client.host if request.client else None):
            path = request.url.path
            if path == "/" and request.method == "GET":  # a bare https://prismix.local/ is the phone page
                return RedirectResponse("/remote", status_code=307)
            if path.startswith("/api/band") or (request.method not in ("GET", "HEAD", "OPTIONS") and (band.locked or not PLAYLIST_EDIT.match(path))):
                return Response("Read-only for remote clients", status_code=403)
            if band.token and (path.startswith("/api/") or path.startswith("/media/")):
                given = request.headers.get("x-band-token") or request.query_params.get("k")
                if not band.token_ok(given):
                    return Response("PIN required", status_code=401)
        return await call_next(request)

    @app.middleware("http")
    async def no_cross_site(request: Request, call_next):
        # This computer's own API changes things (delete, open links, join a host): a web page open in another tab
        # must not be able to drive it, so a browser's cross-site write is refused. Non-browser callers send no Origin.
        if (request.method not in ("GET", "HEAD", "OPTIONS")
                and band_mod.is_loopback(request.client.host if request.client else None)
                and not band_mod.same_origin(request.headers.get("origin"), request.headers.get("host"))):
            return Response("Cross-site request", status_code=403)
        return await call_next(request)

    @app.middleware("http")
    async def joined(request: Request, call_next):
        # Joined to another host: this window's own data calls go there; LAN visitors still get this computer.
        up = app.state.upstream
        if up and band_mod.is_loopback(request.client.host if request.client else None):
            path = request.url.path
            if path == "/" and request.method == "GET":
                return RedirectResponse("/remote", status_code=307)
            if client.wants(path):
                return await client.forward(request, up)
        return await call_next(request)

    @app.middleware("http")
    async def fresh_api(request: Request, call_next):
        # a phone browser or the app's WebView must never replay an old library list
        response = await call_next(request)
        if request.url.path.startswith("/api/") and "cache-control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.websocket("/ws")
    async def band_ws(ws: WebSocket):
        # A page on another site could otherwise connect to this computer's socket and act as the host
        if band_mod.is_loopback(ws.client.host if ws.client else None) \
                and not band_mod.same_origin(ws.headers.get("origin"), ws.headers.get("host")):
            await ws.close(code=4403)
            return
        up = app.state.upstream
        if up and band_mod.is_loopback(ws.client.host if ws.client else None):
            await client.relay_ws(ws, up)
            return
        await band.serve(ws)

    @app.websocket("/ws/midi")
    async def midi_ws(ws: WebSocket):
        """Drum-kit hits from this computer's MIDI ports, for rehearsal follow. Only the app's own page may listen."""
        if not band_mod.is_loopback(ws.client.host if ws.client else None) \
                or not band_mod.same_origin(ws.headers.get("origin"), ws.headers.get("host")):
            await ws.close(code=4403)
            return
        await ws.accept()
        loop = asyncio.get_running_loop()
        session = midi.MidiSession(loop)

        async def pump():
            while True:
                await ws.send_json(await session.queue.get())

        async def watch():  # a kit plugged in or pulled out while the page is open
            while True:
                await asyncio.sleep(midi.RESCAN)
                if session.scan():
                    await ws.send_json(session.state())

        session.scan()
        await ws.send_json(session.state())
        tasks = [asyncio.create_task(pump()), asyncio.create_task(watch())]
        try:
            while True:
                msg = await ws.receive_json()
                if msg.get("type") == "ping":  # the page measures how its clock relates to ours from these
                    await ws.send_json({"type": "pong", "c": msg.get("c"), "s": time.monotonic() * 1000})
                elif msg.get("type") == "raw":  # a recording wants every note, with its release
                    session.raw = bool(msg.get("on"))
                elif msg.get("type") == "use":
                    session.use(str(msg.get("port") or ""))
                    await ws.send_json(session.state())
        except (WebSocketDisconnect, RuntimeError, ValueError):
            pass
        finally:
            for t in tasks:
                t.cancel()
            session.close()

    @app.get("/api/band")
    def band_status():
        # the app's own scheme makes the camera open the Prismix app directly; https opens any phone's browser
        app_url = re.sub(r"^https:", "prismix:", band.share_url)
        return {**band.status(), "name": lan.display_name(), "url": band.share_url, "qr": band_qr(band.share_url), "appQr": band_qr(app_url)}

    @app.get("/api/getapp")
    def get_app():
        # one code for every phone: the page behind it picks the Android APK or the iOS (AltStore) route from the scanner
        return {"url": GET_APP_URL, "qr": band_qr(GET_APP_URL)}

    @app.post("/api/band")
    async def band_config(body: BandConfig):
        band.configure(token=body.token, locked=body.locked)
        if body.locked is not None:
            await band.roster()
        if body.name is not None:
            lan.set_display_name(body.name)
        return band_status()

    def own_window(request: Request) -> None:
        """Joining a host is for the window on this computer, and never for a page in another tab or site."""
        if not band_mod.is_loopback(request.client.host if request.client else None):
            raise HTTPException(403, "Only on this computer")
        if not band_mod.same_origin(request.headers.get("origin"), request.headers.get("host")):
            raise HTTPException(403, "Cross-site request")

    @app.get("/api/permissions")
    async def permissions_state():
        # What macOS still has to allow for this app (microphone, unlock); empty once everything is allowed
        return await asyncio.to_thread(perms.state)

    @app.post("/api/permissions/{key}")
    async def permissions_grant(key: str, request: Request):
        own_window(request)
        if not await asyncio.to_thread(perms.grant, key):
            raise HTTPException(404, "Nothing to allow")
        return {"ok": True}

    @app.get("/api/client")
    def client_status(request: Request):
        own_window(request)
        up = app.state.upstream
        return up.status() if up else {"connected": False}

    @app.get("/api/client/hosts")
    def client_hosts(request: Request):
        own_window(request)
        return client.discover()

    @app.get("/api/client/probe")
    async def client_probe(host: str, request: Request):
        own_window(request)
        h = await asyncio.to_thread(client.probe, host)
        return {"available": bool(h), **(h or {})}

    @app.post("/api/client/connect")
    async def client_connect(body: JoinRequest, request: Request):
        own_window(request)
        try:
            up = await client.connect(body.host)
        except client.ConnectError as e:
            raise HTTPException(400, str(e)) from None
        old, app.state.upstream = app.state.upstream, up
        if old:
            await old.http.aclose()
        prefs_mod.merge({"resume": {"mode": "join", "host": body.host.strip()}})  # the next start looks for this band again
        return up.status()

    @app.post("/api/client/disconnect")
    async def client_disconnect(request: Request):
        own_window(request)
        old, app.state.upstream = app.state.upstream, None
        if old:
            await old.http.aclose()
        prefs_mod.merge({"resume": {"mode": "local"}})
        return {"connected": False}

    @app.get("/api/client/prefs")
    def client_prefs(request: Request):
        own_window(request)
        return prefs_mod.load()

    @app.put("/api/client/prefs")
    def client_prefs_put(body: dict, request: Request):
        own_window(request)
        try:
            return prefs_mod.merge(body)
        except ValueError as e:
            raise HTTPException(413, str(e)) from None

    # ── Band cloud: the cloud credential lives on this computer, so only its own window may use these ──
    app.state.publisher = cloud.Publisher()

    def cloud_for(request: Request) -> cloud.Cloud:
        own_window(request)
        cl = cloud.current()
        if not cl:
            raise HTTPException(401, "Sign in to the band cloud first")
        return cl

    @app.get("/api/cloud")
    def cloud_status(request: Request):
        own_window(request)
        cred = cloud.load_credential()
        host = urlparse(cred[0]).netloc if cred else ""
        return {"signedIn": bool(cred), "host": host, "band": cloud.band_for(host), "defaultHost": cloud.default_host()}

    @app.post("/api/cloud/login")
    def cloud_login(body: CloudLogin, request: Request):
        own_window(request)
        try:
            cloud.accept_link(body.link, body.host)
        except cloud.CloudError as e:
            raise HTTPException(e.status, str(e)) from None
        cloud.sync_playlists_quiet()  # the band's playlists are here the moment the sign-in is
        return cloud_status(request)

    @app.post("/api/app-link")
    def app_link(body: AppLink, request: Request):
        """A second launch of the app (a clicked prismix:// link on Windows starts a new process) hands its link to this one."""
        own_window(request)
        if not body.link.startswith("prismix://"):
            raise HTTPException(400, "Not a Prismix link")
        from . import desktop

        threading.Thread(target=desktop.open_link, args=(body.link,), daemon=True, name="app-link").start()
        return {"ok": True, "app": "prismix"}

    @app.get("/api/media")
    def media_state(request: Request):
        """What this computer plays, for keyboard tools (Karabiner, a script on F8) that route the Play key themselves."""
        own_window(request)
        from . import desktop

        if desktop._media:
            s = desktop._media._state
            return {"loaded": bool(s), "playing": bool(s.get("playing")), "title": s.get("title", "")}
        on = band.host is not None and bool(band.state.get("id"))
        return {"loaded": on, "playing": on and bool(band.state.get("playing")), "title": ""}

    @app.post("/api/media/{op}")
    async def media_key(op: Literal["play", "pause", "toggle"], request: Request):
        own_window(request)
        now = media_state(request)
        if not now["loaded"]:
            raise HTTPException(409, "No song is open")
        from . import desktop

        if desktop._media:
            desktop._media._call(op)
        else:  # open in a browser: the page listens on the band socket
            await band._send(band.host, {"t": "cmd", "op": ("pause" if now["playing"] else "play") if op == "toggle" else op})
        return {"ok": True}

    @app.post("/api/cloud/invite")
    def cloud_invite(body: CloudInvite, request: Request):
        cl = cloud_for(request)
        try:
            if body.playlist:
                if not playlists.get(body.playlist):
                    raise HTTPException(404, "Playlist not found")
                if cl.whoami().get("role") == "guest":
                    raise HTTPException(403, "A guest cannot share")
                if not cloud.sync_playlists(cl):  # the cloud must hold the playlist before a link can be tied to it
                    raise HTTPException(409, "The cloud does not have this playlist yet")
            if body.kind == "code":
                return {"code": cl.invite_code(body.label, body.playlist)}
            return {"link": cl.invite(body.label, body.playlist)}
        except cloud.CloudError as e:
            raise HTTPException(e.status, str(e)) from None

    @app.get("/api/cloud/playlists/status")
    async def cloud_playlists_status():
        if not cloud.load_credential():
            return {"state": "off"}
        if not cloud.playlist_state:
            await asyncio.to_thread(cloud.sync_playlists_quiet)
        return {"state": cloud.playlist_state}

    @app.post("/api/cloud/playlists/sync")
    async def cloud_playlists_sync(request: Request):
        own_window(request)
        if not cloud.load_credential():
            return {"synced": False}
        return {"synced": await asyncio.to_thread(cloud.sync_playlists_quiet)}

    @app.post("/api/cloud/logout")
    def cloud_logout(request: Request):
        own_window(request)
        cloud.clear_credential()
        return {"signedIn": False, "host": "", "band": cloud.band_for("")}

    @app.get("/api/cloud/index")
    def cloud_index(request: Request):
        cl = cloud_for(request)
        try:
            return {"songs": cloud.voice_updates(cl, cl.index())}
        except cloud.CloudError as e:
            raise HTTPException(e.status, str(e)) from None
        finally:
            cl.close()

    @app.get("/api/cloud/files/{video_id}/{rel:path}")
    def cloud_file(video_id: str, rel: str, request: Request):
        cl = cloud_for(request)
        if not library.VIDEO_ID_RE.match(video_id) or not cloud.valid_path(rel):
            cl.close()
            raise HTTPException(404, "Not found")
        fwd = {k: v for k, v in request.headers.items() if k in ("range", "if-range")}
        try:
            r = cl.http.send(cl.http.build_request("GET", f"/files/{video_id}/{rel}", headers=fwd), stream=True)
        except Exception:  # noqa: BLE001
            cl.close()
            raise HTTPException(502, "The cloud is not answering") from None
        keep = ("content-type", "content-length", "content-range", "accept-ranges", "etag")
        return StreamingResponse(r.iter_raw(), status_code=r.status_code, headers={k: v for k, v in r.headers.items() if k in keep},
                                 background=BackgroundTask(lambda: (r.close(), cl.close())))

    @app.delete("/api/cloud/songs/{video_id}")
    def cloud_delete(video_id: str, request: Request):
        cl = cloud_for(request)
        if not library.VIDEO_ID_RE.match(video_id):
            cl.close()
            raise HTTPException(404, "Not found")
        try:
            cl.delete_song(video_id)
        except cloud.CloudError as e:
            raise HTTPException(e.status, str(e)) from None
        finally:
            cl.close()
        return {"ok": True}

    @app.post("/api/cloud/publish")
    def cloud_publish(req: CloudPublish, request: Request):
        cl = cloud_for(request)
        try:
            ready = library.read_meta(req.video_id, req.model)
        except ValueError:
            ready = None
        if not ready:
            cl.close()
            raise HTTPException(404, "That song is not processed yet")
        return {"job": app.state.publisher.start(cl, req.video_id, req.model)}

    @app.post("/api/cloud/voices")
    def cloud_voices(req: CloudPublish, request: Request):
        if req.model not in MODELS or not library.VIDEO_ID_RE.fullmatch(req.video_id):
            raise HTTPException(404, "Not found")
        if jobs.active(req.video_id):
            raise HTTPException(409, "This song is still being processed.")
        return {"job": app.state.publisher.start(cloud_for(request), req.video_id, req.model, kind="voices")}

    @app.post("/api/cloud/download")
    def cloud_download(req: CloudDownload, request: Request):
        cl = cloud_for(request)
        if not library.VIDEO_ID_RE.match(req.video_id):
            cl.close()
            raise HTTPException(404, "Not found")
        if jobs.active(req.video_id):
            cl.close()
            raise HTTPException(409, "This song is being processed. Try downloading it when processing finishes.")
        return {"job": app.state.publisher.start(cl, req.video_id, kind="download")}

    @app.get("/api/cloud/publish/{job_id}")
    def cloud_publish_status(job_id: str, request: Request):
        own_window(request)
        job = app.state.publisher.get(job_id)
        if not job:
            raise HTTPException(404, "Unknown job")
        return {k: v for k, v in job.items() if k not in ("at", "stop")}

    @app.post("/api/cloud/publish/{job_id}/cancel")
    def cloud_publish_cancel(job_id: str, request: Request):
        own_window(request)
        if not app.state.publisher.cancel(job_id):
            raise HTTPException(404, "That upload already finished")
        return {"ok": True}

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return Response(status_code=204)

    @app.get("/remote/hello")
    def remote_hello():
        # Unauthenticated on purpose: lets the phone app tell a Prismix host from any other web server while scanning.
        return {"app": "prismix", "version": __version__, "id": lan.host_id(), "name": lan.display_name(), "domain": lan.host_name(), "pin": bool(band.token)}

    @app.get("/remote")
    def remote():
        return FileResponse(WEB_DIR / "remote.html", headers={"Cache-Control": "no-cache"})

    @app.get("/mini")
    def mini():
        return FileResponse(WEB_DIR / "mini.html", headers={"Cache-Control": "no-cache"})

    @app.get("/api/version")
    def app_version():
        tag = "desktop-v" if getattr(sys, "prismix_version", None) else "v"
        return {"version": __version__, "url": f"{REPO}/releases/tag/{tag}{__version__}"}

    @app.get("/api/update")
    def update_info():
        return {**updates.check(), **updates.status(), "waiting": busy()}

    @app.post("/api/update/check")
    def update_check(request: Request):
        own_window(request)
        return {**updates.check(force=True), **updates.status(), "waiting": busy(), "current": __version__}

    @app.post("/api/update/install")
    def update_install(request: Request):
        own_window(request)
        try:
            return updates.install(lambda: os._exit(0), busy)
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from e

    @app.post("/api/update/restart")
    def update_restart(request: Request):
        own_window(request)
        try:
            return updates.restart(lambda: os._exit(0), busy)
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from e

    @app.get("/api/models")
    def models():
        return {
            "default": quality.default_model(),
            "profile": {"id": quality.active().id, "label": quality.active().label, "stems": quality.active().stems},
            "models": [
                {"id": m.id, "label": m.label, "hint": m.hint, "stems": list(m.stems), "legacy": m.legacy}
                for m in MODELS.values()
            ],
        }

    @app.get("/api/quality")
    def get_quality(model: str | None = None, seconds: int = quality.TYPICAL_SEC):
        model = model or quality.default_model()
        if model not in MODELS or model == MIX_MODEL:
            raise HTTPException(400, "Unknown model")
        return {"current": quality.for_model(model).id, **quality.estimates(model, max(10, min(seconds, 3600)))}

    @app.get("/api/hardware")
    def get_hardware():
        """This computer's spec, the split profiles with their time here, and which one is in use and why."""
        return quality.machine_report()

    @app.put("/api/hardware/profile")
    def put_hardware_profile(body: dict, request: Request):
        own_window(request)
        try:
            quality.set_profile(str(body.get("profile", "")))
        except ValueError as e:
            raise HTTPException(400, str(e)) from None
        return quality.machine_report()

    @app.post("/api/library/reprocess")
    def reprocess(req: ReprocessRequest, request: Request):
        """Bring the library up to Default mode (the profile chosen for this computer): every song without a split as good gets one, and a Default
        split made at a lower quality is redone. A dry run only counts the work and names the songs."""
        own_window(request)
        best = quality.default_model()
        top = quality.for_model(best).id
        todo = []
        for item in library.list_library():
            if not [m for m in item["models"] if m != MIX_MODEL]:
                continue  # chords only: nothing was ever split
            kind = quality.upgrade_needed(item["models"], item.get("quality") or {})
            if kind:
                meta = library.read_meta(item["id"], best) if kind == "resplit" else None
                todo.append((item, kind, float((meta or item).get("duration") or quality.TYPICAL_SEC)))
        level = next(lv for lv in quality.estimates(best)["levels"] if lv["id"] == top)
        seconds = sum(level["timeSec"] / quality.TYPICAL_SEC * d for _, _, d in todo)
        if not req.dry_run:
            for item, kind, _ in todo:
                jobs.submit(item["id"], best, kind, quality=top if kind == "resplit" else None)
        live = quality.active()
        return {"songs": len(todo), "seconds": round(seconds), "titles": [i["title"] for i, _, _ in todo][:50],
                "mode": f"{live.stems} stems, {live.label}"}

    @app.get("/api/library")
    def list_library():
        return library.list_library()

    def with_default_skips(video_id: str, setup: dict) -> dict:
        """The setup for a player: a song without skips of its own also gets `autoSkips`, the stretches without music."""
        if "skips" in setup or not (auto := markers.default_skips(video_id)):
            return setup
        return {**setup, "autoSkips": auto}

    @app.get("/api/library/{video_id}/setup")
    def get_setup(video_id: str):
        try:
            pulled = cloud.pull_setup(video_id)
            setup = pulled if pulled is not None else library.read_setup(video_id)
            if "skips" not in setup and library.read_info(video_id):
                markers.get(video_id)  # the default skips come from these
            return with_default_skips(video_id, setup)
        except ValueError:
            raise HTTPException(404, "Not found") from None

    @app.put("/api/library/{video_id}/setup")
    async def put_setup(video_id: str, body: SongSetup):
        """Remember how the song is played (key, capo, tuning); songs in the Band cloud share it with everyone."""
        try:
            if not library.read_info(video_id):
                raise HTTPException(404, "Not found")
            setup = library.write_setup(video_id, body.model_dump(by_alias=True, exclude_none=True))
        except ValueError:
            raise HTTPException(404, "Not found") from None
        await asyncio.to_thread(cloud.push_setup, video_id, setup)
        return with_default_skips(video_id, library.read_setup(video_id))  # with what other devices changed meanwhile

    @app.get("/api/library/{video_id}/{model}")
    def get_track(video_id: str, model: str):
        try:
            meta = library.read_meta(video_id, model)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not meta:
            raise HTTPException(404, "Not processed yet")
        return meta

    @app.patch("/api/library/{video_id}")
    def rename_track(video_id: str, body: UploadRename):
        """Rename an uploaded file; songs from YouTube/Spotify keep their own titles."""
        try:
            info = library.rename(video_id, body.title)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not info or not info["title"]:
            raise HTTPException(404, "Only uploaded files can be renamed")
        return info

    @app.delete("/api/library/{video_id}")
    def delete_track(video_id: str):
        try:
            ok = library.delete(video_id)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not ok:
            raise HTTPException(404, "Not found")
        return {"ok": True}

    @app.post("/api/open-link")
    def open_link(url: str = Query(min_length=8, max_length=2000)):
        """Open a link on the host machine in Zen (remote clients never get here: the guard blocks their POSTs)."""
        if urlparse(url).scheme not in ("http", "https"):
            raise HTTPException(400, "Only web links")
        browser.open_url(url)
        return {"ok": True}

    @app.get("/api/config")
    def config():
        return {"googleClientId": os.environ.get("PRISMIX_GOOGLE_CLIENT_ID", "")}

    @app.get("/api/channel-playlists")
    async def channel_playlists():
        handle = os.environ.get("PRISMIX_CHANNEL", DEFAULT_CHANNEL)
        return {"handle": handle, "items": await asyncio.to_thread(pipeline.channel_playlists, handle)}

    @app.get("/api/playlist")
    async def playlist(url: str = Query(min_length=8, max_length=400)):
        try:
            return await asyncio.to_thread(read_collection, url)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except pipeline.PipelineError as e:
            raise HTTPException(502, str(e)) from e
        except soundslice.SoundsliceError as e:
            raise HTTPException(422, str(e)) from e

    @app.get("/api/search")
    async def search(q: str = Query(min_length=2, max_length=200), offset: int = Query(0, ge=0, le=200),
                     limit: int = Query(10, ge=1, le=30)):
        try:
            return await asyncio.to_thread(pipeline.search, q, limit, offset)
        except Exception as e:
            log.warning("search failed: %s", e)
            raise HTTPException(502, "YouTube search failed") from e

    @app.post("/api/process")
    def process(req: ProcessRequest):
        if req.model not in MODELS:
            raise HTTPException(400, "Unknown model")
        video_id = library.parse_video_id(req.url)
        if not video_id and spotify.is_spotify(req.url):
            try:
                video_id = spotify.video_id(req.url)
            except pipeline.PipelineError as e:
                raise HTTPException(400, str(e)) from e
        if not video_id:
            raise HTTPException(400, "That does not look like a YouTube or Spotify link")
        model = MIX_MODEL if req.tasks == "chords" else req.model
        if model == MIX_MODEL and req.tasks != "chords":
            raise HTTPException(400, "Unknown model")
        if library.read_meta(video_id, model):
            wants_analysis = req.tasks == "all" and not analysis.read_structure(video_id)
            if not wants_analysis:
                return {"cached": True, "videoId": video_id, "model": model}
            job = jobs.submit(video_id, model, "analyze", req.urgent)
        else:
            job = jobs.submit(video_id, model, "stems" if req.tasks == "stems" else "split", req.urgent)
        return {"cached": False, "videoId": video_id, "model": model, "job": job.snapshot()}

    @app.post("/api/request")
    def request_song(req: SongRequest):
        """Another device found a song: prepare it on this computer in the background, at the default quality."""
        if sum(1 for j in jobs.listing() if not j.finished) >= MAX_WAITING:
            raise HTTPException(429, "The host's queue is full. Try again in a while.")
        out = process(ProcessRequest(url=req.url, tasks="all"))
        who = re.sub(r"[\x00-\x1f]", " ", req.by).strip() or "Another device"
        if out["cached"]:
            return out
        job = jobs.get(out["job"]["id"])
        if job and not job.by:
            job.by, job.label = who, re.sub(r"[\x00-\x1f]", " ", req.title).strip()
            out["job"] = job.snapshot()
            notify.banner("Song requested", f"{who} added {job.label or 'a song'} to the queue", ident="prismix-request")
        return out

    def _start(video_id: str, model: str, tasks: str):
        """Queue a song unless it is already prepared; returns the job or None when cached."""
        if (library.read_info(video_id) or {}).get("fromCloud") and any(library.read_meta(video_id, m) for m in MODELS):
            return None
        if library.read_meta(video_id, model):
            if tasks != "all" or analysis.read_structure(video_id):
                return None
            return jobs.submit(video_id, model, "analyze")
        return jobs.submit(video_id, model, "stems" if tasks == "stems" else "split")

    def read_collection(url: str) -> dict:
        """{"title", "cover", "items"} of a YouTube, Spotify or Soundslice playlist link."""
        full = url if "://" in url else f"https://{url}"
        if lid := soundslice.parse_list(url):
            return soundslice.resolve_list(lid)
        if spotify.is_spotify(url):
            return spotify.resolve(url)
        if (urlparse(full).hostname or "").lower() not in library.YT_HOSTS:
            raise ValueError("That does not look like a YouTube, Spotify or Soundslice playlist link")
        return pipeline.playlist(full)

    def with_cuts(pl: dict) -> dict:
        """The playlist with `cut` on each song whose skips shorten it, in seconds. Not stored: it follows the song's skips."""
        return {**pl, "items": [{**i, "cut": cut} if (cut := markers.skipped_seconds(i["id"])) else i for i in pl["items"]]}

    @app.get("/api/playlists")
    def playlists_list(bg: BackgroundTasks):
        bg.add_task(cloud.sync_playlists_throttled)  # changes made on a phone show up on the next load
        lists = playlists.list_all()
        ids = list(dict.fromkeys(i["id"] for p in lists for i in p["items"]))
        bg.add_task(markers.fill, ids)
        return [with_cuts(p) for p in lists]

    @app.post("/api/playlists")
    def playlists_create(req: PlaylistCreate, bg: BackgroundTasks):
        cover = req.cover if req.cover.startswith("data:") else playlists.fetch_cover(req.cover)
        pl = playlists.create(req.name, [i.model_dump() for i in req.items], cover=cover)
        bg.add_task(cloud.sync_playlists_quiet)
        return pl

    @app.post("/api/playlists/import")
    async def playlists_import(req: PlaylistImport, bg: BackgroundTasks):
        if req.model not in MODELS or req.model == MIX_MODEL:
            raise HTTPException(400, "Unknown model")
        url = req.url if "://" in req.url or soundslice.parse_list(req.url) else f"https://{req.url}"
        try:
            data = await asyncio.to_thread(read_collection, url)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except pipeline.PipelineError as e:
            raise HTTPException(502, str(e)) from e
        except soundslice.SoundsliceError as e:
            raise HTTPException(422, str(e)) from e
        for it in data["items"]:  # a Soundslice list: remember which slice belongs to which recording
            if it.get("slice"):
                soundslice.link(it["id"], it["slice"])
        if not data["items"]:
            raise HTTPException(404, "That playlist is empty or private")
        cover = await asyncio.to_thread(playlists.fetch_cover, data.get("cover") or "")
        pl = playlists.create(data["title"] or "Playlist", data["items"], source=url, cover=cover)
        bg.add_task(cloud.sync_playlists_quiet)
        for it in pl["items"]:
            _start(it["id"], req.model, req.tasks)
            if analysis.read_structure(it["id"]):  # already analysed: its slice can go in now
                bg.add_task(soundslice.attach_linked, it["id"])
        return pl

    @app.get("/api/playlists/{pid}/status")
    def playlist_status(pid: str):
        pl = playlists.get(pid)
        if not pl:
            raise HTTPException(404, "Not found")
        ready = {i["id"] for i in library.list_library()}
        out = {}
        for it in pl["items"]:
            job = jobs.active(it["id"])
            out[it["id"]] = ({"ready": True} if it["id"] in ready and not job
                             else {"ready": False, "job": job.snapshot() if job else None})
        return out

    @app.post("/api/playlists/{pid}/process")
    def playlist_process(pid: str, model: str | None = None, tasks: Literal["all", "stems"] = "all"):
        pl = playlists.get(pid)
        if not pl:
            raise HTTPException(404, "Not found")
        model = model or quality.default_model()
        if model not in MODELS or model == MIX_MODEL:
            raise HTTPException(400, "Unknown model")
        queued = sum(1 for it in pl["items"] if _start(it["id"], model, tasks))
        return {"queued": queued}

    @app.patch("/api/playlists/{pid}")
    def playlists_patch(pid: str, req: PlaylistPatch, bg: BackgroundTasks):
        pl = playlists.update(pid, name=req.name, order=req.order, cover=req.cover)
        if not pl:
            raise HTTPException(404, "Not found")
        bg.add_task(cloud.sync_playlists_quiet)
        return with_cuts(pl)

    @app.post("/api/playlists/{pid}/items")
    def playlists_add(pid: str, items: list[PlaylistItem], bg: BackgroundTasks):
        pl = playlists.add_items(pid, [i.model_dump() for i in items])
        if not pl:
            raise HTTPException(404, "Not found")
        bg.add_task(cloud.sync_playlists_quiet)
        return with_cuts(pl)

    @app.delete("/api/playlists/{pid}/items/{vid}")
    def playlists_remove(pid: str, vid: str, bg: BackgroundTasks):
        pl = playlists.remove_item(pid, vid)
        if not pl:
            raise HTTPException(404, "Not found")
        bg.add_task(cloud.sync_playlists_quiet)
        return with_cuts(pl)

    @app.delete("/api/playlists/{pid}")
    def playlists_delete(pid: str, bg: BackgroundTasks):
        if not playlists.delete(pid):
            raise HTTPException(404, "Not found")
        bg.add_task(cloud.sync_playlists_quiet)
        return {"ok": True}

    @app.post("/api/analyze")
    def analyze(req: AnalyzeRequest):
        try:
            meta = library.read_meta(req.video_id, req.model)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not meta:
            raise HTTPException(404, "Not processed yet")
        if not req.force and analysis.read_structure(req.video_id):
            return {"cached": True}
        kind = "reanalyze" if req.force else "analyze"
        return {"cached": False, "job": jobs.submit(req.video_id, req.model, kind).snapshot()}

    @app.post("/api/upload")
    async def upload(file: UploadFile = File(...)):
        # Starlette has already spooled the body to disk; save() streams it from there
        def blocks():
            while block := file.file.read(1 << 20):
                yield block

        try:
            return await asyncio.to_thread(uploads.save, blocks(), file.filename or "upload")
        except uploads.UploadError as e:
            raise HTTPException(400, str(e)) from e

    @app.post("/api/tabs")
    async def find_tabs(req: TabsRequest):
        try:
            return await asyncio.to_thread(tabs.lookup, req.video_id, req.url)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except tabs.TabsError as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/tabdata")
    async def import_tabdata(req: TabsRequest):
        # Tab from a Soundslice link the user pasted; it replaces whatever tab the track had
        try:
            tab = await asyncio.to_thread(tabdata.import_soundslice, req.video_id, req.url or "")
            if tab.get("status") != "duplicate":
                await asyncio.to_thread(cloud.push_tab, req.video_id)
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except tabdata.TabDataError as e:
            raise HTTPException(422, str(e)) from e

    @app.get("/api/soundslice")
    async def soundslice_state():
        return {"connected": soundslice.connected()}

    @app.post("/api/soundslice")
    async def soundslice_connect(req: SoundsliceKey, request: Request):
        own_window(request)
        try:
            return await asyncio.to_thread(soundslice.connect, req.app, req.password)
        except soundslice.SoundsliceError as e:
            raise HTTPException(422, str(e)) from e

    @app.delete("/api/soundslice")
    async def soundslice_disconnect(request: Request):
        own_window(request)
        await asyncio.to_thread(soundslice.disconnect)
        return {"connected": False}

    @app.get("/api/soundslice/find/{video_id}")
    async def soundslice_find(video_id: str):
        try:
            return {"slices": await asyncio.to_thread(soundslice.find, video_id)}
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except soundslice.SoundsliceError as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/soundslice/import")
    async def soundslice_import(req: SoundsliceImport):
        try:
            tab = await asyncio.to_thread(soundslice.import_slice, req.video_id, req.hash)
            if tab.get("status") != "duplicate":
                await asyncio.to_thread(cloud.push_tab, req.video_id)
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except soundslice.SoundsliceError as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/tabdata/{video_id}/record")
    async def record_tabdata(video_id: str, req: RecordRequest):
        # A take played on a MIDI instrument becomes a part of its own, written on the recording's bars
        try:
            tab = await asyncio.to_thread(tabdata.add_recorded, video_id, req.kind, req.notes, req.name)
            await asyncio.to_thread(cloud.push_tab, video_id)
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except tabdata.TabDataError as e:
            raise HTTPException(422, str(e)) from e

    @app.get("/api/tabdata/{video_id}")
    async def get_tabdata(video_id: str):
        # Guitar and bass tab for the Tab view; {"found": false} when there is none. Looked up once, then cached.
        try:
            if library.VIDEO_ID_RE.match(video_id):
                await asyncio.to_thread(cloud.pull_tab, video_id)  # tabs imported on another device arrive first
            return await asyncio.to_thread(tabdata.lookup, video_id)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except tabdata.TabDataError:
            return {"found": False}

    @app.get("/api/hf/login")
    async def hf_login_state(request: Request):
        own_window(request)
        return await asyncio.to_thread(hflogin.state)

    @app.post("/api/hf/login")
    async def hf_login_start(request: Request):
        own_window(request)
        try:
            return await asyncio.to_thread(hflogin.start)
        except hflogin.HFLoginError as e:
            raise HTTPException(422, str(e)) from e

    @app.get("/api/voices/{video_id}/{model}")
    async def voices_status(video_id: str, model: str):
        # Whether the vocal stem can be split into lead and backing, and whether it already is
        try:
            return {**await asyncio.to_thread(voices.status, video_id, model), "harmony": harmony.read(video_id)}
        except ValueError:
            raise HTTPException(404, "Not found") from None

    @app.post("/api/voices/{video_id}/{model}")
    async def voices_split(video_id: str, model: str):
        # Lead and backing vocals as separate stems: a job in the processing queue (a minute or two)
        try:
            st = await asyncio.to_thread(voices.status, video_id, model)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not st["hasVocals"]:
            raise HTTPException(422, "This track has no vocal stem")
        if st["split"]:
            return {"job": None}
        return {"job": jobs.submit(video_id, model, "voices", urgent=True).snapshot()}

    @app.post("/api/voices/{video_id}/{model}/singers")
    async def voices_singers(video_id: str, model: str):
        # A duet that was cut into lead and backing, cut again by who sings: a job in the processing queue
        try:
            st = await asyncio.to_thread(voices.status, video_id, model)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not st["hasVocals"]:
            raise HTTPException(422, "This track has no vocal stem")
        if st["singers"]:
            return {"job": None}
        return {"job": jobs.submit(video_id, model, "singers", urgent=True).snapshot()}

    async def _recorded(video_id: str, model: str, make):
        """Run a change to the recorded stems, then bring the cloud copy of the song along; the new metadata comes back."""
        try:
            meta = await asyncio.to_thread(make)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except recordings.RecordingError as e:
            raise HTTPException(422, str(e)) from e
        pushed = await asyncio.to_thread(cloud.push_stems, video_id, model)
        return {"meta": meta, "cloud": pushed}

    @app.post("/api/recordings/{video_id}/{model}")
    async def recording_audio(video_id: str, model: str, request: Request, kind: Literal["voice", "mic"] = "voice", label: str = "",
                              offset: float = 0.0):
        # A take from the microphone: the page sends its WAV as the body, with the song second its first sample belongs to
        own_window(request)
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > 200 * 1024 * 1024:
                raise HTTPException(413, "That recording is too long")
        if not -30.0 <= offset <= 36000.0:
            raise HTTPException(422, "Bad start time")
        return await _recorded(video_id, model, lambda: recordings.add_audio(video_id, model, kind, label.strip()[:60], bytes(body), offset))

    @app.post("/api/recordings/{video_id}/{model}/midi")
    async def recording_midi(video_id: str, model: str, req: RecordedStem, request: Request):
        # A MIDI take as a stem, sounded by the built-in synthesiser
        own_window(request)
        return await _recorded(video_id, model, lambda: recordings.add_midi(video_id, model, req.kind, req.label.strip(), req.notes))

    @app.delete("/api/recordings/{video_id}/{model}/{name}")
    async def recording_delete(video_id: str, model: str, name: str, request: Request):
        # Only a recorded stem can be deleted; the stems the separation made are refused
        own_window(request)
        return await _recorded(video_id, model, lambda: recordings.remove(video_id, model, name))

    @app.get("/api/tabdata/{video_id}/auto")
    async def auto_tabdata_missing(video_id: str):
        # Which instruments could be written out from the recording's own stems
        if not autotab.available():
            return {"available": False, "kinds": []}
        try:
            return {"available": True, "signedIn": await asyncio.to_thread(hflogin.logged_in), "kinds": sorted(await asyncio.to_thread(autotab.missing, video_id))}
        except ValueError:
            raise HTTPException(404, "Not found") from None

    @app.post("/api/tabdata/{video_id}/auto")
    async def auto_tabdata(video_id: str, size: str = "medium"):
        # Machine transcription of the stems the tab lacks; slow (minutes), so the client shows a spinner
        try:
            return await asyncio.to_thread(autotab.run, video_id, size)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except (autotab.AutoTabError, tabdata.TabDataError) as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/tabdata/{video_id}/check")
    async def check_tabdata(video_id: str, size: str = "medium"):
        # Holds the published tab up to each stem's own transcription; flags differing bars and writes the recording's version of them
        try:
            return await asyncio.to_thread(autotab.check, video_id, size)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except (autotab.AutoTabError, tabdata.TabDataError) as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/tabdata/{video_id}/file")
    async def import_tab_file(video_id: str, file: UploadFile = File(...)):
        # One score the user picked (Guitar Pro, MusicXML, MIDI) for this track; read whole, capped by tabfiles.MAX_BYTES
        data = await file.read(tabfiles.MAX_BYTES + 1)
        try:
            tab = await asyncio.to_thread(tabfiles.import_file, video_id, file.filename or "tab", data)
            if tab.get("status") != "duplicate":
                await asyncio.to_thread(cloud.push_tab, video_id)  # the song's cloud copy gets the new tab, for phones and other computers
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except (tabfiles.FileError, tabdata.TabDataError) as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/tabfiles")
    async def import_tab_folder(body: FolderRequest, request: Request):
        # A folder of the user's own Guitar Pro / MusicXML / MIDI files, matched to the library by name and checked against the audio
        own_window(request)
        try:
            result = await asyncio.to_thread(tabfiles.import_folder, body.folder)
            for m in result["matched"]:
                await asyncio.to_thread(cloud.push_tab, m["id"])
            return result
        except tabfiles.FileError as e:
            raise HTTPException(422, str(e)) from e

    @app.put("/api/tabdata/{video_id}/tracks/{key}")
    async def edit_tab_part(video_id: str, key: str, req: TabEditRequest):
        # The user's hand-edited bars for one part; kept beside the cached tab so a re-download never loses them
        try:
            tab = await asyncio.to_thread(tabdata.save_edit, video_id, key, req.bars)
            cloud.push_tab_soon(video_id)  # the cloud copy follows once the editing pauses
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except tabdata.TabDataError as e:
            raise HTTPException(422, str(e)) from e

    @app.delete("/api/tabdata/{video_id}/tracks/{key}")
    async def revert_tab_part(video_id: str, key: str):
        try:
            tab = await asyncio.to_thread(tabdata.revert_edit, video_id, key)
            cloud.push_tab_soon(video_id)
            return tab
        except ValueError:
            raise HTTPException(404, "Not found") from None

    @app.get("/api/lyrics/{video_id}")
    async def get_lyrics(video_id: str, q: str | None = Query(default=None, max_length=200), listen: bool = False):
        try:
            return await asyncio.to_thread(lyrics.lookup, video_id, (q or "").strip() or None, listen=listen)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        except lyrics.LyricsError as e:
            raise HTTPException(404, str(e)) from e

    @app.get("/api/mashup/{video_id}")
    def get_mashup(video_id: str):
        if not library.VIDEO_ID_RE.match(video_id) or not (info := library.read_info(video_id)):
            raise HTTPException(404, "Not found")
        return mashup.get(info)

    @app.put("/api/mashup/{video_id}")
    def put_mashup(video_id: str, req: MashupRequest):
        # Name the song the words come from and the song the chords come from; an empty value clears that source.
        if not library.VIDEO_ID_RE.match(video_id):
            raise HTTPException(404, "Not found")
        try:
            return mashup.save(video_id, req.model_dump(exclude_unset=True))
        except ValueError:
            raise HTTPException(404, "Not found") from None

    @app.get("/api/markers/{video_id}")
    async def get_markers(video_id: str):
        if not library.VIDEO_ID_RE.match(video_id):
            raise HTTPException(404, "Not found")
        return await asyncio.to_thread(markers.get, video_id)

    @app.get("/api/notes/{video_id}")
    async def get_notes(video_id: str):
        if not library.VIDEO_ID_RE.match(video_id):
            raise HTTPException(404, "Not found")
        return await asyncio.to_thread(notes.load, video_id)

    @app.post("/api/notes/{video_id}")
    async def edit_notes(video_id: str, req: NoteRequest):
        """Add, edit or delete a sticker over plain HTTP, so it works whether or not the band socket is up."""
        if not library.VIDEO_ID_RE.match(video_id):
            raise HTTPException(404, "Not found")
        try:
            items = await asyncio.to_thread(notes.apply, video_id, req.op, req.note, "Host")
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        await band.broadcast({"t": "notes", "id": video_id, "notes": items})
        return items

    @app.post("/api/export")
    async def export_audio(req: ExportRequest):
        if req.model not in MODELS:
            raise HTTPException(400, "Unknown model")
        spec = export.ExportSpec(
            req.video_id, req.model, req.stems, req.separate, req.tempo, req.semitones,
            req.format, req.volumes,
        )
        try:
            data, name, mime = await asyncio.to_thread(export.render, spec)
        except (export.ExportError, ValueError) as e:
            raise HTTPException(400, str(e)) from e
        return Response(data, media_type=mime, headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "no-store",
        })

    @app.get("/api/dl/{video_id}/original.m4a")
    async def phone_original(video_id: str):
        try:
            res = await asyncio.to_thread(original.audio, video_id, "m4a")
        except (export.ExportError, ValueError) as e:
            raise HTTPException(400, str(e)) from e
        return FileResponse(res.path, media_type=res.mime, headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(res.name)}",
            "Cache-Control": "no-store",
        }, background=BackgroundTask(res.cleanup))

    @app.get("/api/dl/{video_id}/{model}/{stem}.m4a")
    async def phone_stem(video_id: str, model: str, stem: str):
        if model not in MODELS:
            raise HTTPException(400, "Unknown model")
        spec = export.ExportSpec(video_id, model, [stem], format="m4a")
        try:
            data, name, mime = await asyncio.to_thread(export.render, spec)
        except (export.ExportError, ValueError) as e:
            raise HTTPException(400, str(e)) from e
        return Response(data, media_type=mime, headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "no-store",
        })

    @app.post("/api/original")
    async def original_media(req: OriginalRequest):
        def build() -> original.Result:
            if req.kind == "audio":
                return original.audio(req.video_id, req.format)
            return original.video(req.video_id, req.format, req.height)

        try:
            res = await asyncio.to_thread(build)
        except (export.ExportError, ValueError) as e:
            raise HTTPException(400, str(e)) from e
        return FileResponse(res.path, media_type=res.mime, headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(res.name)}",
            "Cache-Control": "no-store",
        }, background=BackgroundTask(res.cleanup))

    def _video_title(video_id: str) -> str | None:
        """Name of a queued song that has not been downloaded yet; looked up once in the background."""
        if video_id not in _titles:
            _titles[video_id] = None
            threading.Thread(target=_fetch_title, args=(video_id,), daemon=True).start()
        return _titles[video_id]

    def _fetch_title(video_id: str) -> None:
        try:
            r = httpx.get("https://www.youtube.com/oembed", params={"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"}, timeout=8)
            r.raise_for_status()
            _titles[video_id] = library.clean_title(r.json()["title"])
        except (httpx.HTTPError, ValueError, KeyError):
            _titles[video_id] = ""  # offline or removed video: stop asking

    @app.get("/api/jobs")
    def jobs_list():
        titles = {i["id"]: i.get("title") for pl in playlists.list_all() for i in pl["items"]}
        out = []
        for j in jobs.listing():
            try:
                meta = library.read_meta(j.video_id, j.model)
            except ValueError:
                meta = None
            title = (meta or {}).get("title") or titles.get(j.video_id) or (library.read_info(j.video_id) or {}).get("title") or _video_title(j.video_id)
            out.append({**j.snapshot(), "title": title or ("Unknown song" if title == "" else "Loading title…")})
        return out

    @app.get("/api/prefetch")
    def prefetch_status():
        return prefetcher.status()

    @app.get("/api/enhance")
    def get_enhance():
        """The harmony level, whether notation is written too, and what the background pass is doing."""
        return {**enhance.report(), "notationAvailable": autotab.available(), "work": prefetcher.status()}

    @app.put("/api/enhance")
    def put_enhance(body: dict, request: Request):
        own_window(request)
        try:
            enhance.configure(body.get("level"), body.get("notation"))
        except ValueError as e:
            raise HTTPException(400, str(e)) from None
        prefetcher.kick()
        return {**enhance.report(), "notationAvailable": autotab.available(), "work": prefetcher.status()}

    @app.get("/api/harmony")
    def harmony_songs():
        """Songs checked and found to have a second voice, with whether each is split already."""
        out = []
        for item in library.list_library():
            verdict = harmony.read(item["id"])
            model = harmony.model_of(item["id"])
            if verdict and verdict["harmony"] and model:
                out.append({"id": item["id"], "title": item["title"], "channel": item.get("channel", ""), "model": model,
                            "split": voices.status(item["id"], model)["split"], "score": verdict["score"]})
        return {"songs": out}

    @app.post("/api/harmony/split")
    def harmony_split(body: dict, request: Request):
        """Queue 'look for a second voice and split it' for these songs (a playlist's, or the ones ticked in settings). Songs already
        checked and found single-voiced, or already split, are skipped."""
        own_window(request)
        ids = [i for i in (body.get("ids") or []) if isinstance(i, str) and library.VIDEO_ID_RE.match(i)][:500]
        queued = skipped = 0
        for vid in ids:
            model = harmony.model_of(vid)
            verdict = harmony.read(vid)
            if not model or voices.status(vid, model)["split"] or (verdict and not verdict["harmony"]):
                skipped += 1
                continue
            jobs.submit(vid, model, "harmony")
            queued += 1
        return {"queued": queued, "skipped": skipped}

    @app.post("/api/voices/{video_id}/{model}/detect")
    async def voices_detect(video_id: str, model: str):
        # Listens for a second voice as a job in the processing queue; the verdict is kept with the song
        try:
            st = await asyncio.to_thread(voices.status, video_id, model)
        except ValueError:
            raise HTTPException(404, "Not found") from None
        if not st["hasVocals"]:
            raise HTTPException(422, "This track has no vocal stem")
        verdict = await asyncio.to_thread(harmony.read, video_id)
        if verdict or st["split"]:
            return {"job": None, "harmony": verdict}
        return {"job": jobs.submit(video_id, model, "detect").snapshot(), "harmony": None}

    @app.post("/api/jobs/{job_id}/promote")
    def jobs_promote(job_id: str):
        if not jobs.promote(job_id):
            raise HTTPException(404, "That job is not waiting any more")
        return {"ok": True}

    @app.post("/api/jobs/{job_id}/cancel")
    def jobs_cancel(job_id: str):
        if not jobs.cancel(job_id):
            raise HTTPException(404, "That job already finished")
        return {"ok": True}

    @app.get("/api/jobs/{job_id}/events")
    async def job_events(job_id: str, request: Request):
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(404, "Unknown job")

        async def stream():
            seen, idle = -1, 0
            while not await request.is_disconnected():
                if job.version != seen:
                    seen, idle = job.version, 0
                    yield f"data: {json.dumps(job.snapshot())}\n\n"
                    if job.finished:
                        return
                elif (idle := idle + 1) % 60 == 0:  # ~15 s: keep proxies from closing the stream
                    yield ": ping\n\n"
                await asyncio.sleep(0.25)

        return StreamingResponse(
            stream(), media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    app.mount("/media", MediaFiles(directory=LIBRARY_DIR), name="media")

    @app.get("/")
    def index():
        return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    app.mount("/", WebFiles(directory=WEB_DIR), name="web")
    return app


app = create_app()
