import subprocess

from prismix import perms


def _xattr(monkeypatch, value, code=0):
    monkeypatch.setattr(perms.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, code, stdout=value, stderr=""))


def test_only_what_is_missing_is_listed(monkeypatch):
    monkeypatch.setattr(perms.sys, "platform", "darwin")
    monkeypatch.setattr(perms, "quarantined", lambda app=None: False)
    monkeypatch.setattr(perms, "_mic", lambda: "granted")
    assert perms.state() == []  # nothing left: no buttons
    monkeypatch.setattr(perms, "_mic", lambda: "ask")
    assert [(p["id"], p["how"]) for p in perms.state()] == [("mic", "ask")]  # a system dialog
    monkeypatch.setattr(perms, "_mic", lambda: "denied")
    assert [(p["id"], p["how"]) for p in perms.state()] == [("mic", "settings")]  # only System Settings can change it
    monkeypatch.setattr(perms, "quarantined", lambda app=None: True)
    assert [p["id"] for p in perms.state()] == ["mic", "unlock"]


def test_other_systems_have_nothing_to_allow(monkeypatch):
    monkeypatch.setattr(perms.sys, "platform", "linux")
    assert perms.state() == [] and not perms.grant("mic")


def test_windows_firewall_is_checked_and_granted(tmp_path, monkeypatch):
    exe = (tmp_path / "Prismix.exe").resolve()
    monkeypatch.setattr(perms.sys, "platform", "win32")
    monkeypatch.setattr(perms.sys, "executable", str(exe))
    rules = []
    monkeypatch.setattr(perms, "_win_rules", lambda: rules)

    def rule(action, way, app=exe, active="TRUE"):
        return {"Action": action, "Active": active, "Dir": way, "App": str(app).upper()}

    assert [(p["id"], p["how"]) for p in perms.state()] == [("firewall", "ask")]
    rules[:] = [rule("Allow", "In"), rule("Allow", "Out", tmp_path / "other.exe")]
    assert not perms.win_firewall_ok()  # the way out belongs to another program
    rules[:] = [rule("Allow", "In"), rule("Allow", "Out")]
    assert perms.state() == []
    # Private-only or protocol-only rules still leave Public Wi-Fi or mDNS blocked
    rules[:] = [{**rule("Allow", "In"), "Profiles": {"Private"}}, rule("Allow", "Out")]
    assert not perms.win_firewall_ok()
    rules[:] = [{**rule("Allow", "In"), "Profiles": {"Domain", "Private"}}, rule("Allow", "Out")]
    assert not perms.win_firewall_ok()
    rules[:] = [{**rule("Allow", "In"), "Profiles": {"Private", "Public"}}, rule("Allow", "Out")]
    assert perms.win_firewall_ok()
    rules[:] = [{**rule("Allow", "In"), "Protocol": "6"}, rule("Allow", "Out")]
    assert not perms.win_firewall_ok()
    rules[:] = [rule("Allow", "In"), rule("Allow", "Out")]
    rules.append(rule("Block", "In", active="FALSE"))
    assert perms.win_firewall_ok()
    rules.append(rule("Block", "In"))  # what a dismissed Windows prompt leaves behind wins over the allow rules
    assert not perms.win_firewall_ok()
    cmd = perms._win_firewall_cmd()
    assert cmd.index(f'delete rule name=all program="{exe}"') < cmd.index("dir=in") < cmd.index("dir=out")
    called = []
    monkeypatch.setattr(perms, "_win_grant_firewall", lambda: called.append(True) or True)
    assert perms.grant("firewall") and called == [True]
    assert not perms.grant("mic")


def test_windows_firewall_rules_are_read_from_the_registry(monkeypatch):
    import contextlib
    import types

    text = r"v2.31|Action=Block|Active=TRUE|Dir=In|Protocol=6|App=C:\\Program Files\\Prismix\\Prismix.exe|Name=Призмикс|"
    reg = types.SimpleNamespace(HKEY_LOCAL_MACHINE=0, OpenKey=lambda *a: contextlib.nullcontext("k"), QueryInfoKey=lambda k: (0, 1, 0), EnumValue=lambda k, i: ("{id}", text, 1))
    monkeypatch.setitem(perms.sys.modules, "winreg", reg)
    [r] = perms._win_rules()
    assert (r["Action"], r["Dir"], r["Name"]) == ("Block", "In", "Призмикс") and r["App"].endswith("Prismix.exe")


def test_quarantine_is_read_from_the_flags(tmp_path, monkeypatch):
    _xattr(monkeypatch, "0081;5f3e;Safari;UUID")
    assert perms.quarantined(tmp_path)  # downloaded, not yet approved
    _xattr(monkeypatch, "00c1;5f3e;Safari;UUID")
    assert not perms.quarantined(tmp_path)  # approved with Open Anyway
    _xattr(monkeypatch, "", code=1)
    assert not perms.quarantined(tmp_path)  # no mark at all


def test_grant_opens_the_matching_settings_page(monkeypatch):
    monkeypatch.setattr(perms.sys, "platform", "darwin")
    opened = []
    monkeypatch.setattr(perms.subprocess, "Popen", lambda cmd: opened.append(cmd))
    monkeypatch.setattr(perms, "_mic", lambda: "denied")
    assert perms.grant("mic") and opened[-1][1].endswith("Privacy_Microphone")
    assert perms.grant("unlock") and opened[-1][1].endswith("?General")
    assert not perms.grant("nope")
