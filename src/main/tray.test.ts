import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { Account } from '../shared/api'
import { createTray, enableStartAtLoginOnce } from './tray'

const tray = vi.hoisted(() => ({ setToolTip: vi.fn(), setContextMenu: vi.fn(), on: vi.fn() }))
// The arguments of the login item. null: no login item. Like Windows, it counts only with the same arguments.
const login = vi.hoisted(() => ({ args: null as string[] | null }))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getLoginItemSettings: ({ args = [] }: { args?: string[] } = {}) => ({ openAtLogin: login.args?.join() === args.join() }),
    setLoginItemSettings: ({ openAtLogin, args = [] }: { openAtLogin: boolean; args?: string[] }) => {
      login.args = openAtLogin ? args : null
    }
  },
  // The menu is its template, so the test can read it.
  Menu: { buildFromTemplate: (template: unknown) => template },
  nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  Tray: vi.fn(function () {
    return tray
  })
}))
vi.mock('../../resources/icon.png?asset', () => ({ default: '' }))

const lastMenu = (): MenuItemConstructorOptions[] => tray.setContextMenu.mock.lastCall![0]
const actions = (): Parameters<typeof createTray>[0] => ({
  open: vi.fn(),
  signIn: vi.fn(),
  syncNow: vi.fn(),
  update: vi.fn(),
  agentAccess: () => 'off',
  setAgentAccess: vi.fn(),
  agents: () => [],
  googleLogin: vi.fn(),
  setAgentLevel: vi.fn(),
  removeAgent: vi.fn(),
  quit: vi.fn()
})
const agentMenu = (): MenuItemConstructorOptions[] =>
  lastMenu().find((item) => item.label === 'Agents and apps')!.submenu as MenuItemConstructorOptions[]

