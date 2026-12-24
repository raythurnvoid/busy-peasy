<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fakeApi } from '../../../.storybook/fake-api'
  import type { Reminder as Row } from '../../../../shared/api'
  import Reminder from '../../Reminder.svelte'
  import { LONG_TEXT, NOW, reminder } from '../data'

  const started: Row = { ...reminder, stage: 'started', start: NOW - 5 * 60_000 }
  const allDay: Row = {
    ...reminder,
    allDay: true,
    start: new Date(2026, 11, 25).getTime(),
    end: new Date(2026, 11, 26).getTime(),
    joinUrl: null
  }
  const five = Array.from({ length: 5 }, (_, i) => ({
    ...reminder,
    eventId: i + 1,
    title: `Call ${i + 1}`
  }))

  // The page reads its kind from the address, like in the app.
  const shows = (kind: 'alert' | 'heads-up', rows: Row[]) => () => {
    history.replaceState(null, '', `#reminder=${kind}`)
    window.api = fakeApi({ listReminders: async () => ({ headsUp: rows, alerts: rows }) })
  }

  /**
   * The small window for reminders: a notification, or an alarm that rings until the user answers.
   */
  const { Story } = defineMeta({ title: 'Pages/Reminder', component: Reminder })
</script>

<!-- The app makes the window as high as its rows: see SIZES in main/reminders.ts. -->
{#snippet small()}<div style="width: 360px; height: 80px"><Reminder /></div>{/snippet}
{#snippet smallFull()}<div style="width: 360px; height: 232px"><Reminder /></div>{/snippet}
{#snippet alarm()}<div style="width: 520px; height: 216px"><Reminder /></div>{/snippet}
{#snippet alarmFull()}<div style="width: 520px; height: 504px"><Reminder /></div>{/snippet}

<Story name="Notification" beforeEach={shows('heads-up', [reminder])} template={small} />
<Story name="Five notifications" beforeEach={shows('heads-up', five)} template={smallFull} />
<Story
  name="Notification with a long title"
  beforeEach={shows('heads-up', [{ ...reminder, title: LONG_TEXT }])}
  template={small}
/>
<Story name="Alarm" beforeEach={shows('alert', [reminder])} template={alarm} />
<Story name="Alarm for a started event" beforeEach={shows('alert', [started])} template={alarm} />
<Story name="Alarm for an all-day event" beforeEach={shows('alert', [allDay])} template={alarm} />
<Story
  name="Five alarms, not synced"
  beforeEach={shows(
    'alert',
    five.map((row) => ({ ...row, stale: ['anna@example.com'] }))
  )}
  template={alarmFull}
/>
