<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import ScheduleList from '../../components/ScheduleList.svelte'
  import { scheduleDays } from '../../lib/layout'
  import { calendars, event, events, today } from '../data'

  /** A list of days with their events. The schedule view and the search results use it. */
  const { Story } = defineMeta({
    title: 'Components/ScheduleList',
    component: ScheduleList,
    args: {
      days: scheduleDays(events, null),
      calendars,
      years: false,
      onopen: fn(),
      onmenu: fn(),
      onday: fn()
    }
  })
</script>

<Story name="Schedule" />
<Story name="Search results" args={{ years: true }} />
<Story name="Today with no events" args={{ days: [{ day: today, events: [] }] }} />
<Story
  name="Event over two days"
  args={{ days: scheduleDays([{ ...event, end: event.end + 24 * 3600_000 }], null) }}
/>
<Story name="Notes around the list" args={{ days: scheduleDays(events.slice(0, 2), null) }}>
  {#snippet template(args)}
    <ScheduleList {...args}>
      {#snippet top()}<p>A note above the days.</p>{/snippet}
      <p>A note below the days.</p>
    </ScheduleList>
  {/snippet}
</Story>
