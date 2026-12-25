"""What the desktop app still needs allowed by the OS, one entry per button:
- macOS: microphone (tuner, following a drummer) and Gatekeeper unlock.
- Windows: Windows Firewall inbound & outbound rules so Prismix can host rehearsals and join other computers on LAN.
Nothing is listed once it is allowed, and on other systems the list is empty."""
from __future__ import annotations

import logging
import subprocess
import sys
from pathlib import Path

log = logging.getLogger(__name__)

PANES = {
    "mic": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    "unlock": "x-apple.systempreferences:com.apple.preference.security?General",
}
AUDIO = "soun"  # AVMediaTypeAudio
WIN_FW_RULES = (("Prismix (Inbound)", "in"), ("Prismix (Outbound)", "out"))


def _mic() -> str:
    """'granted', 'ask' (macOS has not asked yet), 'denied' (only System Settings can change it) or 'unknown'."""
    try:
        from AVFoundation import AVCaptureDevice

        return {3: "granted", 0: "ask", 1: "denied", 2: "denied"}.get(int(AVCaptureDevice.authorizationStatusForMediaType_(AUDIO)), "unknown")
    except Exception:  # noqa: BLE001 - no PyObjC (a plain Python install): nothing to ask
        return "unknown"


def _bundle() -> Path | None:
    for p in Path(sys.executable).resolve().parents:
        if p.suffix == ".app":
            return p
    return None


def quarantined(app: Path | None = None) -> bool:
    """The app still carries Gatekeeper's mark and the user has not yet approved it (flag 0x40)."""
    app = app or _bundle()
    if not app:
        return False
    try:
        out = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(app)], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    if out.returncode != 0:
        return False
    try:
        return not int(out.stdout.split(";")[0], 16) & 0x40
    except ValueError:
        return False


def _win_rule_present(name: str, exe: str) -> bool:
    """True when Windows Firewall has an enabled rule `name` pointing at `exe`."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        out = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={name}", "verbose"],
            capture_output=True, text=True, timeout=5, creationflags=flags,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    if out.returncode != 0:
        return False
    low = out.stdout.lower()
    return exe.lower() in low and ("enabled:" not in low or "enabled:                              yes" in low or "yes" in low.split("enabled:", 1)[1].splitlines()[0])


def win_firewall_ok(exe: Path | None = None) -> bool:
    """True when both inbound (host) and outbound (client) Windows Firewall rules exist for this executable."""
    target = str((exe or Path(sys.executable)).resolve())
    return all(_win_rule_present(name, target) for name, _ in WIN_FW_RULES)


def _win_firewall_cmd(exe: Path | None = None) -> str:
    """Single cmd.exe command string that refreshes both inbound and outbound allow rules for `exe`."""
    target = str((exe or Path(sys.executable)).resolve())
    parts = []
    for name, direction in WIN_FW_RULES:
        parts.append(f'netsh advfirewall firewall delete rule name="{name}"')
        parts.append(f'netsh advfirewall firewall add rule name="{name}" dir={direction} action=allow program="{target}" enable=yes profile=any')
    return "/c " + " & ".join(parts)


def _win_grant_firewall(exe: Path | None = None) -> bool:
    """Ask Windows (UAC) to add inbound and outbound firewall rules for Prismix."""
    try:
        import ctypes

        rc = ctypes.windll.shell32.ShellExecuteW(None, "runas", "cmd.exe", _win_firewall_cmd(exe), None, 0)
        return int(rc) > 32
    except Exception:  # noqa: BLE001
        log.info("could not request Windows Firewall rules")
        return False


def state() -> list[dict]:
    """[{id, label, why, how}] for what is still missing; `how` is 'ask' (a system dialog) or 'settings' (the right page opens)."""
    if sys.platform == "win32":
        if not win_firewall_ok():
            return [{"id": "firewall", "label": "Windows Firewall", "why": "Allow Prismix to host rehearsals and join other computers on your Wi-Fi", "how": "ask"}]
        return []
    if sys.platform != "darwin":
        return []
    out = []
    mic = _mic()
    if mic in ("ask", "denied"):
        out.append({"id": "mic", "label": "Microphone", "why": "The tuner and following a live drummer", "how": "ask" if mic == "ask" else "settings"})
    if quarantined():
        out.append({"id": "unlock", "label": "Unlock Prismix", "why": "macOS is holding the app back: press Open Anyway under Privacy & Security", "how": "settings"})
    return out


def grant(key: str) -> bool:
    """The button for `key`: the system dialog when the OS will ask, otherwise the matching Settings page."""
    if sys.platform == "win32":
        return key == "firewall" and _win_grant_firewall()
    if sys.platform != "darwin" or key not in PANES:
        return False
    if key == "mic" and _mic() == "ask":
        try:
            from AVFoundation import AVCaptureDevice

            AVCaptureDevice.requestAccessForMediaType_completionHandler_(AUDIO, lambda ok: log.info("microphone %s", "allowed" if ok else "refused"))
            return True
        except Exception:  # noqa: BLE001 - fall through to the settings page
            log.info("could not ask for the microphone")
    subprocess.Popen(["open", PANES[key]])  # noqa: S603,S607 - a fixed URL for System Settings
    return True
