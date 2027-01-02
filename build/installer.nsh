; Silently removes Multi Claude Desktop, keeping its data so Conclave can
; migrate it on first launch.
!macro removeOldApp KEY
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${KEY}" "QuietUninstallString"
  StrCmp $0 "" +2
  ExecWait '$0 /KEEP_APP_DATA'
!macroend

!macro customInstall
  nsExec::Exec 'taskkill /F /IM "Multi Claude Desktop.exe"'
  Pop $0
  !insertmacro removeOldApp "d5eddde9-c7a5-577c-a4cd-ae3c360459bc"
  !insertmacro removeOldApp "{d5eddde9-c7a5-577c-a4cd-ae3c360459bc}"
!macroend
