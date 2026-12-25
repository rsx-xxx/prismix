import socket
import threading
import time
import types
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient

from prismix import client, lan, library, server


def test_parse_address():
    assert client.parse_address("prismix.local") == ("prismix.local", [443, 8443])
    assert client.parse_address("192.168.1.5:8443") == ("192.168.1.5", [8443])
    assert client.parse_address("https://prismix.local/remote?ip=192.168.1.5") == ("prismix.local", [443, 8443])
    with pytest.raises(client.ConnectError):
        client.parse_address("  ")


def test_wants():
    assert client.wants("/ws") and client.wants("/api/library") and client.wants("/media/x/a.flac")
    assert client.wants("/remote/hello")
    assert not client.wants("/api/client") and not client.wants("/api/update") and not client.wants("/remote.js")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def host(tmp_path, monkeypatch):
    """A real TLS host on loopback, the way a second desktop serves the band."""
    monkeypatch.setattr(lan, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(library, "LIBRARY_DIR", tmp_path / "lib")
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path / "lib")
    (tmp_path / "lib" / "dQw4w9WgXcQ").mkdir(parents=True)
    (tmp_path / "lib" / "dQw4w9WgXcQ" / "thumb.jpg").write_bytes(b"jpeg")
    (tmp_path / "lib" / "dQw4w9WgXcQ" / "htdemucs_6s").mkdir()
    (tmp_path / "lib" / "dQw4w9WgXcQ" / "htdemucs_6s" / "meta.json").write_text('{"id": "dQw4w9WgXcQ", "stems": [{"file": "a.flac"}]}')
    (tmp_path / "lib" / "dQw4w9WgXcQ" / "htdemucs_6s" / "a.flac").write_bytes(b"x")
    (tmp_path / "lib" / "dQw4w9WgXcQ" / "info.json").write_text('{"id": "dQw4w9WgXcQ", "title": "T", "duration": 5, "added": 1}')
    crt, key = lan.ensure_cert("127.0.0.1", "")
    port = free_port()
    srv = uvicorn.Server(uvicorn.Config(server.create_app(), host="127.0.0.1", port=port, ssl_certfile=str(crt),
                                        ssl_keyfile=str(key), log_level="warning", log_config=None))
    threading.Thread(target=srv.run, daemon=True).start()
    for _ in range(100):
        if srv.started:
            break
        time.sleep(0.05)
    yield port
    srv.should_exit = True


def test_join_relays_a_host(host, monkeypatch, tmp_path):
    # the host runs in this process too, so give the client side its own identity
    monkeypatch.setattr(client, "lan", types.SimpleNamespace(host_id=lambda: "me", HTTPS_PORT=lan.HTTPS_PORT, SERVICE=lan.SERVICE))
    monkeypatch.setattr(server.band_mod, "is_loopback", lambda h: True)
    with TestClient(server.create_app()) as c:
        assert c.get("/api/client").json() == {"connected": False}
        assert c.post("/api/client/connect", json={"host": "127.0.0.1:1"}).status_code == 400
        st = c.post("/api/client/connect", json={"host": f"127.0.0.1:{host}"}).json()
        assert st["connected"] and st["host"] == f"127.0.0.1:{host}"
        assert c.get("/", follow_redirects=False).headers["location"] == "/remote"
        assert [i["id"] for i in c.get("/api/library").json()] == ["dQw4w9WgXcQ"]
        assert c.get("/media/dQw4w9WgXcQ/thumb.jpg").content == b"jpeg"
        assert c.post("/api/library", json={}).status_code == 405
        with c.websocket_connect("/ws") as ws:
            ws.send_json({"t": "hello", "name": "Desk", "role": "guitar"})
            assert ws.receive_json()["t"] == "welcome"
        assert c.post("/api/client/disconnect").json() == {"connected": False}
        assert c.get("/api/client").json() == {"connected": False}


def test_join_refuses_cross_site(monkeypatch):
    monkeypatch.setattr(server.band_mod, "is_loopback", lambda h: True)
    with TestClient(server.create_app()) as c:
        r = c.post("/api/client/connect", json={"host": "x"}, headers={"origin": "https://evil.example"})
        assert r.status_code == 403


def test_prefs_are_kept_for_the_window(tmp_path):
    c = TestClient(server.create_app())
    assert c.get("/api/client/prefs").json() == {}
    c.put("/api/client/prefs", json={"me": {"name": "Ann", "role": "guitar"}, "fingerings": {"a|7:maj": "3,2,0,0,0,3"}, "junk": 1})
    got = c.get("/api/client/prefs").json()
    assert got == {"me": {"name": "Ann", "role": "guitar"}, "fingerings": {"a|7:maj": "3,2,0,0,0,3"}}
    c.put("/api/client/prefs", json={"fingerings": None})  # a key set to null is forgotten
    assert "fingerings" not in c.get("/api/client/prefs").json()
    # a new start of the app still has them
    assert "me" in TestClient(server.create_app()).get("/api/client/prefs").json()


