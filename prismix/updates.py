"""Check GitHub for a newer release than the running build."""
from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import httpx

from . import REPO, __version__, notify

if getattr(sys, "frozen", False):
    import prismix_bootstrap as launcher
else:
    launcher = None

log = logging.getLogger(__name__)

API = "https://api.github.com/repos/" + REPO.removeprefix("https://github.com/") + "/releases?per_page=30"
TTL = 120  # re-asked with If-None-Match: an unchanged answer is a 304, which GitHub does not count against the 60 calls an hour
RETRY = 5 * 60  # back off when offline or rate limited

# The release asset that installs on this OS; the phone app is not offered here.
CASK = "prismix"
_ASSET = {"win32": "Prismix-Setup.exe", "darwin": "Prismix.dmg"}

_cache: dict = {"at": 0.0, "ttl": TTL, "data": None, "etag": None}


def parse(v: str) -> tuple[int, ...] | None:
    m = re.fullmatch(r"v?(\d+(?:\.\d+)*)", v.strip())
    return tuple(int(p) for p in m.group(1).split(".")) if m else None


def newer(latest: str, current: str) -> bool:
    a, b = parse(latest), parse(current)
    return bool(a and b and a > b)


def _pick(releases: list) -> dict:
    """Highest versioned release. GitHub's "latest" flag is unusable: each master build moves it to the rolling 'latest' tag."""
    versioned = [r for r in releases if not r.get("draft") and not r.get("prerelease") and parse(r.get("tag_name", ""))]
    return max(versioned, key=lambda r: parse(r["tag_name"]), default={})


def _summarize(release: dict) -> dict:
    tag = release.get("tag_name", "")
    want = _ASSET.get(sys.platform)
    asset = next((a.get("browser_download_url") for a in release.get("assets", []) if a.get("name") == want), None)
    return {
        "available": newer(tag, __version__),
        "latest": tag.lstrip("v"),
        "url": release.get("html_url") or f"{REPO}/releases",
        "download": asset,
    }


def _choose(releases):
    full = _summarize(_pick(releases))
    if not launcher or not launcher.RUNTIME.get("key"):
        return full
    failed = launcher.directory() / "failed"
    rejected = failed.read_text() if failed.is_file() else None
    best = full
    for release in releases:
        tag = release.get("tag_name", "")
        if release.get("draft") or not tag.startswith("desktop-v"):
            continue
        version = tag.removeprefix("desktop-v")
        if not launcher.valid(version) or version == rejected or not newer(version, __version__):
            continue
        if newer(best["latest"], version):
            continue
        name = f"Prismix-{launcher.RUNTIME['id']}-{version}.patch"
        url = f"{_ALLOWED[0]}{tag}/{name}"
        if any(a.get("name") == name and a.get("browser_download_url") == url for a in release.get("assets", [])):
            best = dict(full) if version == full["latest"] else dict(
                latest=version, available=True, url=f"{REPO}/releases", download=None)
            best["patch"] = url
    return best


def check(*, force: bool = False, client: httpx.Client | None = None) -> dict:
    """The latest published release and whether it is newer than this build. Cached; never raises."""
    now = time.monotonic()
    if not force and _cache["data"] is not None and now - _cache["at"] < _cache["ttl"]:
        return _cache["data"]
    try:
        with client or httpx.Client(timeout=8, headers={"Accept": "application/vnd.github+json", "User-Agent": "prismix"}) as c:
            held = _cache["etag"] if _cache["data"] is not None else None
            r = c.get(API, headers={"If-None-Match": held} if held else {})
            if r.status_code == 304 and _cache["data"] is not None:
                data = {k: v for k, v in _cache["data"].items() if k != "failed"}
            else:
                r.raise_for_status()
                data = _choose(r.json())
                _cache["etag"] = r.headers.get("etag")
        ttl = TTL
    except (httpx.HTTPError, ValueError) as e:
        log.info("update check failed: %s", e)
        known = _cache["data"] or {"available": False, "latest": None, "url": f"{REPO}/releases", "download": None}
        data = {**known, "failed": True}  # so a check asked for by hand does not claim "up to date" while offline
        ttl = RETRY
    _cache.update(at=now, ttl=ttl, data=data)
    return data


