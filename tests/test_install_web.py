import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "prismix" / "web"


def test_manifest_opens_the_phone_page_and_its_icons_exist():
    m = json.loads((WEB / "manifest.webmanifest").read_text())
    assert m["start_url"] == "/remote" and m["display"] == "standalone"
    for icon in m["icons"]:
        png = (WEB / icon["src"].lstrip("/")).read_bytes()
        size = f"{int.from_bytes(png[16:20], 'big')}x{int.from_bytes(png[20:24], 'big')}"
        assert size == icon["sizes"]
    page = (WEB / "remote.html").read_text()
    for href in re.findall(r'<link rel="(?:manifest|icon|apple-touch-icon)" href="/([^"]+)"', page):
        assert (WEB / href).exists()


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_install_is_offered_only_in_a_phone_browser():
    script = """
import { installKind as k } from 'MODULE';
const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5)' };
const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 };
console.log(JSON.stringify([k(iphone, false), k(iphone, true), k({ ...iphone, standalone: true }, false),
  k({ ...mac, maxTouchPoints: 5 }, false), k(mac, false), k({ userAgent: 'Linux; Android 15' }, false)]));
""".replace("MODULE", (WEB / "install.js").as_uri())
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30, check=True)
    assert json.loads(out.stdout) == ["ios", "", "", "ios", "", "android"]
