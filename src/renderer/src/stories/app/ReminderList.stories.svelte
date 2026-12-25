<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { MAX_REMINDERS } from '../../../../shared/reminders'
  import ReminderList from '../../components/ReminderList.svelte'

  const reminders = [
    { minutes: 10, alarm: false },
    { minutes: 120, alarm: true }
  ]
  const allDay = [
    // At 09:00 one day before, and at 09:00 on the same day.
    { minutes: 900, alarm: false },
    { minutes: -540, alarm: false }
  ]

  /**
   * Edits the reminders of an event, in EventDialog. In Settings it edits what new events start
   * with.
   */
  const { Story } = defineMeta({
    title: 'Components/ReminderList',
    component: ReminderList,
    args: { reminders, label: 'Reminders' }
  })
</script>

<Story name="Timed event" />
<Story name="All-day event" args={{ reminders: allDay, allDay: true }} />
<Story name="No reminders" args={{ reminders: [] }} />
<Story
  name="Full list, 20 reminders"
  args={{ reminders: Array(MAX_REMINDERS).fill(reminders[0]) }}
/>
<Story
  name="Wrong number"
  play={async ({ canvas, userEvent }) => {
    const field = canvas.getByLabelText<HTMLInputElement>('Reminder 1 time')
    await userEvent.clear(field)
    // Like Save of the form around the list.
    field.checkValidity()
  }}
/>
<Story
  name="In Settings"
  args={{ settings: true, label: 'Meetings', hint: 'Timed events with guests or a video link' }}
/>
<Story
  name="In Settings, all-day event"
  args={{ reminders: allDay, allDay: true, settings: true, label: 'All-day events' }}
/>
