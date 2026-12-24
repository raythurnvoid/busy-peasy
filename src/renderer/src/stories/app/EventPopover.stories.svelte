<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import { fakeApi } from '../../../.storybook/fake-api'
  import type { EventDetails } from '../../../../shared/api'
  import EventPopover from '../../components/EventPopover.svelte'
  import { rule } from '../../lib/repeat'
  import { click } from '../click'
  import {
    account,
    allDayEvent,
    anchor,
    calendar,
    details,
    event,
    familyCalendar,
    invite,
    inviteDetails,
    LONG_TEXT,
    manyGuests,
    outlookAccount,
    outlookCalendar,
    ownColor,
    viewOnlyCalendar
  } from '../data'

  // The popover reads the guests, rooms and long text from the app.
  const reads = (own: Partial<EventDetails>) => (): void => {
    window.api = fakeApi({ getEventDetails: async () => ({ ...details, ...own }) })
  }

  /**
   * The details of an event after a click on it, with the buttons to answer, edit, copy or delete
   * it.
   */
  const { Story } = defineMeta({
    title: 'Components/EventPopover',
    component: EventPopover,
    args: {
      event,
      calendar,
      account,
      anchor,
      onclose: fn(),
      onedit: fn(),
      ondelete: fn(),
      oncopy: fn(),
      onrespond: fn()
    },
    parameters: { docs: { story: { height: '600px' } } }
  })
</script>

<Story name="Own event" />
<Story name="Invite" args={{ event: invite }} />
<Story
  name="Answered invite"
  args={{ event: { ...invite, response: 'accepted' } }}
  beforeEach={reads(inviteDetails('accepted'))}
/>
<Story
  name="Repeating event"
  args={{ event: { ...event, seriesRemoteId: 'weekly', ...ownColor } }}
  beforeEach={() => {
    window.api = fakeApi({
      getSeries: async () => ({
        repeat: rule({ freq: 'weekly', days: [4] }),
        first: event.start,
        zone: null
      })
    })
  }}
/>
<Story
  name="Answer a repeating invite"
  args={{ event: { ...invite, seriesRemoteId: 'weekly' } }}
  play={click('Yes')}
/>
<Story name="Canceled event" args={{ event: { ...invite, cancelled: true } }} />
<Story name="View only calendar" args={{ event: invite, calendar: viewOnlyCalendar }} />
<Story name="Outlook event" args={{ calendar: outlookCalendar, account: outlookAccount }} />
<Story
  name="All-day event"
  args={{ event: { ...allDayEvent, joinUrl: null, location: '' }, calendar: familyCalendar }}
  beforeEach={reads({ guests: [] })}
/>
<Story
  name="Over two days, with an alarm"
  args={{
    event: { ...event, end: event.end + 24 * 3600_000, reminders: [{ minutes: 10, alarm: true }] }
  }}
/>
<Story name="Many guests" beforeEach={reads({ guests: manyGuests.slice(0, 12) })} />
<Story
  name="Many guests, open list"
  beforeEach={reads({ guests: manyGuests.slice(0, 12) })}
  play={click(/12 guests/)}
/>
<Story name="Some guests hidden" beforeEach={reads({ guestsOmitted: true })} />
<Story
  name="Rooms"
  beforeEach={reads({
    rooms: [
      { email: 'room1@example.com', name: 'Room 1', response: 'accepted' },
      { email: 'beamer@example.com', response: 'none' }
    ]
  })}
/>
<Story
  name="Long text"
  args={{
    event: {
      ...event,
      title: LONG_TEXT,
      location: LONG_TEXT,
      description: (LONG_TEXT + '. ').repeat(8)
    }
  }}
/>
<Story
  name="Guests not read yet"
  beforeEach={() => {
    window.api = fakeApi({ getEventDetails: async () => null })
  }}
/>
