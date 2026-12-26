"""Join another desktop's band as a client.

The window keeps loading the phone page (`/remote`) from this computer, so it is a secure context and the
audio engine works, while the data calls (`/api`, `/media`, `/ws`) are relayed to the host over HTTPS. The host's
self-signed certificate is fetched once on connect and is the only one trusted for that session.
"""
from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import logging
import socket
import ssl
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from urllib.parse import quote, urlparse

import httpx
from fastapi import Request, WebSocket
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask

from . import lan

log = logging.getLogger(__name__)
PORTS = (443, lan.HTTPS_PORT)  # the clean name-only link, then the classic one
# Answered here even while connected: they describe this computer, not the host.
LOCAL_API = ("/api/client", "/api/cloud", "/api/media", "/api/update", "/api/version")
RELAYED = ("/api/", "/media/", "/remote/hello")
KEEP_REQUEST = ("range", "if-none-match", "if-modified-since", "x-band-token", "if-range", "accept", "accept-encoding")
KEEP_RESPONSE = ("content-type", "content-length", "content-range", "accept-ranges", "content-encoding",
                 "cache-control", "etag", "last-modified")


class ConnectError(Exception):
    """A message fit to show in the Connect dialog."""


@dataclass
class Upstream:
    host: str
    port: int
    ctx: ssl.SSLContext
    hello: dict
    http: httpx.AsyncClient

    @property
    def base(self) -> str:
        return f"https://{self.host}:{self.port}"

    def status(self) -> dict:
        return {"connected": True, "name": self.hello.get("name"), "host": f"{self.host}:{self.port}",
                "version": self.hello.get("version")}


def parse_address(text: str) -> tuple[str, list[int]]:
    """`prismix.local`, `192.168.1.5:8443` or a whole phone link -> (host, ports to try)."""
    raw = text.strip()
    if not raw:
        raise ConnectError("Type the host's name or address")
    u = urlparse(raw if "://" in raw else f"https://{raw}")
    try:
        host, port = u.hostname, u.port
    except ValueError:
        raise ConnectError("That address does not look right") from None
    if not host:
        raise ConnectError("That address does not look right")
    return host, [port] if port else list(PORTS)


def _pinned(pem: str) -> ssl.SSLContext:
    # a plain context on purpose: create_default_context() is X509_STRICT on new Pythons and rejects a self-signed leaf
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.load_verify_locations(cadata=pem)
    ctx.check_hostname = False  # the certificate itself is the pin
    return ctx


def _handshake(host: str, ports: list[int]) -> tuple[int, ssl.SSLContext, dict]:
    last: Exception | None = None
    for port in ports:
        try:
            pem = ssl.get_server_certificate((host, port), timeout=4)
            ctx = _pinned(pem)
            with httpx.Client(verify=ctx, timeout=5, trust_env=False) as c:
                r = c.get(f"https://{host}:{port}/remote/hello")
                r.raise_for_status()
                hello = r.json()
        except (OSError, ValueError, httpx.HTTPError) as e:
            last = e
            continue
        if hello.get("app") != "prismix":
            raise ConnectError("That is not a Prismix host")
        return port, ctx, hello
    if isinstance(last, httpx.TimeoutException | TimeoutError):
        raise ConnectError(f"{host} did not answer. Same Wi-Fi? Is Prismix open there?")
    if isinstance(last, socket.gaierror):
        raise ConnectError(f"Could not find {host}. Try its address instead, e.g. 192.168.1.20")
    raise ConnectError(f"Could not reach {host}" + (f" ({last})" if last else ""))


async def connect(text: str) -> Upstream:
    host, ports = parse_address(text)
    port, ctx, hello = await asyncio.to_thread(_handshake, host, ports)
    if hello.get("id") == lan.host_id():
        raise ConnectError("That is this computer")
    http = httpx.AsyncClient(verify=ctx, timeout=httpx.Timeout(30, connect=8), trust_env=False)
    return Upstream(host, port, ctx, hello, http)


def _announced(timeout: float) -> set[tuple[str, int]]:
    """Addresses of the hosts announcing themselves over mDNS."""
    try:
        from zeroconf import ServiceBrowser, Zeroconf
    except ImportError:
        return set()
    found: set[tuple[str, int]] = set()

    class Listener:
        def add_service(self, zc, type_, name):
            info = zc.get_service_info(type_, name, 1500)
            if info and info.port:
                found.update((addr, info.port) for addr in info.parsed_addresses() if ":" not in addr)

        update_service = remove_service = lambda self, *a: None  # noqa: E731

    try:
        zc = Zeroconf()
    except OSError:  # an adapter (VPN, virtual switch) that refuses multicast: the sweep still finds hosts
        log.info("mDNS search is not available", exc_info=True)
        return set()
    try:
        ServiceBrowser(zc, lan.SERVICE, Listener())
        time.sleep(timeout)
    finally:
        zc.close()
    return set(found)