def test_the_last_band_is_remembered_until_you_leave_it(host, monkeypatch):
    monkeypatch.setattr(client, "lan", types.SimpleNamespace(host_id=lambda: "me", HTTPS_PORT=lan.HTTPS_PORT, SERVICE=lan.SERVICE))
    c = TestClient(server.create_app())
    c.post("/api/client/connect", json={"host": f"127.0.0.1:{host}"}).raise_for_status()
    fresh = TestClient(server.create_app())  # the app was restarted: nothing is joined, the window only knows where to look
    assert fresh.get("/api/client").json() == {"connected": False}
    assert fresh.get("/api/client/prefs").json()["resume"] == {"mode": "join", "host": f"127.0.0.1:{host}"}
    fresh.post("/api/client/disconnect")
    assert fresh.get("/api/client/prefs").json()["resume"] == {"mode": "local"}  # left on purpose: not looked for again


def test_startup_never_waits_for_a_host():
    js = (Path(server.__file__).parent / "web" / "app.js").read_text(encoding="utf-8")
    boot = js[js.index("(async function init()"):]
    boot = boot[: boot.index("})();")]
    assert boot.index("loadLibrary()") < boot.index("watchBand()")
    assert "await watchBand" not in js and "Could not reach ${" not in js


def test_probe_reports_host_availability(host, monkeypatch):
    monkeypatch.setattr(client, "lan", types.SimpleNamespace(host_id=lambda: "me", HTTPS_PORT=lan.HTTPS_PORT, SERVICE=lan.SERVICE))
    c = TestClient(server.create_app())
    assert c.get("/api/client/probe", params={"host": "127.0.0.1:1"}).json() == {"available": False}
    got = c.get("/api/client/probe", params={"host": f"127.0.0.1:{host}"}).json()
    assert got["available"] is True and got["address"] == f"127.0.0.1:{host}"


def test_hosts_are_found_without_mdns(host, monkeypatch):
    """A router or firewall that drops multicast: the host still answers on its port."""
    monkeypatch.setattr(client, "lan", types.SimpleNamespace(host_id=lambda: "me", HTTPS_PORT=host, SERVICE=lan.SERVICE))
    monkeypatch.setattr(client, "_announced", lambda timeout: set())
    monkeypatch.setattr(client, "_neighbours", lambda: ["127.0.0.1"])
    assert [h["address"] for h in client.discover()] == [f"127.0.0.1:{host}"]
    monkeypatch.setattr(client, "_announced", lambda timeout: {("127.0.0.1", host)})
    assert len(client.discover()) == 1  # found both ways: listed once
    monkeypatch.setattr(client, "lan", types.SimpleNamespace(host_id=lan.host_id, HTTPS_PORT=host, SERVICE=lan.SERVICE))
    assert client.discover() == []  # never this computer itself


def test_neighbours_are_the_private_networks_only(monkeypatch):
    import ifaddr

    def ip(addr, prefix):
        return types.SimpleNamespace(ip=addr, network_prefix=prefix, is_IPv4=True)

    ips = [ip("127.0.0.1", 8), ip("192.168.1.7", 24), ip("10.20.30.40", 16), ip("10.8.0.2", 32), ip("100.96.1.1", 32), ip("169.254.3.3", 16), ip("8.8.4.4", 24)]
    monkeypatch.setattr(ifaddr, "get_adapters", lambda: [types.SimpleNamespace(ips=ips)])
    near = client._neighbours()
    assert len(near) == 2 * 253 and "192.168.1.7" not in near
    assert {a.rsplit(".", 1)[0] for a in near} == {"192.168.1", "10.20.30"}


def test_a_joined_window_still_hears_about_updates():
    web = Path(server.__file__).parent / "web"
    assert "watchUpdates(" in (web / "remote.js").read_text(encoding="utf-8")
    assert "/api/update" in client.LOCAL_API and "/api/version" in client.LOCAL_API  # answered by this computer, not the host


def test_an_offline_update_check_does_not_claim_to_be_current(monkeypatch):
    from prismix import updates

    monkeypatch.setattr(updates, "_cache", {"at": 0.0, "ttl": 0, "data": None, "etag": None})
    down = httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(503)))
    assert updates.check(force=True, client=down)["failed"] is True
    up = httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=[])))
    assert "failed" not in updates.check(force=True, client=up)
