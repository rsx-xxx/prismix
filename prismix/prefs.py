"""What the app remembers for its own window across restarts.

The window is served from a new local port on every start, so the browser forgets what the page stored. These few
settings (the name and part used to join a band, the fingering chosen for each chord, how the app was last used)
live in one small file in the data folder instead.
"""
from __future__ import annotations

import json
import logging
import os
import threading
from typing import Any

from . import config

log = logging.getLogger(__name__)

KEYS = ("me", "fingerings", "resume")  # nothing else is stored
MAX_BYTES = 256 * 1024
_lock = threading.Lock()


def _file():
    return config.DATA_DIR / "prefs.json"


def load() -> dict[str, Any]:
    try:
        data = json.loads(_file().read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: data[k] for k in KEYS if k in data} if isinstance(data, dict) else {}


def merge(patch: dict[str, Any]) -> dict[str, Any]:
    """Replace the given top-level keys (a key set to null is forgotten) and return everything kept."""
    with _lock:
        data = load()
        for k, v in patch.items():
            if k not in KEYS:
                continue
            if v is None:
                data.pop(k, None)
            else:
                data[k] = v
        raw = json.dumps(data, ensure_ascii=False)
        if len(raw.encode("utf-8")) > MAX_BYTES:
            raise ValueError("Too much to remember")
        try:
            config.DATA_DIR.mkdir(parents=True, exist_ok=True)
            tmp = _file().with_suffix(".tmp")
            tmp.write_text(raw, "utf-8")
            os.replace(tmp, _file())
        except OSError:
            log.warning("could not write %s", _file(), exc_info=True)
        return data
