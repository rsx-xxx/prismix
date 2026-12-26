"""Desktop entry point: serve on a free local port and show the UI in a native window.

Falls back to the default browser when no native webview is available. Closing the window quits.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import socket
import sys
import threading
import time
import urllib.request

import uvicorn

from .config import DATA_DIR

TITLE = "Prismix"
SCHEME = "prismix://"
_window = None
_media = None  # the NowPlaying bridge of the open window
_pending: list[str] = []
_handler = None  # the Apple event handler must outlive main()
RUNNING = DATA_DIR / "running.json"  # where the open app can be reached: a second launch hands its link over instead of opening again


def ensure_streams() -> None:
    """A windowed Windows build has no console: sys.stdout, stderr and stdin are None, and the first library that prints
    (a progress bar, yt-dlp, a warning) dies with AttributeError. Give them somewhere to go; output lands in a log file."""
    if sys.stdout is None or sys.stderr is None:
        try:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            sink = open(DATA_DIR / "prismix-console.log", "a", encoding="utf-8", buffering=1)  # noqa: SIM115 - lives as long as the app
        except OSError:
            sink = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115
        sys.stdout = sys.stdout or sink
        sys.stderr = sys.stderr or sink
    if sys.stdin is None:
        sys.stdin = open(os.devnull, encoding="utf-8")  # noqa: SIM115


def quiet_children() -> None:
    """Windows only. A child process started without stdin from a windowed app fails with 'The handle is invalid', and every
    ffmpeg run would flash a console window. Make 'no stdin, no window' the default for everything this app starts."""
    if sys.platform != "win32":
        return
    import subprocess

    plain = subprocess.Popen.__init__

    def init(self, *args, **kwargs):
        if len(args) < 4 and kwargs.get("stdin") is None:
            kwargs["stdin"] = subprocess.DEVNULL
        kwargs["creationflags"] = kwargs.get("creationflags", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        plain(self, *args, **kwargs)

    subprocess.Popen.__init__ = init


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait(url: str, timeout: float = 60) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            urllib.request.urlopen(url, timeout=1).close()
            return
        except OSError:
            time.sleep(0.2)
    raise RuntimeError("The Prismix server did not start")


def selftest() -> None:
    """Import everything the pipeline needs, so a broken bundle fails the build instead of a user's first split."""
    import importlib

    for name in ("torch", "demucs.pretrained", "demucs.apply", "beat_this.inference", "librosa", "pylibrb",
                 "transformers", "huggingface_hub", "yt_dlp", "imageio_ffmpeg", "soundfile", "einops",
                 "rotary_embedding_torch", "prismix.pipeline", "prismix.transcribe", "prismix.analysis", "prismix.export",
                 "muscriptor", "guitarpro", "mido", "prismix.autotab", "prismix.tabfiles", "prismix.hflogin",
                 "huggingface_hub.utils._oauth_device", "huggingface_hub._login"):  # auto-transcription and tab files
        importlib.import_module(name)
    import librosa
    import numpy as np
    from transformers import WhisperForConditionalGeneration, WhisperProcessor  # noqa: F401  (lyrics recognition)
    librosa.cqt(np.random.randn(22050).astype("float32"), sr=22050, n_bins=24)  # the chord model's feature path
    from .config import WEB_DIR, ffmpeg_exe, js_runtime

    assert (WEB_DIR / "index.html").is_file(), "web assets missing"
    assert ffmpeg_exe(), "ffmpeg missing"
    print("selftest ok; js runtime:", list(js_runtime()))


def song_hash(link: str) -> str | None:
    """prismix://song/<id>?m=<model>&t=<sec> becomes the page's own route, or None for any other link."""
    from urllib.parse import parse_qs, urlsplit

    u = urlsplit(link)
    if u.scheme != "prismix" or u.netloc != "song":
        return None
    vid = u.path.strip("/")
    q = parse_qs(u.query)
    model = q.get("m", ["htdemucs_ft"])[0]
    if not re.fullmatch(r"[\w-]{11}", vid) or not re.fullmatch(r"\w+", model):
        return None
    at = q.get("t", [""])[0]
    return f"#/v/{vid}/{model}" + (f"?t={at}" if re.fullmatch(r"\d+(\.\d+)?", at) else "")


def forward_to_running(links: list[str]) -> bool:
    """Hands the clicked links to an app that is already open (Windows starts a new process for every link).
    True when it took them, so this process has nothing left to do."""
    import httpx

    try:
        port = int(json.loads(RUNNING.read_text("utf-8"))["port"])
    except (OSError, ValueError, KeyError, TypeError):
        return False
    try:
        for link in links:
            r = httpx.post(f"http://127.0.0.1:{port}/api/app-link", json={"link": link}, timeout=5)
            if r.status_code != 200 or r.json().get("app") != "prismix":
                return False
    except (httpx.HTTPError, ValueError):
        return False  # nobody answers there: a leftover file from an app that closed badly
    return True


