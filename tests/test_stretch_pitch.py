"""The vendored stretch worklet must keep the shifted key through pauses, seeks, rate changes, loops and late starts."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
HARNESS = ROOT / "tests" / "js" / "stretch_pitch.mjs"
VENDOR = ROOT / "prismix" / "web" / "vendor" / "SignalsmithStretch.mjs"


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
@pytest.mark.parametrize("scenario", ["pause", "seek", "rate", "loop", "ahead"])
def test_key_holds(scenario):
    out = subprocess.run(["node", str(HARNESS), str(VENDOR), scenario], capture_output=True, text=True, timeout=120, check=True)
    result = json.loads(out.stdout.strip().splitlines()[-1])
    assert result["bad"] == 0, result["line"]