# ── installing ──
_ALLOWED = ("https://github.com/" + REPO.removeprefix("https://github.com/") + "/releases/download/",)
_job: dict = {"state": "idle", "progress": 0.0, "percent": 0.0, "message": "", "error": None, "ready": None, "offered": None}
_staged: dict = {"path": None, "version": None}
_lock = threading.Lock()
BUSY_POLL = 30  # while work is running, look again this often before offering the restart


def installable() -> bool:
    """Only a packaged desktop build can replace itself; a source checkout is updated with git."""
    return bool(getattr(sys, "frozen", False)) and sys.platform in _ASSET


def status() -> dict:
    return {**_job, "installable": installable()}


def _step(percent: float, message: str, **state) -> None:
    """Overall progress (0-1) and a short note on what is happening, for the settings panel."""
    _job.update(percent=round(percent, 3), message=message, **state)


def _download(url: str, dest: Path) -> None:
    """Fetch the installer; counts for the first 80% of the whole update."""
    with httpx.stream("GET", url, follow_redirects=True, timeout=30, headers={"User-Agent": "prismix"}) as r:
        r.raise_for_status()
        total = int(r.headers.get("content-length") or 0)
        done = 0
        began = last = time.monotonic()
        with dest.open("wb") as f:
            for chunk in r.iter_bytes(1 << 16):
                if dest.suffix == ".patch" and done + len(chunk) > launcher.LIMIT:
                    raise ValueError("Oversized desktop patch")
                f.write(chunk)
                done += len(chunk)
                _job["progress"] = done / total if total else 0.0
                now = time.monotonic()
                if now - last >= 0.25:
                    last = now
                    rate = done / max(now - began, 0.001) / 1e6
                    size = f"{done / 1e6:.0f} of {total / 1e6:.0f} MB" if total else f"{done / 1e6:.0f} MB"
                    _step(0.8 * _job["progress"], f"Downloading {size} · {rate:.1f} MB/s")


def _bundle() -> Path:
    """Prismix.app that is running (…/Prismix.app/Contents/MacOS/Prismix)."""
    return Path(sys.executable).resolve().parents[2]


# Right after the old process dies LaunchServices may still list it as running, so a plain `open` only "activates" the
# dead app and nothing starts. Open a new instance and look for the process, retrying until it is really up.
_RELAUNCH = """for i in 1 2 3 4 5 6 7 8; do
  sleep 1
  open -n "$2" 2>/dev/null
  sleep 2
  pgrep -f "$2/Contents/MacOS/" >/dev/null && break
done"""


