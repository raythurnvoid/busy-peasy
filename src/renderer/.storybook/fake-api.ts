import { fn } from 'storybook/test'
import { DEFAULT_SETTINGS } from '../../shared/settings'
import {
  accounts,
  calendars,
  details,
  events,
  inviteDetails,
  NOW,
  reminder
} from '../src/stories/data'

// What the components get from Windows and Electron in the real app: the clock, the sound and window.api.

// The clock starts at NOW and runs on, so timers still work.
const realNow = Date.now
const offset = NOW - realNow()
Date.now = () => realNow() + offset
globalThis.Date = new Proxy(Date, {
  construct: (RealDate, args) => Reflect.construct(RealDate, args.length ? args : [Date.now()])
})

// A reminder plays a chime. A docs page shows many reminders at once, so here they are silent.
window.AudioContext = class extends AudioContext {
  constructor() {
    super()
    void this.suspend()
  }
}

type Api = Window['api']

const answers: Partial<Api> = {
  listAccounts: async () => accounts,
  listCalendars: async () => calendars,
  listEvents: async () => events,
  searchEvents: async (text) => ({
    events: events.filter(({ title }) => title.toLowerCase().includes(text.toLowerCase())),
    more: false
  }),
  getEventDetails: async ({ id }) => {
    const response = events.find((event) => event.id === id)?.response ?? 'organizer'
    return response === 'organizer' ? details : inviteDetails(response)
  },
  getSeries: async () => null,
  listPeople: async () => details.guests,
  getSettings: async () => DEFAULT_SETTINGS,
  getUpdate: async () => null,
  checkForUpdates: async () => ({ status: 'current', currentVersion: '1.0.0' }),
  listReminders: async () => ({ headsUp: [reminder], alerts: [{ ...reminder, stage: 'alert' }] })
}

// own: other answers for one story. A call with no answer here does nothing and shows in the Actions panel.
export function fakeApi(own: Partial<Api> = {}): Api {
  const all = { ...answers, ...own }
  return new Proxy(all as Api, {
    get: (_, name: string) => {
      if (name in all) return all[name as keyof Api]
      // onDataChanged and the like: they give back a function that stops listening.
      return name.startsWith('on') ? () => () => {} : fn(async () => {}).mockName(name)
    }
  })
}
