"""Build a cumulative desktop patch and the runtime identity used by both installers."""
import ast
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from prismix_bootstrap import LIMIT, header  # noqa: E402


def files():
    paths = subprocess.check_output(["git", "ls-files", "-z", "prismix"], cwd=ROOT).decode().split("\0")
    return sorted(p for p in paths if p.endswith(".py") or p.startswith("prismix/web/"))


def runtime_id(paths):
    # PyInstaller discovers external modules statically. New imports can require a new bundle.
    imports = set()
    for path in paths:
        if path.endswith(".py"):
            for node in ast.walk(ast.parse((ROOT / path).read_bytes())):
                if isinstance(node, ast.Import):
                    imports.update(a.name for a in node.names)
                elif isinstance(node, ast.ImportFrom) and not node.level:
                    imports.add(node.module)
    digest = hashlib.sha256(json.dumps(sorted(imports)).encode())
    for name in ("uv.lock", "packaging/build.py", "packaging/entry.py", "prismix_bootstrap.py", ".python-version"):
        data = (ROOT / name).read_text(encoding="utf-8")
        if name == "uv.lock":
            data = re.sub(r'(name = "prismix"\nversion = )"[^"]+"', r'\1""', data)
        digest.update(data.encode())
    return digest.hexdigest()[:24]


# Full installers keep their exact runtime identity. Only sign for an older
# bundle when this exact pair has been tested with the same application code.
COMPATIBLE = {
    "8965d7007da93c73e3a5d8b0": ("e075cd4ab5c4b8303cac4b02",),  # FastAPI 0.168.0 / Uvicorn 0.56.0
}


def main():
    version = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
    paths = files()
    runtime = runtime_id(paths)
    secret = os.environ.get("PATCH_SIGNING_KEY")
    key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(secret)) if secret else None
    public = key.public_key().public_bytes_raw().hex() if key else ""
    out = ROOT / "build"
    out.mkdir(exist_ok=True)
    (out / "runtime.json").write_text(json.dumps(dict(id=runtime, base=version, key=public)))
    if not key:
        print("Patch signing disabled. Building full installers only.")
        return
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ["GITHUB_REF_NAME"].removeprefix("desktop-") != "v" + version:
        raise ValueError("Tag and project version disagree")
    buf = BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as z:
        for path in paths:
            z.write(ROOT / path, path)
    payload = buf.getvalue()
    for target in (runtime, *COMPATIBLE.get(runtime, ())):
        signed = key.sign(header(version, target) + payload) + payload
        if len(signed) > LIMIT:
            raise ValueError("Application patch exceeds launcher limit")
        dest = out / f"Prismix-{target}-{version}.patch"
        dest.write_bytes(signed)
        print(dest.name, len(signed))


if __name__ == "__main__":
    main()
