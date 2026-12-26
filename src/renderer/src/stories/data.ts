import type {
  Account,
  Calendar,
  CalendarEvent,
  EventDetails,
  EventInput,
  Guest,
  Reminder,
  Times
} from '../../../shared/api'
import { GOOGLE_COLOR_LIST, OUTLOOK_COLORS } from '../../../shared/colors'
import { MAX_GUESTS } from '../../../shared/events'
import { allDayTimes } from '../lib/time'

// All made-up data of the stories, in one place. No real people, only example.com.

// Thursday, 24 December 2026, 10:20. The clock of every story starts here (.storybook/fake-api.ts).
export const NOW = new Date(2026, 11, 24, 10, 20).getTime()
export const today = new Date(2026, 11, 24)
export const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 11, 21 + i))

export const LONG_TEXT =
  'Planning for the next quarter with the design, sales and support teams, and a short look back at this year'

export const LONG_EMAIL = 'anna.berg.with.a.very.long.address.for.this.box@work.example.com'

// hour: 9.5 is 9:30.
const at = (day: number, hour: number): number =>
  new Date(2026, 11, day).getTime() + hour * 3600_000

export const account: Account = {
  id: 1,
  provider: 'google',
  email: 'anna@example.com',
  status: 'ok',
  lastSyncAt: NOW - 60_000,
  lastError: null
}
export const outlookAccount: Account = {
  ...account,
  id: 2,
  provider: 'outlook',
  email: 'anna.berg@work.example.com'
}
export const accounts = [account, outlookAccount]

export const calendar: Calendar = {
  id: 1,
  accountId: 1,
  name: 'Anna Berg',
  color: '#039BE5',
  canEdit: true,
  visible: true,
  isPrimary: true,
  defaultReminders: [10],
  conference: 'meet',
  timeZone: null,
  windowStart: Date.UTC(2026, 9, 1),
  windowEnd: Date.UTC(2027, 11, 1),
  colors: GOOGLE_COLOR_LIST.map(([key, name, color]) => ({ key, name, color })),
  labelsRead: true
}
export const familyCalendar: Calendar = {
  ...calendar,
  id: 2,
  name: 'Family',
  color: '#33B679',
  isPrimary: false
}
export const viewOnlyCalendar: Calendar = {
  ...calendar,
  id: 3,
  name: 'Public holidays',
  color: '#8E24AA',
  canEdit: false,
  isPrimary: false,
  colors: []
}
export const outlookCalendar: Calendar = {
  ...calendar,
  id: 4,
  accountId: 2,
  name: 'Calendar',
  color: '#3F51B5',
  conference: 'teams',
  colors: Object.values(OUTLOOK_COLORS).map((color, i) => ({
    key: `Category ${i + 1}`,
    name: `Category ${i + 1}`,
    color
  }))
}
export const calendars = [calendar, familyCalendar, viewOnlyCalendar, outlookCalendar]

// The user's own event with guests.
export const event: CalendarEvent = {
  id: 1,
  target: { key: 'story', version: null, time: '', consent: '' },
  calendarId: 1,
  title: 'Design review',
  start: at(24, 11),
  end: at(24, 12.5),
  allDay: false,
  startDate: null,
  endDate: null,
  location: 'Room 1',
  joinUrl: 'https://meet.example.com/abc',
  description: 'Bring the new sketches.\nNotes: https://example.com/notes',
  showAs: 'busy',
  response: 'organizer',
  isOrganizer: true,
  guestsCanModify: false,
  attendeeCount: 4,
  seriesRemoteId: null,
  cancelled: false,
  reminders: [{ minutes: 10, alarm: false }],
  color: null,
  colorKey: null
}
// Someone else's event.
export const invite: CalendarEvent = {
  ...event,
  id: 2,
  title: 'Team lunch',
  start: at(24, 13),
  end: at(24, 14),
  response: 'none',
  isOrganizer: false
}
export const allDayEvent: CalendarEvent = {
  ...event,
  id: 3,
  title: 'Winter fair',
  ...allDayTimes('2026-12-24', '2026-12-27'),
  calendarId: 2,
  attendeeCount: 0,
  // 15 hours before midnight: the day before at 9:00.
  reminders: [{ minutes: 900, alarm: false }]
}
export const ownColor = { color: '#8E24AA', colorKey: '3' }

