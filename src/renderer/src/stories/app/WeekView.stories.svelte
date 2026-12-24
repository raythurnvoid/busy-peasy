<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import WeekView from '../../components/WeekView.svelte'
  import { click } from '../click'
  import { allDayEvent, calendars, events, newEvent, today, week } from '../data'

  const manyAllDay = [
    ...events,
    ...Array.from({ length: 4 }, (_, i) => ({
      ...allDayEvent,
      id: 100 + i,
      title: `Trip ${i + 1}`
    }))
  ]

  /** The week view of the main window. With one day it is the day view. */
  const { Story } = defineMeta({
    title: 'Components/WeekView',
    component: WeekView,
    args: {
      days: week,
      events,
      calendars,
      secondary: null,
      canDrag: () => true,
      newEvent,
      onopen: fn(),
      onmenu: fn(),
      oncreate: fn(),
      onmove: fn(),
      onday: fn()
    },
    parameters: { docs: { story: { height: '700px' } } }
  })
</script>

<Story name="Week" />
<Story name="Day" args={{ days: [today] }} />
<Story name="Day in a long event" args={{ days: [new Date(2026, 11, 25)] }} />
<Story name="No weekends" args={{ days: week.slice(0, 5) }} />
<Story name="No events" args={{ events: [] }} />
<Story name="Second time zone" args={{ secondary: { zone: 'Asia/Tokyo', label: 'Tokyo' } }} />
<Story name="Many all-day events" args={{ events: manyAllDay }} />
<Story
  name="Many all-day events, open"
  args={{ events: manyAllDay }}
  play={click('Expand all-day section')}
/>