def _neighbours() -> list[str]:
    """Every address beside this computer on its private networks: the /24 around each adapter's own address."""
    try:
        import ifaddr

        own = [(str(i.ip), i.network_prefix) for a in ifaddr.get_adapters() for i in a.ips if i.is_IPv4]
    except (ImportError, OSError):
        own = [(ip, 24)] if (ip := lan.lan_ip()) else []
    nets = []
    for ip, prefix in own:
        addr = ipaddress.ip_address(ip)
        if prefix > 30 or not addr.is_private or addr.is_loopback or addr.is_link_local:
            continue  # a point-to-point tunnel has no neighbours
        net = ipaddress.ip_network(f"{ip}/{max(prefix, 24)}", strict=False)
        if net not in nets:
            nets.append(net)
    mine = {ip for ip, _ in own}
    return [str(h) for net in nets[:6] for h in net.hosts() if str(h) not in mine]


def _listening(ip: str) -> bool:
    try:
        with socket.create_connection((ip, lan.HTTPS_PORT), timeout=0.8):
            return True
    except OSError:
        return False


def _hello(at: tuple[str, int]) -> dict | None:
    ip, port = at
    try:  # public metadata only, so the unknown certificate is not an issue here
        with httpx.Client(verify=False, timeout=3, trust_env=False) as c:  # noqa: S501
            hello = c.get(f"https://{ip}:{port}/remote/hello").json()
    except (httpx.HTTPError, ValueError):
        return None
    if not isinstance(hello, dict) or hello.get("app") != "prismix":
        return None
    return {"id": hello.get("id"), "name": hello.get("name") or ip, "version": hello.get("version"),
            "pin": bool(hello.get("pin")), "address": f"{ip}:{port}"}


def probe(text: str) -> dict | None:
    """Check whether one specific host address is answering right now, without connecting."""
    try:
        host, ports = parse_address(text)
    except ConnectError:
        return None
    me = lan.host_id()
    for port in ports:
        h = _hello((host, port))
        if h and h.get("id") != me:
            return h
    return None


def discover(timeout: float = 2.0) -> list[dict]:
    """Prismix hosts on this network, this computer left out. Asked over mDNS and, because routers and firewalls often drop
    multicast, by knocking on the port of every neighbour too, like the phone app does."""
    with ThreadPoolExecutor(128, thread_name_prefix="find-hosts") as pool:
        announced = pool.submit(_announced, timeout)
        near = _neighbours()
        at = {(ip, lan.HTTPS_PORT) for ip, up in zip(near, pool.map(_listening, near), strict=True) if up}
        at |= announced.result()
        answers = [h for h in pool.map(_hello, sorted(at)) if h]
    me = lan.host_id()
    hosts = {h["id"]: h for h in answers if h["id"] != me}  # one computer on two networks is one host
    return sorted(hosts.values(), key=lambda h: h["name"].lower())


def wants(path: str) -> bool:
    return path == "/ws" or (path.startswith(RELAYED) and not path.startswith(LOCAL_API))


async def forward(request: Request, up: Upstream) -> Response:
    """Relay a read-only request to the host and stream its answer back."""
    ask = request.method == "POST" and request.url.path == "/api/request"  # the one thing a joined computer may do: ask the host for a song
    if request.method not in ("GET", "HEAD") and not ask:
        return Response("Read-only while joined to a host", status_code=405)
    url = up.base + quote(request.url.path, safe="/:@!$&'()*+,;=-._~")
    if request.url.query:
        url += "?" + request.url.query
    headers = {k: v for k, v in request.headers.items() if k in KEEP_REQUEST}
    body = None
    if ask:
        body = await request.body()
        headers["content-type"] = "application/json"
    try:
        r = await up.http.send(up.http.build_request(request.method, url, headers=headers, content=body), stream=True)
    except httpx.HTTPError:
        return Response("The host did not answer", status_code=502)
    out = {k: v for k, v in r.headers.items() if k in KEEP_RESPONSE}
    return StreamingResponse(r.aiter_raw(), status_code=r.status_code, headers=out,
                             background=BackgroundTask(r.aclose))


async def relay_ws(ws: WebSocket, up: Upstream) -> None:
    """Pipe the band socket to the host, close codes included (4001 wrong PIN, 4003 removed)."""
    from websockets.asyncio.client import connect as ws_connect

    await ws.accept()
    try:
        remote = await ws_connect(f"wss://{up.host}:{up.port}/ws", ssl=up.ctx, open_timeout=8, max_size=2**20, proxy=None)
    except Exception:  # noqa: BLE001 - the page retries on its own
        await ws.close(code=1013)
        return

    async def down() -> None:
        async for msg in remote:
            await ws.send_text(msg if isinstance(msg, str) else msg.decode())

    async def up_() -> None:
        while True:
            await remote.send(await ws.receive_text())

    tasks = [asyncio.ensure_future(down()), asyncio.ensure_future(up_())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()
            t.add_done_callback(lambda f: f.cancelled() or f.exception())  # a dropped peer must not log "never retrieved"
        code = remote.close_code or 1011
        with contextlib.suppress(Exception):
            await remote.close()
        with contextlib.suppress(Exception):
            await ws.close(code=code if 3000 <= code < 5000 else 1000)
