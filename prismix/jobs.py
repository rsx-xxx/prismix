"""Single-worker job queue. Separation saturates the GPU, so jobs run one at a time."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field

from . import align, analysis, autotab, harmony, pipeline, quality, soundslice, transcribe, voices
from .quality import QUALITIES

log = logging.getLogger(__name__)

# Share of the overall progress bar each stage owns.
# the jobs that work on an existing song's vocals: their own stages, laid over one 0..1 bar (a harmony check, then the split it may lead to)
OWN = ("voices", "singers", "detect", "harmony", "notation")
OWN_STAGES = {
    "voices": {"model": (0.0, 0.05), "separate": (0.05, 0.7), "singers": (0.7, 0.9), "encode": (0.9, 0.99)},
    "singers": {"model": (0.0, 0.05), "separate": (0.05, 0.7), "singers": (0.7, 0.9), "encode": (0.9, 0.99)},
    "detect": {"harmony": (0.0, 0.98)},
    "harmony": {"harmony": (0.0, 0.55), "model": (0.55, 0.58), "separate": (0.58, 0.8), "singers": (0.8, 0.93), "encode": (0.93, 0.99)},
    "notation": {},
}
STAGES = {
    "queued": (0.0, 0.0),
    "download": (0.0, 0.15),
    "decode": (0.15, 0.18),
    "model": (0.18, 0.20),
    "separate": (0.20, 0.70),
    "encode": (0.70, 0.74),
    "analyze": (0.74, 1.0),
    "done": (1.0, 1.0),
}


# What a separation job is called in the queue (the model Default mode currently uses is called "Default").
LEVEL_LABEL = {"bs_roformer_sw": "Deep", "htdemucs_ft": "Fast", "htdemucs_6s": "Old 6-stem", "mix": "Chords only"}


class Preempted(BaseException):
    """Raised inside a running job to hand the worker to an urgent one; BaseException so no stage swallows it."""


class Cancelled(BaseException):
    """Raised inside a running job when the user aborts it; BaseException so no stage swallows it."""


@dataclass
class Job:
    video_id: str
    model: str
    kind: str = "split"  # "split" (separate + analyse), "stems" (separate only), "resplit" (separate an existing track again), "analyze" or "reanalyze" (existing track), "harmony" (look for a second voice and split the vocals if there is one), "detect" (only look), "voices" (split the vocals), "singers" (split the vocals of a duet by singer, again), "notation" (write parts from the stems)
    quality: str | None = None  # the quality a "resplit" runs at
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    stage: str = "queued"
    progress: float = 0.0
    message: str = "Waiting in queue"
    error: str | None = None
    created: float = field(default_factory=time.time)
    version: int = 0
    rush: bool = False
    preempt: bool = False
    cancelled: bool = False
    by: str = ""  # who asked for it from another device (a phone or a joined computer); empty for the host's own
    label: str = ""  # its title as the requester saw it, for the host's notification

    @property
    def finished(self) -> bool:
        return self.stage == "done" or self.error is not None

    def snapshot(self) -> dict:
        return {
            "id": self.id,
            "videoId": self.video_id,
            "model": self.model,
            "kind": self.kind,
            "level": ("Default" if self.model == quality.default_model() else LEVEL_LABEL.get(self.model, self.model))
            if self.kind in ("split", "stems", "resplit") else None,
            "levelDefault": self.model == quality.default_model(),
            "stage": "error" if self.error else self.stage,
            "progress": round(self.progress, 4),
            "message": self.error or self.message,
            "error": self.error,
            "by": self.by,
        }

    def update(self, stage: str, frac: float, message: str) -> None:
        if self.cancelled:
            raise Cancelled
        if self.preempt and stage != "analyze":  # analysis is short and a retry would skip it
            raise Preempted
        if self.kind in OWN:
            lo, hi = OWN_STAGES[self.kind].get(stage, (self.progress, self.progress))
        else:
            lo, hi = (0.0, 1.0) if stage == "analyze" and self.kind in ("analyze", "reanalyze") else STAGES.get(
                stage, (self.progress, self.progress))
        self.stage = stage
        self.progress = max(self.progress, lo + (hi - lo) * frac)
        self.message = message
        self.version += 1


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._pending: list[Job] = []
        self._wake = asyncio.Event()
        self._running: Job | None = None
        self._worker: asyncio.Task | None = None
        self.on_finish = None  # called (in the worker's thread of control, never raising) when a job ends, done or failed

    def start(self) -> None:
        self._worker = asyncio.create_task(self._run(), name="prismix-worker")

    async def stop(self) -> None:
        if self._worker:
            self._worker.cancel()

    def get(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def active(self, video_id: str) -> Job | None:
        return next((j for j in self._jobs.values() if j.video_id == video_id and not j.finished), None)

    def submit(self, video_id: str, model: str, kind: str = "split", urgent: bool = False, quality: str | None = None) -> Job:
        job = next((j for j in self._jobs.values()
                    if (j.video_id, j.model) == (video_id, model) and not j.finished), None)
        if not job:
            job = Job(video_id, model, kind, quality=quality)
            self._jobs[job.id] = job
            self._prune()
            self._pending.append(job)
            self._wake.set()
        if urgent:
            self._promote(job)
        return job

    def listing(self) -> list[Job]:
        """The running job, then the waiting ones in the order they will run, then the latest finished ones."""
        done = sorted((j for j in self._jobs.values() if j.finished), key=lambda j: j.created, reverse=True)[:5]
        return [*([self._running] if self._running else []), *self._pending, *done]

    def promote(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        if not job or job.finished:
            return False
        self._promote(job)
        return True

    def cancel(self, job_id: str) -> bool:
        """Abort a waiting job at once, or a running one at its next progress report."""
        job = self._jobs.get(job_id)
        if not job or job.finished:
            return False
        job.cancelled = True
        if job in self._pending:
            self._pending.remove(job)
            job.error = "Cancelled"
            job.version += 1
        return True

    def _rush_end(self) -> int:
        return next((i for i, j in enumerate(self._pending) if not j.rush), len(self._pending))

    def _promote(self, job: Job) -> None:
        """Run `job` next. A different running job is paused at its next progress report and requeued behind it."""
        if job is self._running:
            return
        if job in self._pending:
            self._pending.remove(job)
            job.rush = True
            self._pending.insert(self._rush_end(), job)
        if self._running and not self._running.preempt:
            self._running.preempt = True

    def _requeue(self, job: Job) -> None:
        job.preempt = False
        job.stage, job.progress, job.message = "queued", 0.0, "Paused, waiting for its turn"
        job.version += 1
        self._pending.insert(self._rush_end(), job)

    def _prune(self) -> None:
        done = sorted((j for j in self._jobs.values() if j.finished), key=lambda j: j.created)
        for job in done[:-30]:
            del self._jobs[job.id]

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            while not self._pending:
                self._wake.clear()
                await self._wake.wait()
            job = self._pending.pop(0)
            job.rush = False
            self._running = job
            job.update("analyze" if job.kind in ("analyze", "reanalyze") else "download", 0.0, "Starting")
            try:
                await loop.run_in_executor(None, self._execute, job)
            except Preempted:
                self._running = None
                self._requeue(job)
                continue
            except Cancelled:
                job.error = "Cancelled"
            except (pipeline.PipelineError, analysis.AnalysisError) as e:
                job.error = str(e)
            except Exception as e:
                log.exception("job %s failed", job.id)
                job.error = f"Unexpected error: {type(e).__name__}: {str(e).splitlines()[0][:200] if str(e) else 'no details'}"
            self._running = None
            job.version += 1
            if self.on_finish:
                try:
                    self.on_finish(job)
                except Exception:  # noqa: BLE001 - a notification must never stop the queue
                    log.exception("job finish hook failed")
            if not self._pending:
                await loop.run_in_executor(None, self._release)

    @staticmethod
    def _release() -> None:
        """Nothing left to do: give back the memory the models held."""
        pipeline.release_models()
        transcribe.unload()
        align.unload()
        autotab.unload()

    @staticmethod
    def _execute(job: Job) -> None:
        if job.kind in ("analyze", "reanalyze"):
            analysis.analyze(job.video_id, job.model, job.update, force=job.kind == "reanalyze")
        elif job.kind == "harmony":
            harmony.run(job.video_id, job.model, job.update, split=True)
        elif job.kind == "detect":
            harmony.detect(job.video_id, job.model, job.update)
        elif job.kind == "voices":
            voices.split(job.video_id, job.model, job.update)
        elif job.kind == "singers":
            voices.split(job.video_id, job.model, job.update, force=True)
        elif job.kind == "notation":
            job.update("notation", 0.0, "Writing notation from the recording")
            autotab.run(job.video_id)
        else:
            redo = QUALITIES[job.quality] if job.kind == "resplit" else None
            pipeline.process(job.video_id, job.model, job.update, analyse=job.kind == "split", redo=redo)
        if job.kind in ("split", "analyze", "reanalyze"):
            soundslice.attach_linked(job.video_id)  # a song that came from a Soundslice list gets its slice
        job.update("done", 1.0, "Ready")
