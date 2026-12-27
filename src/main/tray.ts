import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import icon from '../../resources/icon.png?asset'
import trayIcon from '../../resources/tray.ico?asset'
import type { Account } from '../shared/api'
import { levelsOf, type AccessLevel, type AgentAccess } from '../shared/approval'
import { AGENT_ACCESS_LABELS, AGENT_LEVEL_LABELS, type Agent } from './agent'

// Passed by the login item, so a start with Windows goes straight to the tray.
export const HIDDEN_ARG = '--hidden'

// Kept at module level: a Tray with no reference is garbage collected and vanishes.
let tray: Tray | null = null

// showSignedOut shows the accounts that need a sign-in: a menu item for each, and a note in the tooltip.
// showUpdate adds a restart item for a downloaded update. Agents and programs, and the level of each one: only here
// and in the prompt in the window, never from agents (main/agent.ts). showAgents shows a changed list.
export function createTray(actions: {
  open(): void
  signIn(accountId: number): void
  syncNow(): void
  update(): void
  agentAccess(): AgentAccess
  setAgentAccess(access: AgentAccess): void
  agents(): Agent[]
  googleLogin(id: string): void
  setAgentLevel(id: string, level: AccessLevel): void
  removeAgent(id: string): void
  quit(): void
}): { showSignedOut(signedOut: Account[]): void; showUpdate(version: string): void; showAgents(): void } {
  // Windows: the ICO has the simpler small drawing at 16 to 32 px, and Windows picks the size for the screen scaling.
  tray = new Tray(process.platform === 'win32' ? trayIcon : nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }))
  tray.setToolTip('Busy Peasy')
  let signedOut: Account[] = []
  let update: string | null = null
  // One agent or program. A Waiting one has no level checked.
  const entry = (agent: Agent): MenuItemConstructorOptions => ({
    label: `${agent.name}: ${AGENT_LEVEL_LABELS[agent.level]}`,
    submenu: [
      ...(agent.level === 'full'
        ? [{ label: 'Google sign-in…', click: () => actions.googleLogin(agent.id) }]
        : []),
      ...levelsOf(agent).map((level) => ({
        label: AGENT_LEVEL_LABELS[level],
        type: 'radio' as const,
        checked: agent.level === level,
        click: () => actions.setAgentLevel(agent.id, level)
      })),
      { type: 'separator' as const },
      { label: 'Remove', click: () => actions.removeAgent(agent.id) }
    ]
  })
  const menu = (): Menu => {
    const agents = actions.agents().filter((a) => !a.program)
    const programs = actions.agents().filter((a) => a.program)
    return Menu.buildFromTemplate([
      ...(update ? [{ label: `Restart to update to ${update}`, click: actions.update }, { type: 'separator' as const }] : []),
      ...signedOut.map((account) => ({ label: `Sign in to ${account.email}`, click: () => actions.signIn(account.id) })),
      ...(signedOut.length ? [{ type: 'separator' as const }] : []),
      { label: 'Open Busy Peasy', click: actions.open },
      { label: 'Sync now', click: actions.syncNow },
      {
        label: 'Agents and apps',
        submenu: [
          // The tray access: the upper limit for every agent. Off also stops programs.
          ...(['off', 'read', 'full'] as const).map((access) => ({
            label: AGENT_ACCESS_LABELS[access],
            type: 'radio' as const,
            checked: actions.agentAccess() === access,
            click: () => actions.setAgentAccess(access)
          })),
          { type: 'separator' as const },
          ...(agents.length === 0 ? [{ label: 'No agents yet', enabled: false }] : []),
          ...agents.map(entry),
          ...(programs.length ? [{ type: 'separator' as const }, { label: 'Apps', enabled: false }] : []),
          ...programs.map(entry)
        ]
      },
      { type: 'separator' },
      {
        label: 'Start at login',
        type: 'checkbox',
        // A dev build would register electron.exe itself, so only the installed app offers this.
        enabled: app.isPackaged,
        // Windows finds the login item only with its own arguments.
        checked: app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked, args: [HIDDEN_ARG] })
          tray?.setContextMenu(menu())
        }
      },
      { type: 'separator' },
      { label: 'Quit', click: actions.quit }
    ])
  }
  tray.setContextMenu(menu())
  tray.on('click', actions.open)
  return {
    showSignedOut(accounts) {
      // Only on a change, so a menu the user has open is not replaced at every sync.
      if (accounts.map((a) => a.id).join() === signedOut.map((a) => a.id).join()) return
      signedOut = accounts
      tray?.setToolTip(accounts.length ? 'Busy Peasy — sign-in needed' : 'Busy Peasy')
      tray?.setContextMenu(menu())
    },
    showUpdate(version) {
      update = version
      tray?.setContextMenu(menu())
    },
    showAgents() {
      tray?.setContextMenu(menu())
    }
  }
}

// Turns start at login on the first time the installed app runs. The tray menu can turn it off.
export function enableStartAtLoginOnce(firstRun: boolean): void {
  if (app.isPackaged && firstRun) app.setLoginItemSettings({ openAtLogin: true, args: [HIDDEN_ARG] })
}