def _remember_running(port: int) -> None:
    try:
        RUNNING.write_text(json.dumps({"port": port, "pid": os.getpid()}), "utf-8")
    except OSError:
        logging.getLogger(__name__).warning("could not write %s", RUNNING)


def _forget_running() -> None:
    try:
        if json.loads(RUNNING.read_text("utf-8")).get("pid") == os.getpid():
            RUNNING.unlink(missing_ok=True)
    except (OSError, ValueError, AttributeError):
        pass


def _front() -> None:
    """Brings the window up after a link was handled; best effort, not every platform lets an app raise itself."""
    try:
        _window.restore()
        _window.show()
    except Exception:  # noqa: BLE001 - a window that cannot be raised still opened the link
        pass


def open_link(link: str) -> None:
    """A clicked prismix://join link: sign in to the cloud, then reload the page. Held until the window exists."""
    if _window is None:
        _pending.append(link)
        return
    with contextlib.suppress(Exception):  # older pywebview has no such event: go on without waiting
        _window.events.loaded.wait(20)  # a link that arrives while the page is still loading would reload nothing
    from . import cloud

    song = song_hash(link)
    if song:
        _window.evaluate_js(f"location.hash = {json.dumps(song)}")
        _front()
        return
    try:
        cloud.accept_link(link)
        _window.evaluate_js("location.reload()")
    except cloud.CloudError as e:
        _window.evaluate_js(f"setTimeout(() => alert({json.dumps(str(e))}), 0)")  # alert() would hold this call until dismissed
    except Exception:
        logging.getLogger(__name__).exception("could not open the link")
    _front()


def _watch_links() -> None:
    """macOS delivers a clicked prismix:// link to the running app as an Apple event; Windows starts the app with it as an argument."""
    for arg in sys.argv[1:]:
        if arg.startswith(SCHEME):
            _pending.append(arg)
    if sys.platform != "darwin":
        return
    try:
        from Foundation import NSAppleEventManager, NSObject

        def code(c: bytes) -> int:
            return int.from_bytes(c, "big")

        class LinkHandler(NSObject):
            def handleURL_withReply_(self, event, reply):  # noqa: N802 - Objective-C selector
                link = event.paramDescriptorForKeyword_(code(b"----")).stringValue()
                if link and link.startswith(SCHEME):
                    # This runs on the Cocoa main thread. open_link makes network calls and evaluate_js waits for that same
                    # thread, so calling it here deadlocked the whole window: always hand it to a worker.
                    threading.Thread(target=open_link, args=(str(link),), daemon=True, name="open-link").start()

        global _handler
        _handler = LinkHandler.alloc().init()
        NSAppleEventManager.sharedAppleEventManager().setEventHandler_andSelector_forEventClass_andEventID_(
            _handler, b"handleURL:withReply:", code(b"GURL"), code(b"GURL"))
    except Exception:
        logging.getLogger(__name__).exception("link handler unavailable")


def _window_ready(url: str = "") -> None:
    try:
        import webview

        logging.getLogger(__name__).info("web view backend: %s", getattr(webview.guilib, "__name__", webview.guilib))  # MSHTML here means no WebView2 runtime
    except Exception:  # noqa: BLE001 - only a log line
        pass
    try:
        from .nowplaying import watch_fullscreen_key

        watch_fullscreen_key()
    except Exception:  # noqa: BLE001 - the View menu still has it
        logging.getLogger(__name__).exception("fn+F unavailable")
    if url:
        from . import menubar

        menubar.install(url)
    while _pending:
        open_link(_pending.pop(0))


def main() -> None:
    if "--selftest" in sys.argv:
        selftest()
        return
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ensure_streams()
    quiet_children()
    links = [a for a in sys.argv[1:] if a.startswith(SCHEME)]
    if links and forward_to_running(links):
        return
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        filename=DATA_DIR / "prismix.log")
    from .server import app

    port = _free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="info", log_config=None))
    threading.Thread(target=server.run, daemon=True).start()
    url = f"http://127.0.0.1:{port}"
    _wait(f"{url}/api/config")
    if getattr(sys, "prismix_version", None):
        import prismix_bootstrap

        prismix_bootstrap.ready()
    _remember_running(port)
    from . import lan

    lan_server = lan.start(app)
    _watch_links()
    try:
        import webview

        webview.settings["ALLOW_DOWNLOADS"] = True
        global _window, _media
        from .nowplaying import NowPlaying

        api = NowPlaying()
        _window = webview.create_window(TITLE, url, width=1280, height=840, min_size=(900, 600), js_api=api)
        api._window = _window
        _media = api
        webview.start(_window_ready, (url,))  # a bare string would be spread into one argument per character
    except Exception:
        logging.getLogger(__name__).exception("native window unavailable, opening the browser")
        from .browser import open_url

        open_url(url)
        try:
            while server.started and not server.should_exit:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
    _forget_running()
    server.should_exit = True
    if lan_server:
        lan_server.should_exit = True
    if sys.platform == "win32":
        logging.shutdown()
        os._exit(0)  # threads of the model runtime would otherwise keep an invisible Prismix.exe alive after the window closed


if __name__ == "__main__":
    main()
