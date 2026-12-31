; What the installer does beyond what electron-builder has it do.
;
; Until 3.0 the widget was called Clawd. It is the same application to Windows
; (the same appId), so the installer replaces the old one where it stands; but
; two things would be left wrong by the change of name, and are put right here.
;
;  - "Start with Windows" is a value under the Run key that names the program
;    by its full path, and the program's file is now Telltale.exe. Left alone
;    it would point at a file that is gone, and an update installed as the old
;    widget quit starts nothing: after the next restart of Windows the widget
;    would simply not be there. So where there is such a value, it is pointed
;    at the new program. (Someone who never had it gets none.)
;
;  - The installer makes a desktop shortcut whenever it does not find one of
;    its own name already there, and under the old name it never will. Someone
;    who had deleted theirs keeps it deleted.
;
; And when the widget is uninstalled for good, its "Start with Windows" value
; goes with it, which it did not before.

!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

!ifndef BUILD_UNINSTALLER
  Var renamedFrom     ; the shortcut name of the install being replaced, if it is not this one's
  Var hadDesktopLink

  !macro customInit
    StrCpy $hadDesktopLink "0"
    ReadRegStr $renamedFrom HKCU "${INSTALL_REGISTRY_KEY}" ShortcutName
    ${if} $renamedFrom == "${SHORTCUT_NAME}"
      StrCpy $renamedFrom ""
    ${endIf}
    ${if} $renamedFrom != ""
    ${andIf} ${FileExists} "$DESKTOP\$renamedFrom.lnk"
      StrCpy $hadDesktopLink "1"
    ${endIf}
  !macroend

  !macro customInstall
    ${if} $renamedFrom != ""
      ; a desktop shortcut the user had deleted stays deleted
      ${if} $hadDesktopLink == "0"
        Delete "$newDesktopLink"
      ${endIf}
      ; "Start with Windows" follows the program to its new name
      ReadRegStr $R1 HKCU "${RUN_KEY}" "${APP_ID}"
      ${if} $R1 != ""
        WriteRegStr HKCU "${RUN_KEY}" "${APP_ID}" '"$appExe"'
      ${endIf}
    ${endIf}
  !macroend
!endif

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "${RUN_KEY}" "${APP_ID}"
    DeleteRegValue HKCU "${APPROVED_KEY}" "${APP_ID}"
  ${endIf}
!macroend
