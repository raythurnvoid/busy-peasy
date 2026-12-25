<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import { allDayTimes } from '../../lib/time'
  import { rule } from '../../lib/repeat'
  import EventDialog from '../../components/EventDialog.svelte'
  import { click } from '../click'
  import {
    accounts,
    calendar,
    details,
    event,
    familyCalendar,
    input,
    LONG_TEXT,
    newInput,
    outlookCalendar,
    viewOnlyCalendar
  } from '../data'

  const edit = { editing: true, initial: input, details, joinUrl: event.joinUrl }
  const series = { repeat: rule({ freq: 'weekly', days: [4] }), first: event.start, zone: null }

  /**
   * The full form to make or edit an event. For a new event with only a title and a time, see
   * QuickCreate.
   */
  const { Story } = defineMeta({
    title: 'Components/EventDialog',
    component: EventDialog,
    args: {
      initial: newInput,
      calendars: [calendar, familyCalendar, outlookCalendar],
      accounts,
      editing: false,
      defaultReminders: () => [{ minutes: 10, alarm: false }],
      onsave: fn(async () => {}),
      onclose: fn()
    }
  })
</script>

<Story name="New event" />
<Story
  name="New all-day event"
  args={{ initial: { ...newInput, ...allDayTimes('2026-12-24', '2026-12-27') } }}
/>
<Story name="New event with a video call" play={click('Add Google Meet video conferencing')} />
<Story name="Edit event" args={edit} />
<Story
  name="Guests can change the event"
  args={{ ...edit, details: { ...details, guestsCanModify: true } }}
/>
<Story
  name="Sign in to see all colors"
  args={{ ...edit, calendars: [{ ...calendar, labelsRead: false }] }}
/>
<Story
  name="Outlook event"
  args={{
    ...edit,
    initial: { ...input, calendarId: 4 },
    joinUrl: 'https://example.com/teams.microsoft.com/1'
  }}
/>
<Story name="Repeating event" args={{ ...edit, recurring: true, series }} />
<Story name="Repeat rule did not load" args={{ ...edit, recurring: true, series: null }} />
<Story
  name="Repeat rule we cannot read"
  args={{ ...edit, recurring: true, series: { ...series, repeat: null } }}
/>
<Story
  name="Invite with a fixed time"
  args={{ ...edit, recurring: true, organizer: false, timesLocked: true }}
/>
<Story
  name="View only calendar"
  args={{
    ...edit,
    viewOnly: true,
    initial: { ...input, calendarId: 3 },
    calendars: [viewOnlyCalendar]
  }}
/>
<Story name="Other time zone" args={{ ...edit, details: { ...details, timeZone: 'Asia/Tokyo' } }} />
<Story
  name="Two time zones"
  args={{
    ...edit,
    details: { ...details, timeZone: 'Asia/Tokyo', endTimeZone: 'America/New_York' }
  }}
/>
<Story
  name="Long text"
  args={{
    ...edit,
    initial: {
      ...input,
      title: LONG_TEXT,
      location: LONG_TEXT,
      description: (LONG_TEXT + '. ').repeat(8)
    }
  }}
/>
<Story
  name="Save fails"
  args={{
    onsave: async () => {
      throw new Error('The calendar did not answer. Try again.')
    }
  }}
  play={click('Save')}
/>
<Story
  name="End before start"
  args={{ initial: { ...newInput, end: newInput.start } }}
  play={click('Save')}
/>
<Story
  name="Wrong date, time and reminder"
  play={async ({ canvas, userEvent }) => {
    for (const name of ['Start date', 'End time', 'Reminder 1 time'])
      await userEvent.clear(canvas.getByLabelText(name))
    await click('Save')({ canvas, userEvent })
  }}
/>
<Story name="Saving" args={{ onsave: () => new Promise(() => {}) }} play={click('Save')} />
<Story
  name="Close with unsaved changes"
  play={async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole('textbox', { name: 'Title' }), 'Design review')
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }))
  }}
/>
