"""What the desktop app still needs allowed by the OS, one entry per button:
- macOS: microphone (tuner, following a drummer) and Gatekeeper unlock.
- Windows: Windows Firewall inbound & outbound rules so Prismix can host rehearsals and join other computers on LAN.
Nothing is listed once it is allowed, and on other systems the list is empty."""
from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path

log = logging.getLogger(__name__)

PANES = {
    "mic": "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    "unlock": "x-apple.systempreferences:com.apple.preference.security?General",
}
AUDIO = "soun"  # AVMediaTypeAudio
WIN_FW_KEY = r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules"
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


def _parse_win_rule(text: str) -> dict[str, object]:
    """Parse one Windows Firewall registry value; `Profile` may appear several times (e.g. Domain + Private)."""
    rule: dict[str, object] = {}
    profiles: set[str] = set()
    for part in text.split("|"):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        if k == "Profile":
            profiles.add(v)
        else:
            rule[k] = v
    rule["Profiles"] = profiles
    return rule


def _win_rules() -> list[dict[str, object]]:
    """Windows Firewall's rules, read from where it keeps them: the same in every language, unlike what netsh prints."""
    import winreg

    out = []
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, WIN_FW_KEY) as key:
        for i in range(winreg.QueryInfoKey(key)[1]):
            out.append(_parse_win_rule(str(winreg.EnumValue(key, i)[1])))
    return out


def _win_rule_covers_lan(rule: dict[str, object]) -> bool:
    """True when a rule applies on both Private and Public Wi-Fi (or Any = no Profile field) and to all protocols."""
    if rule.get("Protocol"):
        return False
    profiles = rule.get("Profiles")
    if isinstance(profiles, set):
        return not profiles or {"Private", "Public"} <= profiles
    prof = str(rule.get("Profile") or "")
    return not prof or prof.lower() == "any"


def win_firewall_ok(exe: Path | None = None) -> bool:
    """True when this executable is allowed in (host) and out (client) on every Wi-Fi profile, and nothing blocks it:
    a block rule, which Windows adds when its own question is dismissed, wins over any allow rule."""
    target = str((exe or Path(sys.executable)).resolve()).lower()
    try:
        mine = [r for r in _win_rules() if str(r.get("Active", "")).upper() == "TRUE" and os.path.expandvars(str(r.get("App", ""))).lower() == target]
    except OSError:
        log.info("could not read the Windows Firewall rules", exc_info=True)
        return True  # nothing is known to be wrong: no button that would never go away
    if any(r.get("Action") == "Block" for r in mine):
        return False
    return {"In", "Out"} <= {str(r.get("Dir")) for r in mine if r.get("Action") == "Allow" and _win_rule_covers_lan(r)}


def _win_firewall_cmd(exe: Path | None = None) -> str:
    """Single cmd.exe command string that drops every rule about `exe`, blocks included, and allows it both ways."""
    target = str((exe or Path(sys.executable)).resolve())
    parts = [f'netsh advfirewall firewall delete rule name=all program="{target}"']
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
