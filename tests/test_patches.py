import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import prismix_bootstrap as boot
from prismix import updates


@pytest.fixture
def patch(tmp_path, monkeypatch):
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(boot, "ROOT", tmp_path)
    monkeypatch.setattr(boot, "RUNTIME", dict(id="test", base="1.0.0", key=key.public_key().public_bytes_raw().hex()))
    monkeypatch.setattr(boot, "_trial", None)
    monkeypatch.setattr(sys, "path", sys.path.copy())
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    monkeypatch.setattr(sys, "prismix_version", None, raising=False)
    monkeypatch.setattr(updates, "launcher", boot)
    monkeypatch.setattr(updates, "__version__", "1.0.0")
    monkeypatch.setattr(updates, "installable", lambda: True)
    monkeypatch.setattr(updates, "_staged", dict(path=None, version=None))
    monkeypatch.setattr(updates, "_job", dict(state="idle"))

    def make(version="1.2.0"):
        buf = BytesIO()
        with ZipFile(buf, "w") as z:
            z.writestr("prismix/__init__.py", "")
            z.writestr("prismix/web/index.html", version)
        data = buf.getvalue()
        path = tmp_path / "app.patch"
        path.write_bytes(key.sign(boot.header(version, "test") + data) + data)
        return path

    return make


def release(version="1.2.0", runtime="test"):
    name = f"Prismix-{runtime}-{version}.patch"
    tag = "desktop-v" + version
    return dict(tag_name=tag, prerelease=True, assets=[
        dict(name=name, browser_download_url=f"{updates._ALLOWED[0]}{tag}/{name}")])


def test_signed_patch_precedes_brew_and_restores_files(patch, monkeypatch):
    path = patch()
    info = updates._choose([release()])
    monkeypatch.setattr(updates, "_download", lambda url, dest: dest.write_bytes(path.read_bytes()))
    monkeypatch.setattr(updates, "brew_managed", lambda: pytest.fail("unnecessary full update"))
    assert updates.stage(info)
    boot.activate(info["latest"])
    boot.boot()
    assert sys.prismix_version == "1.2.0"
    boot.ready()
    web = Path(sys.path[0]) / "prismix/web/index.html"
    web.write_text("changed")
    boot.boot()
    assert web.read_text() == "1.2.0"


def test_failed_launch_returns_to_previous_and_skips_retry(patch):
    for version in ["1.1.0", "1.2.0"]:
        boot.stage(patch(version), version)
        boot.activate(version)
        boot.boot()
        assert sys.prismix_version == version
        if version == "1.1.0":
            boot.ready()
    boot.boot()
    assert sys.prismix_version == "1.1.0"
    assert "patch" not in updates._choose([release()])


def test_refuse_tampering_and_replay(patch):
    path = patch()
    with pytest.raises(InvalidSignature):
        boot.stage(path, "1.3.0")
    with pytest.raises(ValueError):
        boot.stage(path, "1.0.0")
    path.write_bytes(path.read_bytes() + b"x")
    with pytest.raises(InvalidSignature):
        boot.stage(path, "1.2.0")


def test_full_fallback(patch, monkeypatch):
    full = dict(tag_name="v1.2.0", assets=[dict(name="Prismix.dmg", browser_download_url=updates._ALLOWED[0] + "v1.2.0/Prismix.dmg")])
    monkeypatch.setattr(updates.sys, "platform", "darwin")
    monkeypatch.setattr(updates, "brew_managed", lambda: True)
    monkeypatch.setattr(updates, "_download", lambda url, dest: dest.write_bytes(b"invalid"))
    assert "patch" not in updates._choose([release(runtime="other"), full])
    assert "patch" not in updates._choose([release("1.1.0"), full])
    assert updates.stage(updates._choose([release(), full]))
    assert updates._staged["path"] == "brew"


@pytest.mark.parametrize("platform", ["win32", "darwin"])
def test_patch_before_full_release_survives_quit(patch, monkeypatch, platform):
    monkeypatch.setattr(updates.sys, "platform", platform)
    cached = boot.stage(patch(), "1.2.0")
    monkeypatch.setattr(updates, "_download", lambda *_: pytest.fail("downloaded twice"))
    info = updates._choose([release(), dict(tag_name="v1.1.0")])
    assert updates.stage(info)
    assert updates._staged["path"] == str(cached)


def test_invalid_cached_patch_is_replaced(patch, monkeypatch):
    source = patch()
    cached = boot.stage(source, "1.2.0")
    cached.write_bytes(b"partial")
    monkeypatch.setattr(updates, "_download", lambda url, dest: dest.write_bytes(source.read_bytes()))
    assert updates.stage(updates._choose([release()]))
    assert cached.read_bytes() == source.read_bytes()
