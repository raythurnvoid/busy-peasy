<script module lang="ts">
  import type { ComponentProps } from 'svelte'
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import EventChip from '../../components/EventChip.svelte'
  import { calendar, event, invite, LONG_TEXT, NOW, ownColor } from '../data'

  /** One event in the week and month views. The place around it sets its size. */
  const { Story } = defineMeta({
    title: 'Components/EventChip',
    component: EventChip,
    args: {
      event,
      color: calendar.color,
      now: NOW,
      timeLabel: '11:00 – 12:30',
      onopen: fn(),
      onmenu: fn()
    },
    parameters: { docs: { story: { inline: true, height: 'auto' } } }
  })
</script>

<!-- The grid gives a chip its size: here one day wide, and one hour or one line high. -->
{#snippet template(args: ComponentProps<typeof EventChip>)}
  <div style:width="10rem" style:height={args.compact ? '1.25rem' : '3rem'}>
    <EventChip {...args} />
  </div>
{/snippet}

<Story name="Normal" {template} />
<Story name="Compact" args={{ compact: true }} {template} />
<Story name="Compact with no time" args={{ compact: true, timeLabel: '' }} {template} />
<Story name="Own color" args={{ event: { ...event, ...ownColor } }} {template} />
<Story name="Needs an answer" args={{ event: invite }} {template} />
<Story name="Maybe" args={{ event: { ...invite, response: 'tentative' } }} {template} />
<Story name="Declined" args={{ event: { ...invite, response: 'declined' } }} {template} />
<Story name="Canceled" args={{ event: { ...invite, cancelled: true } }} {template} />
<Story name="Past" args={{ now: event.end }} {template} />
<Story name="Long title" args={{ event: { ...event, title: LONG_TEXT } }} {template} />
<Story name="No title" args={{ event: { ...event, title: '' } }} {template} />
