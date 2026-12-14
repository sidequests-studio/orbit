; 0.60 bugs (#6): Orbit's own install window instead of the Windows installer box. Opened by hand, the installer
; runs quietly and Orbit's window (installer-window.ps1, the update window's design) shows the progress; the
; installer opens Orbit when it's done, as before. Quiet runs (/S: updates, which show the update window) are
; unchanged. electron-builder includes this file (package.json, build.nsis.include).
!ifndef BUILD_UNINSTALLER
  Var orbitWindow
  Var orbitFolder

  !macro customInit
    ${IfNot} ${Silent}
      SetSilent silent
      StrCpy $orbitWindow "1"
      System::Call 'kernel32::GetCurrentProcessId() i .r0'
      ; A new folder with a name nobody could have made beforehand (GetTempFileName creates it as a file first).
      GetTempFileName $orbitFolder
      Delete $orbitFolder
      CreateDirectory $orbitFolder
      File "/oname=$orbitFolder\installer-window.ps1" "${PROJECT_DIR}\installer-ui\installer-window.ps1"
      File "/oname=$orbitFolder\orbit.png" "${PROJECT_DIR}\assets\orbit.png"
      ExecShell "open" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$orbitFolder\installer-window.ps1" -WaitPid $0 -App "$INSTDIR\${APP_EXECUTABLE_FILENAME}" -Version "${VERSION}"' SW_HIDE
    ${EndIf}
  !macroend

  !macro customInstall
    ${If} $orbitWindow == "1"
      ; Tells the window the install went in (an older Orbit's files alone don't prove it).
      FileOpen $1 "$orbitFolder\installed" w
      FileClose $1
      ; The Windows installer box opened Orbit at the end; the quiet run doesn't, so it's opened here.
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    ${EndIf}
  !macroend
!endif
