"""macOS Now Playing in the desktop shell: the page reports what plays, the media keys and the Control Center widget drive it back."""
from __future__ import annotations

import logging
import sys
import threading

log = logging.getLogger(__name__)
_keep: list = []
_art: dict = {}  # url -> MPMediaItemArtwork (or None while loading / unavailable)


class NowPlaying:
    """Exposed to the page as window.pywebview.api (js_api); `window` is the pywebview window used to call the page back."""

    def __init__(self) -> None:
        self._state: dict = {}  # what the page last reported, for /api/media
        self._window = None  # underscore: pywebview walks a js_api object's public attributes, and a window in there sends it round in circles

    def pick_folder(self) -> str:
        """The desktop folder chooser; '' when cancelled."""
        import webview

        got = self._window.create_file_dialog(webview.FOLDER_DIALOG) if self._window else None
        return str(got[0]) if got else ""

    def now_playing(self, title: str, artist: str, playing: bool, pos: float, dur: float, rate: float, art: str = "") -> bool:
        self._state = {"title": title, "artist": artist, "playing": bool(playing)}
        if sys.platform != "darwin":
            return False
        try:
            from MediaPlayer import (
                MPMediaItemPropertyArtist,
                MPMediaItemPropertyPlaybackDuration,
                MPMediaItemPropertyTitle,
                MPNowPlayingInfoCenter,
                MPNowPlayingInfoPropertyElapsedPlaybackTime,
                MPNowPlayingInfoPropertyPlaybackRate,
            )

            self._remote()
            center = MPNowPlayingInfoCenter.defaultCenter()
            info = {
                MPMediaItemPropertyTitle: title, MPMediaItemPropertyArtist: artist,
                MPMediaItemPropertyPlaybackDuration: float(dur), MPNowPlayingInfoPropertyElapsedPlaybackTime: float(pos),
                MPNowPlayingInfoPropertyPlaybackRate: float(rate if playing else 0.0),
            }
            cover = self._cover(art)
            if cover is not None:
                from MediaPlayer import MPMediaItemPropertyArtwork

                info[MPMediaItemPropertyArtwork] = cover
            center.setNowPlayingInfo_(info)
            center.setPlaybackState_(1 if playing else 2)  # MPNowPlayingPlaybackStatePlaying / Paused
            return True
        except Exception:  # noqa: BLE001 - the page keeps working without the system widget
            log.exception("Now Playing unavailable")
            return False

    def _cover(self, url: str):
        """The song's cover as Now Playing artwork. Fetched off-thread from the local server; shown from the next update on."""
        if not url:
            return None
        if url not in _art:
            _art[url] = None
            threading.Thread(target=self._fetch_cover, args=(url,), daemon=True).start()
        return _art[url]

    def _fetch_cover(self, url: str) -> None:
        try:
            import urllib.request

            from AppKit import NSImage
            from Foundation import NSData
            from MediaPlayer import MPMediaItemArtwork

            with urllib.request.urlopen(url, timeout=5) as r:  # noqa: S310 - the page's own origin
                data = r.read()
            image = NSImage.alloc().initWithData_(NSData.dataWithBytes_length_(data, len(data)))
            if image is None:
                return
            _art[url] = MPMediaItemArtwork.alloc().initWithBoundsSize_requestHandler_(image.size(), lambda size: image)
        except Exception:  # noqa: BLE001 - no cover is fine
            log.debug("cover for Now Playing failed", exc_info=True)

    def now_playing_stop(self) -> None:
        self._state = {}
        if sys.platform != "darwin":
            return
        try:
            from MediaPlayer import MPNowPlayingInfoCenter

            MPNowPlayingInfoCenter.defaultCenter().setNowPlayingInfo_(None)
            MPNowPlayingInfoCenter.defaultCenter().setPlaybackState_(0)
        except Exception:  # noqa: BLE001
            pass

    def _call(self, op: str, arg: float = 0) -> int:
        """Media key -> page. The system calls this on the Cocoa main thread, and evaluate_js waits for that same thread: calling it
        here froze the whole window on the first press of F8, so a worker does it."""
        if self._window:
            script = f"window.__media && window.__media({op!r}, {float(arg)})"
            threading.Thread(target=self._window.evaluate_js, args=(script,), daemon=True, name="media-key").start()
        return 0  # MPRemoteCommandHandlerStatusSuccess

    def _remote(self) -> None:
        if _keep:
            return
        from MediaPlayer import MPRemoteCommandCenter

        c = MPRemoteCommandCenter.sharedCommandCenter()
        wiring = [
            (c.playCommand(), lambda e: self._call("play")),
            (c.pauseCommand(), lambda e: self._call("pause")),
            (c.togglePlayPauseCommand(), lambda e: self._call("toggle")),
            (c.skipForwardCommand(), lambda e: self._call("step", 10)),
            (c.skipBackwardCommand(), lambda e: self._call("step", -10)),
            (c.changePlaybackPositionCommand(), lambda e: self._call("seek", e.positionTime())),
        ]
        for command, fn in wiring:
            command.setEnabled_(True)
            _keep.append((command, command.addTargetWithHandler_(fn)))


def watch_fullscreen_key() -> None:
    """fn+F (Globe+F), the Mac's own full-screen shortcut: the web view would otherwise take it for a plain F. The monitor sees keys first."""
    if sys.platform != "darwin":
        return
    from AppKit import NSEvent
    from PyObjCTools import AppHelper

    def on_key(event):
        window = event.window()
        if window is None or not is_fullscreen_key(event.keyCode(), event.modifierFlags()):
            return event
        if not event.isARepeat():
            window.setCollectionBehavior_(window.collectionBehavior() | 1 << 7)  # NSWindowCollectionBehaviorFullScreenPrimary
            window.toggleFullScreen_(None)
        return None  # handled: the page must not also follow the playback

    def install() -> None:
        _monitors.append(NSEvent.addLocalMonitorForEventsMatchingMask_handler_(1 << 10, on_key))  # NSEventMaskKeyDown

    AppHelper.callAfter(install)


_monitors: list = []


def is_fullscreen_key(code: int, flags: int) -> bool:
    """The F key (by position, so any keyboard layout) with fn alone."""
    fn, others = 1 << 23, 1 << 17 | 1 << 18 | 1 << 19 | 1 << 20  # shift, control, option, command
    return code == 3 and bool(flags & fn) and not flags & others