def _hand_over(path: Path) -> None:
    """Start the platform installer detached; it waits for this process to exit, then swaps the app and reopens it."""
    if sys.platform == "win32":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        subprocess.Popen([str(path), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS"],
                         creationflags=flags, close_fds=True)
        return
    app = _bundle()
    if not os.access(app.parent, os.W_OK):
        raise OSError(f"No permission to replace {app}. Open the download and drag it to Applications.")
    script = path.with_name("update.sh")
    script.write_text(f"""#!/bin/bash
while kill -0 {os.getpid()} 2>/dev/null; do sleep 0.3; done
MNT=$(mktemp -d)
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$1" >/dev/null || exit 1
if [ -d "$MNT/Prismix.app" ]; then
  rm -rf "$2.new" && ditto "$MNT/Prismix.app" "$2.new" && xattr -dr com.apple.quarantine "$2.new" 2>/dev/null
  rm -rf "$2" && mv "$2.new" "$2"
fi
hdiutil detach "$MNT" >/dev/null 2>&1
{_RELAUNCH}
""", "utf-8")
    subprocess.Popen(["/bin/bash", str(script), str(path), str(app)], start_new_session=True, close_fds=True,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


_BREW = ("/opt/homebrew/bin/brew", "/usr/local/bin/brew")


def _brew() -> str | None:
    return next((b for b in _BREW if os.access(b, os.X_OK)), None)


def brew_managed() -> bool:
    """True when Homebrew installed this copy: its cask record exists, so brew's bookkeeping must be what updates it."""
    brew = _brew()
    return bool(brew and sys.platform == "darwin" and any((Path(brew).parents[1] / "Caskroom" / CASK).glob("*")))


def _tap_version(env: dict) -> str | None:
    """The cask version the tap offers right now (after `brew update`), None when brew cannot say."""
    r = subprocess.run([_brew(), "info", "--cask", "--json=v2", CASK], env=env, capture_output=True, text=True, timeout=120)
    try:
        return json.loads(r.stdout)["casks"][0]["version"]
    except (ValueError, KeyError, IndexError, TypeError):
        return None


def _brew_upgrade(want: str | None = None) -> bool:
    """`brew update` then upgrade this one cask (never other packages). One retry when another brew holds the lock.

    False when the tap is behind `want` (the newest release): brew would stop at an older version, so the caller installs the release itself.
    """
    env = {**os.environ, "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", "HOMEBREW_NO_ENV_HINTS": "1", "HOMEBREW_NO_INSTALL_CLEANUP": "1"}
    for attempt in (1, 2):
        out = ""
        for cmd in (["update"], ["upgrade", "--cask", CASK, "--greedy"]):
            _step(0.3 if cmd[0] == "update" else 0.65, "Refreshing Homebrew" if cmd[0] == "update" else "Upgrading Prismix with Homebrew")
            r = subprocess.run([_brew(), *cmd], env=env, capture_output=True, text=True, timeout=900)
            out = r.stdout + r.stderr
            if r.returncode != 0:
                break
            if cmd[0] == "update" and want and (tap := _tap_version(env)) and parse(tap) != parse(want):
                log.warning("tap offers %s but %s is released", tap, want)
                return False
        else:
            return True
        log.warning("brew attempt %d failed: %s", attempt, out[-400:])
        if attempt == 1 and "lock" in out.lower():
            time.sleep(8)
            continue
        return False
    return False


def _reopen_after_exit() -> None:
    subprocess.Popen(["/bin/bash", "-c", f'while kill -0 {os.getpid()} 2>/dev/null; do sleep 0.3; done; set -- _ "$0"; {_RELAUNCH}', str(_bundle())],
                     start_new_session=True, close_fds=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _fetch_patch(info):
    url = info.get("patch")
    if not launcher or not url or not url.startswith(_ALLOWED):
        return None
    try:
        # A normal quit before accepting the restart should not cost another download.
        cached = launcher.directory() / (info["latest"] + ".patch")
        if cached.is_file():
            try:
                with launcher.verify(cached.read_bytes(), info["latest"]):
                    return cached
            except Exception:
                log.warning("Invalid cached patch, downloading a fresh copy", exc_info=True)
        _step(0.02, "Downloading application patch", state="downloading", progress=0.0, error=None)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "app.patch"
            _download(url, path)
            return launcher.stage(path, info["latest"])
    except Exception:
        log.exception("Cannot stage desktop patch")
        if not info.get("download"):
            raise
        return None


def _run(info, quit_app):
    if stage(info, manual=True):
        _apply(quit_app)


def _guard(busy) -> None:
    why = busy()
    if why:
        raise RuntimeError(f"Prismix is busy ({why}). Restart to update when it finishes.")


def install(quit_app, busy=lambda: None) -> dict:
    """Prefer a compatible patch, then Homebrew or the platform installer."""
    if not installable():
        raise RuntimeError("Updating in place works in the installed app only")
    _guard(busy)
    if _job["state"] in ("downloading", "installing", "restarting"):
        return status()
    if _staged["path"]:
        return restart(quit_app, busy)
    info = check(force=True)
    url = info.get("patch") or info.get("download")
    if not info.get("available") or not url or not url.startswith(_ALLOWED):
        raise RuntimeError("No newer release to install")
    _step(0.0, "Starting", state="downloading", progress=0.0, error=None)
    threading.Thread(target=_run, args=(info, quit_app), daemon=True).start()
    return status()


def stage(info: dict, *, manual=False) -> bool:
    """Download the newer release in the background so installing it later is instant. True when it is ready."""
    url = info.get("patch") or info.get("download")
    if not info.get("available") or not url or not url.startswith(_ALLOWED) or not installable():
        return False
    with _lock:
        if _staged["version"] == info["latest"] and _staged["path"] and Path(_staged["path"]).is_file():
            return True
        if not manual and _job["state"] in ("downloading", "installing", "restarting"):
            return False
        try:
            patch = _fetch_patch(info)
            url = info.get("download")
            if patch:
                _staged.update(path=str(patch), version=info["latest"])
            elif not url or not url.startswith(_ALLOWED):
                raise ValueError("No trusted installer available")
            elif brew_managed():  # brew fetches and swaps in one step, nothing to pre-download
                _staged.update(path="brew", version=info["latest"])
            else:
                _step(0.0, "Starting", state="downloading", progress=0.0, error=None)
                dest = Path(tempfile.mkdtemp(prefix="prismix-update-")) / url.rsplit("/", 1)[-1]
                _download(url, dest)
                _staged.update(path=str(dest), version=info["latest"])
            _step(0.8, "Downloaded, ready to restart", state="ready", progress=1.0, ready=info["latest"])
            return True
        except Exception as e:  # noqa: BLE001 - the manual install button still works
            log.warning("background update download failed: %s", e)
            _step(0.0, "", state="error" if manual else "idle", progress=0.0, error=str(e) if manual else None)
            return False


def restart(quit_app, busy=lambda: None) -> dict:
    """Install the staged update and relaunch. Refuses while stems are processing or the cloud is syncing."""
    if not _staged["path"]:
        raise RuntimeError("No update is ready yet")
    _guard(busy)
    if _job["state"] in ("downloading", "installing", "restarting"):
        return status()
    _step(0.85, "Installing the update", state="installing", progress=1.0, error=None)
    threading.Thread(target=_apply, args=(quit_app,), daemon=True).start()
    return status()


def _apply(quit_app) -> None:
    try:
        if Path(_staged["path"]).suffix == ".patch":
            launcher.activate(_staged["version"])
            if sys.platform == "darwin":
                _reopen_after_exit()
            else:
                subprocess.Popen([sys.executable], env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"},
                                 close_fds=True, creationflags=subprocess.DETACHED_PROCESS)
        elif _staged["path"] == "brew":
            info = check(force=True)
            if _brew_upgrade(info.get("latest")):
                _reopen_after_exit()
            else:  # brew can fail (locked, offline, tap behind the newest release): install the release itself instead
                url = info.get("download")
                if not url or not url.startswith(_ALLOWED):
                    raise RuntimeError("Homebrew could not update Prismix")
                _step(0.3, "Homebrew failed, downloading the release", state="downloading", progress=0.0)
                dest = Path(tempfile.mkdtemp(prefix="prismix-update-")) / url.rsplit("/", 1)[-1]
                _download(url, dest)
                _step(0.85, "Preparing the installer", state="installing", progress=1.0)
                _hand_over(dest)
        else:
            _hand_over(Path(_staged["path"]))
        _step(0.95, "Restarting Prismix", state="restarting", progress=1.0)
        time.sleep(1.5)
        quit_app()
    except Exception as e:  # noqa: BLE001
        log.exception("update install failed")
        _staged.update(path=None, version=None)
        _job.update(state="error", error=str(e) or e.__class__.__name__)


def _try_restart(quit_app, busy) -> None:
    with contextlib.suppress(RuntimeError):  # work started since the banner appeared: the page button explains why
        restart(quit_app, busy)


def auto(busy, quit_app, interval: float = TTL) -> None:
    """Background loop: look for a release, download it quietly, then offer the restart once nothing is running."""
    declined: set[str] = set()

    def loop() -> None:
        while True:
            try:
                info = check()
                if stage(info):
                    version = info["latest"]
                    while busy():
                        time.sleep(BUSY_POLL)
                    if version not in declined:
                        declined.add(version)  # say so once per version; the page popup and the Settings button stay for later
                        _job["offered"] = version
                        notify.banner(
                            f"Prismix {version} is ready", "Restart to finish updating. Nothing is running right now.",
                            action="Restart Now", ident="prismix-update",
                            on_action=lambda: _try_restart(quit_app, busy))
            except Exception:  # noqa: BLE001 - never let the updater loop die
                log.exception("update loop failed")
            time.sleep(interval if not _staged["path"] else BUSY_POLL * 10)

    if installable():
        threading.Thread(target=loop, name="prismix-update", daemon=True).start()
