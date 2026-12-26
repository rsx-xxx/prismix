import threading

import pytest
from fastapi.testclient import TestClient

from prismix import desktop, library, server
from prismix.nowplaying import NowPlaying, is_fullscreen_key


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path)
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path)
    with TestClient(server.create_app()) as c:
        yield c


class Window:
    def __init__(self):
        self.calls, self.done = [], threading.Event()

    def evaluate_js(self, script):
        self.calls.append((script, threading.current_thread()))
        self.done.set()


def test_a_media_key_never_runs_the_page_on_the_calling_thread():
    np = NowPlaying()
    np._window = Window()
    assert np._call("toggle") == 0
    assert np._window.done.wait(2)
    script, thread = np._window.calls[0]
    assert "__media('toggle', 0.0)" in script
    assert thread is not threading.current_thread()  # the Cocoa main thread would wait for itself


def test_play_key_tools_can_ask_and_toggle(client, monkeypatch):
    np = NowPlaying()
    np._window = Window()
    monkeypatch.setattr(desktop, "_media", np)
    assert client.get("/api/media").json()["loaded"] is False
    assert client.post("/api/media/toggle").status_code == 409
    np._state = {"title": "Song", "playing": True}
    assert client.get("/api/media").json() == {"loaded": True, "playing": True, "title": "Song"}
    assert client.post("/api/media/toggle").json() == {"ok": True}
    assert np._window.done.wait(2)
    assert client.post("/api/media/eject").status_code == 422
    assert client.post("/api/media/toggle", headers={"origin": "https://evil.example"}).status_code == 403


def test_phones_cannot_use_the_media_endpoint(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path)
    with TestClient(server.create_app(), client=("192.168.1.20", 5000)) as c:
        assert c.get("/api/media").status_code == 403


def test_only_fn_f_is_the_full_screen_key():
    fn, cmd = 1 << 23, 1 << 20
    assert is_fullscreen_key(3, fn)
    assert not is_fullscreen_key(3, 0)
    assert not is_fullscreen_key(3, fn | cmd)
    assert not is_fullscreen_key(123, fn)  # arrow keys carry the fn flag too


def test_window_ready_gets_the_address_whole():
    """pywebview spreads any iterable: a bare string arrived as one argument per character and the start-up step crashed."""
    import inspect

    from prismix import desktop

    assert "webview.start(_window_ready, (url,))" in inspect.getsource(desktop.main)
