import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"


def kinds(stems):
    script = f"const {{ audibleKinds }} = await import({str(WEB / 'instruments.js')!r}); const r = audibleKinds({json.dumps(stems)}); console.log(JSON.stringify(r && [...r].sort()));"
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


def st(**kw):
    return [{"name": n, "audible": a} for n, a in kw.items()]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_no_stems_loaded_means_no_filter():
    assert kinds([]) is None


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_a_muted_guitar_stem_drops_the_guitar_kind():
    assert kinds(st(guitar=False, bass=True, drums=True, piano=False, other=False)) == ["bass", "drums"]


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_kinds_without_a_stem_follow_the_other_stem():
    assert kinds(st(vocals=False, drums=True, bass=True, other=True)) == ["bass", "drums", "guitar", "keys", "other"]
    assert kinds(st(vocals=True, drums=False, bass=False, other=False)) == ["vocals:backing", "vocals:lead"]
    assert kinds(st(vocals_lead=True, vocals_backing=False, drums=False, bass=False, other=False)) == ["vocals:lead"]