describe('createTray', () => {
  it('offers a sign-in for each signed-out account and says so in the tooltip', () => {
    const signIn = vi.fn()
    const { showSignedOut } = createTray({ ...actions(), signIn })
    expect(lastMenu()[0].label).toBe('Open Busy Peasy')

    showSignedOut([{ id: 2, email: 'me@work.com' } as Account])
    expect(lastMenu()[0].label).toBe('Sign in to me@work.com')
    expect(lastMenu()[1].type).toBe('separator')
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Busy Peasy — sign-in needed')
    lastMenu()[0].click!({} as never, undefined, {} as never)
    expect(signIn).toHaveBeenCalledWith(2)

    // The same list again (every sync): the menu the user may have open stays.
    const builds = tray.setContextMenu.mock.calls.length
    showSignedOut([{ id: 2, email: 'me@work.com' } as Account])
    expect(tray.setContextMenu.mock.calls.length).toBe(builds)

    showSignedOut([])
    expect(lastMenu()[0].label).toBe('Open Busy Peasy')
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Busy Peasy')
  })

  it('offers a restart for a downloaded update, above the sign-ins', () => {
    const update = vi.fn()
    const { showSignedOut, showUpdate } = createTray({ ...actions(), update })
    showSignedOut([{ id: 2, email: 'me@work.com' } as Account])
    showUpdate('0.2.0')
    expect(lastMenu().map((item) => item.label ?? item.type).slice(0, 4)).toEqual([
      'Restart to update to 0.2.0',
      'separator',
      'Sign in to me@work.com',
      'separator'
    ])
    lastMenu()[0].click!({} as never, undefined, {} as never)
    expect(update).toHaveBeenCalled()
  })

  it('shows if the app starts at login, and turns it off and on', () => {
    enableStartAtLoginOnce(true)
    createTray(actions())
    const item = (): MenuItemConstructorOptions => lastMenu().find((item) => item.label === 'Start at login')!
    expect(item().checked).toBe(true)
    // Electron changes the check mark before it calls click.
    item().click!({ checked: false } as never, undefined, {} as never)
    expect(item().checked).toBe(false)
    item().click!({ checked: true } as never, undefined, {} as never)
    expect(item().checked).toBe(true)
  })

  it('shows the saved agent access and saves a new pick', () => {
    const setAgentAccess = vi.fn()
    createTray({ ...actions(), agentAccess: () => 'read', setAgentAccess })
    const submenu = agentMenu()
    expect(submenu.slice(0, 3).map((item) => [item.label, item.checked])).toEqual([
      ['Off', false],
      ['Read only', true],
      ['Full access', false]
    ])
    submenu[2].click!({} as never, undefined, {} as never)
    expect(setAgentAccess).toHaveBeenCalledWith('full')
  })

  it('lists the agents with their levels under the tray level, and changes or removes one', () => {
    const setAgentLevel = vi.fn()
    const removeAgent = vi.fn()
    let agents = [
      { id: 'a1', name: 'Claude Code', level: 'pending' as const },
      { id: 'b2', name: 'Codex', level: 'read' as const }
    ]
    const { showAgents } = createTray({ ...actions(), agents: () => agents, setAgentLevel, removeAgent })
    expect(agentMenu().slice(3).map((item) => item.label ?? item.type)).toEqual([
      'separator',
      'Claude Code: Waiting',
      'Codex: Read only'
    ])
    const waiting = agentMenu()[4].submenu as MenuItemConstructorOptions[]
    expect(waiting.map((item) => item.label ?? item.type)).toEqual(['Off', 'Read only', 'Full access', 'separator', 'Remove'])
    expect(waiting.some((item) => item.checked)).toBe(false)
    const codex = agentMenu()[5].submenu as MenuItemConstructorOptions[]
    expect(codex.map((item) => item.checked ?? false)).toEqual([false, true, false, false, false])
    waiting[1].click!({} as never, undefined, {} as never)
    expect(setAgentLevel).toHaveBeenCalledWith('a1', 'read')
    codex[4].click!({} as never, undefined, {} as never)
    expect(removeAgent).toHaveBeenCalledWith('b2')

    agents = []
    showAgents()
    expect(agentMenu().slice(3)).toEqual([{ type: 'separator' }, { label: 'No agents yet', enabled: false }])
  })

  it('offers the native Google handoff only under the Full client and uses its ID', () => {
    const googleLogin = vi.fn()
    createTray({ ...actions(), googleLogin, agentAccess: () => 'full', agents: () => [
      { id: 'a', name: 'Reader', level: 'read' },
      { id: 'b', name: 'Calendar', level: 'full' }
    ] })
    const item = (index: number): MenuItemConstructorOptions | undefined =>
      (agentMenu()[index].submenu as MenuItemConstructorOptions[]).find((i) => i.label === 'Google sign-in…')
    expect(item(4)).toBeUndefined()
    item(5)!.click!({} as never, undefined, {} as never)
    expect(googleLogin).toHaveBeenCalledWith('b')
  })

  it('lists the programs after the agents, with their own levels', () => {
    const setAgentLevel = vi.fn()
    const agents = [
      { id: 'p1', name: 'Example app', level: 'calendar' as const, program: true as const },
      { id: 'a1', name: 'Claude Code', level: 'full' as const }
    ]
    createTray({ ...actions(), agents: () => agents, setAgentLevel })
    expect(agentMenu().slice(3).map((item) => item.label ?? item.type)).toEqual([
      'separator',
      'Claude Code: Full access',
      'separator',
      'Apps',
      'Example app: Read events'
    ])
    const program = agentMenu()[7].submenu as MenuItemConstructorOptions[]
    expect(program.map((item) => [item.label ?? item.type, item.checked ?? false])).toEqual([
      ['Off', false],
      ['Read events', true],
      ['separator', false],
      ['Remove', false]
    ])
    program[0].click!({} as never, undefined, {} as never)
    expect(setAgentLevel).toHaveBeenCalledWith('p1', 'off')
  })
})
