import asyncio
import threading

from prismix import jobs


def test_urgent_job_pauses_running_one_and_resumes_it_after():
    async def run():
        order = []
        gate = threading.Event()

        def fake(job):
            order.append(("start", job.video_id))
            if job.video_id == "a" and not gate.is_set():
                gate.set()
                while True:  # a long separation: reports until paused
                    job.update("separate", 0.5, "x")
                    threading.Event().wait(0.01)
            job.update("separate", 0.9, "x")
            job.update("done", 1.0, "Ready")
            order.append(("end", job.video_id))

        m = jobs.JobManager()
        m._execute = fake
        m.start()
        a, b, c = (m.submit(v, "m") for v in "abc")
        while not gate.is_set():
            await asyncio.sleep(0.01)
        m.submit("c", "m", urgent=True)
        while not all(j.finished for j in (a, b, c)):
            await asyncio.sleep(0.01)
        await m.stop()
        return [o for o in order if o[0] == "end"], a.error

    ends, err = asyncio.run(run())
    assert err is None
    assert ends == [("end", "c"), ("end", "a"), ("end", "b")]



def test_cancel_stops_a_running_job_and_drops_a_waiting_one():
    async def run():
        started = threading.Event()

        def fake(job):
            started.set()
            while True:
                job.update("separate", 0.5, "x")
                threading.Event().wait(0.01)

        m = jobs.JobManager()
        m._execute = fake
        m.start()
        a, b = m.submit("a", "m"), m.submit("b", "m")
        while not started.is_set():
            await asyncio.sleep(0.01)
        assert m.cancel(b.id) and b.error == "Cancelled" and b not in m._pending
        assert m.cancel(a.id)
        while not a.finished:
            await asyncio.sleep(0.01)
        await m.stop()
        return a.error, m.cancel(a.id), m._running

    err, again, running = asyncio.run(run())
    assert err == "Cancelled" and again is False and running is None


def test_queue_names_a_level_that_is_not_default():
    fast = jobs.Job("a" * 11, "htdemucs_ft").snapshot()
    assert (fast["level"], fast["levelDefault"]) == ("Fast", False)
    default = jobs.Job("a" * 11, "bs_roformer_sw").snapshot()
    assert default["levelDefault"] is True
    assert jobs.Job("a" * 11, "htdemucs_ft", kind="analyze").snapshot()["level"] is None


def test_vocal_jobs_have_their_own_progress():
    from prismix.jobs import Job

    j = Job("abcdefghijk", "bs_roformer_sw", "voices")
    j.update("model", 1.0, "x")
    assert 0.04 < j.progress <= 0.05
    j.update("separate", 0.5, "x")
    assert 0.3 < j.progress < 0.4
    j.update("singers", 1.0, "x")
    assert abs(j.progress - 0.9) < 1e-6
    h = Job("abcdefghijk", "bs_roformer_sw", "harmony")
    h.update("harmony", 1.0, "x")
    assert abs(h.progress - 0.55) < 1e-6
    h.update("separate", 0.5, "x")
    assert 0.65 < h.progress < 0.75
