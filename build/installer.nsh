; electron-builder includes this file in the installer and the uninstaller.

; Removes the busy-peasy agent skill that the app writes (src/main/skill.ts), from the folder on the stack. Only our own
; SKILL.md (it has the Busy Peasy line), and the folder only when it is empty then.
!ifdef BUILD_UNINSTALLER
  Function un.removeAgentSkill
    Exch $0
    Push $1
    Push $2
    ClearErrors
    FileOpen $1 "$0\SKILL.md" r
    IfErrors done
    loop:
      FileRead $1 $2
      IfErrors close
      StrCpy $2 $2 32
      StrCmp $2 "<!-- Busy Peasy writes this file" 0 loop
      FileClose $1
      Delete "$0\SKILL.md"
      RMDir "$0"
      Goto done
    close:
      FileClose $1
    done:
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd
!endif

; Not on an update: the new app writes the skill again at its start.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Push "$PROFILE\.claude\skills\busy-peasy"
    Call un.removeAgentSkill
    Push "$PROFILE\.agents\skills\busy-peasy"
    Call un.removeAgentSkill
  ${endIf}
!macroend
