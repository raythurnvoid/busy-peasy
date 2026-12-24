import { fakeApi } from '../../.storybook/fake-api'

// The real app on the made-up data of the stories.

declare global {
  interface Window {
    // Each save waits here until the test ends it, so a test can look at the app while it saves.
    saves: { fail: () => void }[]
  }
}

window.saves = []
const save = (): Promise<never> =>
  new Promise((_, reject) => {
    window.saves.push({ fail: () => reject(new Error('No connection')) })
  })

window.api = fakeApi({ createEvent: save, updateEvent: save, saveSettings: save })
await import('../main')
