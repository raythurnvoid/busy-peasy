import { fakeApi } from '../../.storybook/fake-api'
import { events } from '../stories/data'

// The real app on the made-up data of the stories.

declare global {
  interface Window {
    // Each save waits here until the test ends it, so a test can look at the app while it saves.
    saves: { done: () => void; fail: () => void }[]
    // Runs a command of an agent.
    agent: Parameters<typeof window.api.onAgentCommand>[0]
    // Set by a test, to end a wait of the app itself.
    endUndo?: () => void
    endSeries?: () => void
  }
}

window.saves = []
const save = (): Promise<never> =>
  new Promise((resolve, reject) => {
    window.saves.push({
      done: () => resolve(events[0] as never),
      fail: () => reject(new Error('No connection'))
    })
  })

window.api = fakeApi({
  createEvent: save,
  updateEvent: save,
  saveSettings: save,
  onAgentCommand: (run) => {
    window.agent = run
    return () => {}
  }
})
await import('../main')
