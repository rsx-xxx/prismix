; Inno Setup script. Build: ISCC packaging\Prismix.iss /DAppVersion=1.0.0
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6F1D2B8E-4C7A-4E59-9A3B-5D0B1A7C9E21}
AppName=Prismix
AppVersion={#AppVersion}
AppPublisher=rsx-xxx
DefaultDirName={autopf}\Prismix
DefaultGroupName=Prismix
OutputDir=..\dist
OutputBaseFilename=Prismix-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Prismix.exe
Compression=lzma2/fast
SolidCompression=no
ArchitecturesInstallIn64BitMode=x64compatible
ArchitecturesAllowed=x64compatible
CloseApplications=yes
RestartApplications=no
WizardStyle=modern

[Files]
Source: "..\dist\Prismix\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Prismix"; Filename: "{app}\Prismix.exe"
Name: "{autodesktop}\Prismix"; Filename: "{app}\Prismix.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Run]
; a block rule left by a dismissed Windows prompt would win over the allow rules below
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=all program=""{app}\Prismix.exe"""; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""Prismix (Inbound)"""; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""Prismix (Inbound)"" dir=in action=allow program=""{app}\Prismix.exe"" enable=yes profile=any"; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""Prismix (Outbound)"""; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""Prismix (Outbound)"" dir=out action=allow program=""{app}\Prismix.exe"" enable=yes profile=any"; Flags: runhidden
Filename: "{app}\Prismix.exe"; Description: "Launch Prismix"; Flags: nowait postinstall skipifsilent
Filename: "{app}\Prismix.exe"; Flags: nowait skipifnotsilent

[UninstallRun]
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""Prismix (Inbound)"""; Flags: runhidden; RunOnceId: "DelFwIn"
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""Prismix (Outbound)"""; Flags: runhidden; RunOnceId: "DelFwOut"

[Registry]
Root: HKCU; Subkey: "Software\Classes\prismix"; ValueType: string; ValueData: "URL:Prismix"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\prismix"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\prismix\shell\open\command"; ValueType: string; ValueData: """{app}\Prismix.exe"" ""%1"""