// In the order the app reads them: by start.
export const events: CalendarEvent[] = (
  [
    event,
    invite,
    allDayEvent,
    {
      ...allDayEvent,
      id: 4,
      title: 'Christmas Day',
      ...allDayTimes('2026-12-25', '2026-12-26'),
      calendarId: 3
    },
    {
      ...event,
      id: 5,
      title: 'Weekly plan',
      start: at(21, 9),
      end: at(21, 10),
      seriesRemoteId: 'weekly'
    },
    {
      ...event,
      id: 6,
      title: 'Dentist',
      start: at(22, 15),
      end: at(22, 16),
      calendarId: 2,
      attendeeCount: 0,
      joinUrl: null,
      location: ''
    },
    { ...invite, id: 7, title: 'Budget', start: at(23, 10), end: at(23, 11), response: 'declined' },
    {
      ...invite,
      id: 8,
      title: 'Sales call',
      start: at(23, 10.5),
      end: at(23, 12),
      response: 'accepted',
      calendarId: 4
    },
    {
      ...invite,
      id: 9,
      title: 'Yoga',
      start: at(24, 13.5),
      end: at(24, 14.5),
      response: 'tentative',
      calendarId: 2
    },
    { ...event, id: 10, title: LONG_TEXT, start: at(22, 11), end: at(22, 12), ...ownColor },
    {
      ...invite,
      id: 11,
      title: 'Office tour',
      start: at(23, 14),
      end: at(23, 15),
      cancelled: true
    },
    {
      ...event,
      id: 12,
      title: 'Call home',
      start: at(24, 9),
      end: at(24, 9.5),
      calendarId: 2,
      attendeeCount: 0
    },
    {
      ...event,
      id: 13,
      title: 'Movie night',
      start: at(26, 19),
      end: at(26, 21.5),
      calendarId: 2,
      attendeeCount: 0,
      ...ownColor
    }
  ] satisfies CalendarEvent[]
).sort((a, b) => a.start - b.start)

// The box that shows while a drag makes a new event.
export const newEvent = (times: Times): CalendarEvent => ({
  ...event,
  ...times,
  id: -1,
  title: '',
  attendeeCount: 0
})

export const manyGuests: Guest[] = Array.from({ length: MAX_GUESTS }, (_, i) => ({
  email: `guest${i + 1}@example.com`,
  response: (['accepted', 'none', 'declined', 'tentative'] as const)[i % 4]
}))

export const details: EventDetails = {
  guests: [
    {
      email: 'anna@example.com',
      name: 'Anna Berg',
      response: 'accepted',
      organizer: true,
      self: true
    },
    { email: 'ben@example.com', name: 'Ben Hill', response: 'accepted' },
    { email: 'carla@example.com', name: 'Carla Stone', response: 'tentative' },
    { email: 'dan@example.com', response: 'none', optional: true }
  ],
  rooms: [],
  guestsOmitted: false,
  body: null,
  webLink: 'https://calendar.example.com/event/1',
  guestsCanModify: false,
  guestsCanInviteOthers: true,
  guestsCanSeeOtherGuests: true,
  timeZone: null,
  endTimeZone: null
}

// The same guests in an invite: Ben Hill is the organizer, and this is the user's answer.
export const inviteDetails = (response: Guest['response']): EventDetails => {
  const [user, ben, ...others] = details.guests
  return {
    ...details,
    guests: [{ ...ben, organizer: true }, { ...user, organizer: undefined, response }, ...others]
  }
}

// What the two event forms start with.
export const input: EventInput = {
  calendarId: 1,
  title: 'Design review',
  start: event.start,
  end: event.end,
  allDay: false,
  startDate: null,
  endDate: null,
  location: 'Room 1',
  description: 'Bring the new sketches.'
}
export const newInput: EventInput = { ...input, title: '', location: '', description: '' }

export const reminder: Reminder = {
  eventId: 1,
  title: 'Design review',
  start: NOW + 10 * 60_000,
  end: NOW + 70 * 60_000,
  allDay: false,
  last: NOW + 70 * 60_000,
  next: null,
  location: 'Room 1',
  joinUrl: 'https://meet.example.com/abc',
  stale: [],
  stage: 'heads-up',
  fireAt: NOW
}

// Where a popover or menu opens, as if a small box near the top left was clicked.
export const anchor = new DOMRect(40, 40, 120, 24)
