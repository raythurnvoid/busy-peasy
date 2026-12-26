import type { Api } from '../../../shared/api'
import { fakeApi } from '../../.storybook/fake-api'
import { events } from '../stories/data'

// The real app on the made-up data of the stories.

declare global {
  interface Window {
    // Each save waits here until the test ends it, so a test can look at the app while it saves.
    saves: { done: () => void; fail: () => void }[]
    updates: Parameters<Api['updateEvent']>[]
    // Runs a command of an agent.
    agent: Parameters<typeof window.api.onAgentCommand>[0]
    // Main says that its data changed, or that an update is ready.
    changed?: Parameters<typeof window.api.onDataChanged>[0]
    updateReady?: Parameters<typeof window.api.onUpdateReady>[0]
    // A click on a reminder's text.
    show: Parameters<typeof window.api.onShowEvent>[0]
    // Shows a question of main, and null takes it away.
    ask: Parameters<typeof window.api.onAgentApproval>[0]
    // Set by a test, to end a wait of the app itself.
    endUndo?: () => void
    endSeries?: () => void
    answer?: (count?: number) => void
    // Counts new texts for a screen reader.
    spoken?: number
    // Counts the message bubbles of the browser.
    bubbles?: number
  }
}

window.saves = []
window.updates = []
const save = <T>(result: T): Promise<T> =>
  new Promise((resolve, reject) => {
    window.saves.push({
      done: () => resolve(result),
      fail: () => reject(new Error('No connection'))
    })
  })

window.api = fakeApi({
  createEvent: () => save(events[0]),
  updateEvent: ({ id }, patch, options) => {
    window.updates.push([id, patch, options])
    return save({ ...events.find((event) => event.id === id)!, ...patch })
  },
  saveSettings: () => save(undefined),
  onAgentCommand: (run) => {
    window.agent = run
    return () => {}
  },
  onShowEvent: (show) => {
    window.show = show
    return () => {}
  },
  onAgentApproval: (ask) => {
    window.ask = ask
    return () => {}
  },
  onDataChanged: (changed) => {
    window.changed = changed
    return () => {}
  },
  onUpdateReady: (ready) => {
    window.updateReady = ready
    return () => {}
  }
})
await import('../main')
