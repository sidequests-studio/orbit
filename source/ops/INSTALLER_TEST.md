# Isolated Windows installer check

Use this only with a newly built `release/Orbit Setup <version>.exe` (electron-builder `productName` "Orbit"). Do not run it against an older installer, and never on a PC where Orbit is installed or used (the project rule is that installers are never run on the user's PC). The check refuses to proceed if it finds any existing install, under the current Orbit names or the Nexus names used before 0.50.0: an uninstall entry, the per-user install folder `%LOCALAPPDATA%\Programs\nexus-local` or app data `%APPDATA%\nexus-local` (named after the package `nexus-local`, which did not change), another standard `Orbit` or `Nexus` install, app-data or Start Menu folder, an `Orbit*` or `Nexus*` shortcut, or a running `Orbit` or `Nexus` process. It does not install over an existing copy.

```powershell
$version = (Get-Content -LiteralPath '.\package.json' -Raw | ConvertFrom-Json).version
$installer = Resolve-Path -LiteralPath ".\release\Orbit Setup $version.exe"
$sha = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
.\scripts\verify-nsis-install.ps1 -InstallerPath $installer -ExpectedSha256 $sha
# Review the printed paths and preflight result, then run the isolated check:
.\scripts\verify-nsis-install.ps1 -InstallerPath $installer -ExpectedSha256 $sha -Execute
```

The script creates a unique folder under Windows Temp and uses its `installed` subfolder as the NSIS installation target. It reserves `data` and `profile` subfolders through `NEXUS_DATA_DIR` and `NEXUS_PROFILE_DIR` in the installer process environment, so an installer-triggered app launch cannot use the normal Orbit data location (those variable names keep the old prefix on purpose). It checks `Orbit.exe`, `app.asar`, the packaged LiveKit binary and license, the LiveKit executable's pinned SHA-256, and the uninstall registration. It then runs only the uninstaller inside that temporary installation and verifies the install folder, registry entry, shortcuts, and Orbit process are gone. It removes its own empty test folder only after all checks pass. On failure, it leaves the test folder and any unexpected registry/shortcut state for inspection; it does not guess what to delete.

An NSIS installation temporarily writes a Windows uninstall entry and normally creates desktop and Start Menu shortcuts. The current electron-builder configuration uses a per-user one-click installer; [electron-builder documents the shortcut defaults](https://www.electron.build/docs/nsis/). [NSIS documents `/S` and `/D`](https://nsis.sourceforge.io/Docs/Chapter3.html) for silent installation into a chosen directory. The installed electron-builder v26 template also honors `/D` after selecting per-user mode. The script checks the resulting `InstallLocation` before it invokes any uninstaller.

This is an install/uninstall and package-content check. It does not exercise the installed GUI, sign the binary, or prove a clean install on another Windows account. The separate Electron and browser tests cover app startup and calling; an installed-app GUI test would be a separate step with the temporary data/profile paths.
