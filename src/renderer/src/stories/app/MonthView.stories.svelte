<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import MonthView from '../../components/MonthView.svelte'
  import { monthGridStart } from '../../lib/time'
  import { click } from '../click'
  import { calendars, event, events, newEvent, today } from '../data'

  const busyDay = [
    ...events,
    ...Array.from({ length: 8 }, (_, i) => ({ ...event, id: 100 + i, title: `Call ${i + 1}` }))
  ]

  /** The month view of the main window. */
  const { Story } = defineMeta({
    title: 'Components/MonthView',
    component: MonthView,
    args: {
      start: monthGridStart(today, 1),
      month: today.getMonth(),
      weekends: true,
      events,
      calendars,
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

<Story name="Month" />
<Story name="No weekends" args={{ weekends: false }} />
<Story name="No events" args={{ events: [] }} />
<Story name="Busy day" args={{ events: busyDay }} />
<Story name="Busy day, open list" args={{ events: busyDay }} play={click(/more events/)} />
