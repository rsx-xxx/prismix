"""What this computer can do for stem splitting: the compute device, its memory, and the core count.

Read once and kept: the numbers do not change while the app runs. Nothing here loads a model; the only heavy call is
`import torch`, which the splitter needs anyway.
"""
from __future__ import annotations

import ctypes
import logging
import os
import platform
import subprocess
import sys
from dataclasses import asdict, dataclass
from functools import lru_cache

log = logging.getLogger(__name__)

GB = 1024**3


@dataclass(frozen=True)
class Machine:
    device: str          # "cuda", "mps" or "cpu": where the model runs
    name: str            # the chip or graphics card, for display
    cores: int
    ram_gb: float        # system memory; on Apple Silicon this is also the GPU's memory
    vram_gb: float | None  # dedicated graphics memory (CUDA only)

    @property
    def model_gb(self) -> float:
        """Memory the model can use: the card's own on CUDA, otherwise the system memory."""
        return self.vram_gb if self.device == "cuda" and self.vram_gb else self.ram_gb

    def to_json(self) -> dict:
        d = asdict(self)
        d["ramGB"], d["vramGB"] = d.pop("ram_gb"), d.pop("vram_gb")
        d["modelGB"] = round(self.model_gb, 1)
        return d


def _ram_bytes() -> int:
    try:
        if sys.platform == "win32":
            class Status(ctypes.Structure):
                _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong),
                            ("total", ctypes.c_ulonglong), ("avail", ctypes.c_ulonglong),
                            ("totalPage", ctypes.c_ulonglong), ("availPage", ctypes.c_ulonglong),
                            ("totalVirt", ctypes.c_ulonglong), ("availVirt", ctypes.c_ulonglong),
                            ("availExt", ctypes.c_ulonglong)]

            st = Status()
            st.length = ctypes.sizeof(Status)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))  # type: ignore[attr-defined]
            return int(st.total)
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (OSError, ValueError, AttributeError):
        return 0


def _cpu_name() -> str:
    try:
        if sys.platform == "darwin":
            out = subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True, timeout=3)
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout.strip()
        elif sys.platform.startswith("linux"):
            for line in open("/proc/cpuinfo", encoding="utf-8", errors="ignore"):  # noqa: SIM115
                if line.startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return platform.processor() or platform.machine() or "Unknown processor"


@lru_cache(maxsize=1)
def detect() -> Machine:
    cores = os.cpu_count() or 1
    ram = _ram_bytes() / GB
    device, name, vram = "cpu", _cpu_name(), None
    try:
        import torch

        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            device, name, vram = "cuda", props.name, props.total_memory / GB
        elif torch.backends.mps.is_available():
            device = "mps"  # the chip's own name is already the CPU name on Apple Silicon
    except Exception:  # noqa: BLE001 - a broken torch install must not hide the settings panel
        log.warning("could not probe the compute device", exc_info=True)
    return Machine(device, name, cores, round(ram, 1), round(vram, 1) if vram else None)
