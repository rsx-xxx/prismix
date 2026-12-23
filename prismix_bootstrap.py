"""Frozen launcher. Keep this outside the replaceable prismix package."""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

LIMIT = 16 * 1024 * 1024
ROOT = Path.home() / ".prismix" / "updates"
CONFIG = Path(getattr(sys, "_MEIPASS", ".")) / "runtime.json"
RUNTIME = json.loads(CONFIG.read_bytes()) if getattr(sys, "frozen", False) and CONFIG.exists() else {}
_trial = None


def header(version, runtime):
    return f"Prismix/1 {runtime} {version}\n".encode()


def directory():
    return ROOT / RUNTIME["id"]


def valid(version):
    return bool(re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,9}){2}", version)) and (
        tuple(map(int, version.split("."))) > tuple(map(int, RUNTIME["base"].split(".")))
    )


def verify(data, version):
    if not valid(version) or len(data) > LIMIT:
        raise ValueError("Invalid patch version or size")
    Ed25519PublicKey.from_public_bytes(bytes.fromhex(RUNTIME["key"])).verify(
        data[:64], header(version, RUNTIME["id"]) + data[64:])
    return ZipFile(BytesIO(data[64:]))


def store(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    os.replace(f.name, path)


def stage(path, version):
    data = path.read_bytes()
    with verify(data, version) as archive:
        if archive.testzip() or "prismix/__init__.py" not in archive.namelist():
            raise ValueError("Incomplete application patch")
    dest = directory() / (version + ".patch")
    store(dest, data)
    return dest


def activate(version):
    with verify((directory() / (version + ".patch")).read_bytes(), version):
        store(directory() / "pending", version.encode())


def prepare(version):
    # Only reuse files that still match the signed archive exactly.
    root = directory()
    with verify((root / (version + ".patch")).read_bytes(), version) as archive:
        target = root / (version + ".app")
        if target.exists():
            expected = set(archive.namelist())
            files = {p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file()}
            if files == expected and all((target / n).read_bytes() == archive.read(n) for n in files):
                return target
            shutil.rmtree(target)
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            archive.extractall(tmp)
            os.replace(tmp, target)
        return target


def boot():
    global _trial
    if not RUNTIME.get("key"):
        return
    root = directory()
    for name in ("pending", "current"):
        marker = root / name
        if not marker.is_file():
            continue
        try:
            version = marker.read_text()
            if not valid(version):
                continue
            if name == "pending":
                # Consume before importing. A crash leaves the previous current intact.
                marker.replace(root / "failed")
            target = prepare(version)
            sys.dont_write_bytecode = True
            sys.path.insert(0, str(target))
            sys.prismix_version = version
            if name == "pending":
                _trial = version
            return
        except Exception:
            logging.exception("Cannot load %s patch", name)


def ready():
    global _trial
    if _trial:
        root = directory()
        store(root / "current", _trial.encode())
        (root / "failed").unlink(missing_ok=True)
        _trial = None
        # Keep the current and preceding application for rollback. Do not touch newer downloads.
        versions = sorted((p.stem for p in root.glob("*.patch") if valid(p.stem)),
                          key=lambda v: tuple(map(int, v.split("."))))
        if versions and versions[-1] == sys.prismix_version:
            for old in versions[:-2]:
                try:
                    (root / (old + ".patch")).unlink(missing_ok=True)
                    shutil.rmtree(root / (old + ".app"), ignore_errors=True)
                except OSError:
                    logging.warning("Could not remove old patch %s", old)
