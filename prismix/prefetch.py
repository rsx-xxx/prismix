"""Fills in, in the background, what a library song is missing or has out of date: chords and structure, lyrics and tabs.
Every cached result carries the schema it was made with; when a release bumps a schema, the old results show up here as
missing and are redone, then the song is sent to the cloud again if it was published. Stems are never re-separated."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time

import httpx

from . import (
    analysis,
    autotab,
    cloud,
    enhance,
    export,
    harmony,
    hflogin,
    library,
    lyrics,
    tabdata,
    tabs,
    voices,
)
from .jobs import JobManager

log = logging.getLogger(__name__)

RETRY_AFTER = 24 * 3600  # a step that found nothing (no lyrics published, no tab, no network) is tried again after this long;
# the attempt is written beside the song so a restart of the app does not start the same work over
IDLE_SCAN = 20  # seconds between looks at the library while nothing is missing

SHEET_SITES_SINCE = 1797307888  # chord sheets are also looked for on amdm.ru and Ultimate Guitar since this time: earlier "found nothing" notes do not count
STEPS = ("chords", "lyrics", "tabs", "sheet", "harmony", "notation")
SCHEMAS = {"chords": ("structure", analysis.SCHEMA), "lyrics": ("lyrics", lyrics.SCHEMA), "tabs": ("tabs", tabdata.FORMAT), "sheet": ("sheet", 1), "harmony": ("harmony", harmony.VERSION), "notation": ("notation", 1)}  # step: (stage in info.json, current schema)


def _marker(video_id: str):
    return library.video_dir(video_id) / "prefetch.json"


def _attempts(video_id: str) -> dict[str, float]:
    try:
        data = json.loads(_marker(video_id).read_text("utf-8"))
        return {k: float(v) for k, v in data.items() if k in STEPS}
    except (OSError, ValueError, AttributeError, TypeError):
        return {}


def _remember(video_id: str, step: str) -> None:
    """Note on disk that this step was tried now and left nothing behind."""
    data = _attempts(video_id) | {step: time.time()}
    path = _marker(video_id)
    try:
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), "utf-8")
        tmp.replace(path)
    except OSError:
        log.info("could not record the prefetch attempt for %s", video_id)


def missing(video_id: str) -> list[str]:
    """Which of the steps have nothing cached for this song, or a result made by an older schema."""
    # A band download is a finished copy. Optional files may be absent by design.
    if (library.read_info(video_id) or {}).get("fromCloud"):
        return []
    out = []
    if analysis.read_structure(video_id) is None:
        out.append("chords")
    try:
        cached = json.loads((library.video_dir(video_id) / "lyrics.json").read_text("utf-8"))
        if cached.get("version") != lyrics.SCHEMA or lyrics.outdated(cached):
            raise ValueError
    except (OSError, ValueError):
        out.append("lyrics")
    if tabdata.read(video_id) is None or tabdata.outdated(video_id):
        out.append("tabs")
    if tabs.read(video_id) is None:  # the online chord sheet, matched to the detected chords
        out.append("sheet")
    level = enhance.level()
    if level != "off" and harmony.model_of(video_id) and not _split(video_id):
        verdict = harmony.read(video_id)
        if verdict is None or (level == "split" and verdict["harmony"]):
            out.append("harmony")  # checked for a second voice; split when it has one and the level says so
    if enhance.notation() and autotab.available() and analysis.read_structure(video_id) and _safe(autotab.missing, video_id):
        out.append("notation")
    return out


def _safe(fn, *args):
    try:
        return fn(*args)
    except (ValueError, OSError):
        return {}


def _split(video_id: str) -> bool:
    model = harmony.model_of(video_id)
    return bool(model and voices.status(video_id, model)["split"])


class Prefetcher:
    def __init__(self, jobs: JobManager) -> None:
        self._jobs = jobs
        self._wake = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._failed: dict[tuple[str, str], float] = {}  # in-memory copy of the markers, so a scan does not reread every file
        self._state: dict = {"active": False, "total": 0, "done": 0, "current": None}

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="prismix-prefetch")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()

    def kick(self) -> None:
        self._wake.set()

    def status(self) -> dict:
        return dict(self._state)

    def _todo(self) -> list[tuple[str, str, str]]:
        now = time.time()
        work = []
        for item in library.list_library():
            vid = item["id"]
            tried = _attempts(vid)
            for step in missing(vid):
                last = max(self._failed.get((vid, step), 0), tried.get(step, 0))
                if step == "sheet" and last < SHEET_SITES_SINCE:
                    last = 0
                if last + RETRY_AFTER > now:
                    continue
                work.append((vid, item["models"][0], step))
        return work

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            try:
                work = await loop.run_in_executor(None, self._todo)
            except Exception:
                log.exception("prefetch scan failed")
                work = []
            if not work:
                self._state = {"active": False, "total": 0, "done": 0, "current": None}
                self._wake.clear()
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), IDLE_SCAN)
                continue
            total = len(work)
            titles = {v: (await loop.run_in_executor(None, library.read_info, v) or {}).get("title") for v in {w[0] for w in work[:40]}}
            changed: set[str] = set()
            for n, (vid, model, step) in enumerate(work):
                info = await loop.run_in_executor(None, library.read_info, vid) or {}
                self._state = {
                    "active": True, "total": total, "done": n,
                    "current": {"id": vid, "title": info.get("title") or vid, "step": step, "model": model},
                    "next": [{"id": v, "title": titles.get(v) or v, "step": st, "model": m} for v, m, st in work[n + 1:n + 13]],
                }
                try:
                    await self._fetch(loop, vid, model, step)
                    if step in await loop.run_in_executor(None, missing, vid):
                        self._note(vid, step)  # nothing stored (offline, say): not again right away
                    else:
                        stage, schema = SCHEMAS[step]
                        await loop.run_in_executor(None, library.stamp, vid, stage, schema)
                        changed.add(vid)
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    log.info("prefetch %s for %s: %s", step, vid, e)
                    self._note(vid, step)
                if vid in changed and (n + 1 == total or work[n + 1][0] != vid):
                    changed.discard(vid)
                    await loop.run_in_executor(None, self._published, vid, model)

    def _published(self, vid: str, model: str) -> None:
        """Send a song that was upgraded to the cloud again, if it is already there. Unchanged files are not uploaded twice."""
        cl = cloud.current()
        if not cl:
            return
        try:
            manifest = cl.manifest(vid)
            if manifest:
                cloud.publish(cl, vid, manifest.get("model") if manifest.get("model") in library.MODELS else model)
        except (cloud.CloudError, httpx.HTTPError, export.ExportError, ValueError, OSError) as e:
            log.info("cloud refresh of %s skipped: %s", vid, e)
        finally:
            cl.close()

    def _note(self, vid: str, step: str) -> None:
        self._failed[(vid, step)] = time.time()
        _remember(vid, step)

    async def _job(self, vid: str, model: str, kind: str) -> None:
        """Run the step as a job of the processing queue, so it is listed there and waits its turn behind the songs asked for."""
        job = self._jobs.submit(vid, model, kind)
        while not job.finished:
            await asyncio.sleep(2)
        if job.error:
            raise RuntimeError(job.error)

    async def _fetch(self, loop: asyncio.AbstractEventLoop, vid: str, model: str, step: str) -> None:
        if step == "chords":
            job = self._jobs.submit(vid, model, "analyze")
            while not job.finished:
                await asyncio.sleep(1)
            if job.error:
                raise RuntimeError(job.error)
        elif step == "lyrics":
            await loop.run_in_executor(None, lyrics.lookup, vid)
        elif step == "tabs":
            if analysis.read_structure(vid) is None:
                raise RuntimeError("chords are not ready")  # retried after RETRY_AFTER, or on the next start
            await loop.run_in_executor(None, tabdata.lookup, vid)
        elif step == "harmony":
            model = harmony.model_of(vid)
            if model:
                await self._job(vid, model, "harmony" if enhance.level() == "split" else "detect")
        elif step == "notation":
            if not await loop.run_in_executor(None, hflogin.logged_in):
                raise RuntimeError("not signed in to Hugging Face")
            await self._job(vid, next(m for m in library.MODELS if library.read_meta(vid, m)), "notation")
        elif step == "sheet":
            if analysis.read_structure(vid) is None:
                raise RuntimeError("chords are not ready")
            await loop.run_in_executor(None, tabs.lookup, vid, None)
