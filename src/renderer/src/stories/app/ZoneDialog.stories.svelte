<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import ZoneDialog from '../../components/ZoneDialog.svelte'
  import { event } from '../data'

  /**
   * Sets the time zone of an event, or one for the start and one for the end. Opens over
   * EventDialog.
   */
  const { Story } = defineMeta({
    title: 'Components/ZoneDialog',
    component: ZoneDialog,
    args: {
      startZone: 'Europe/Lisbon',
      endZone: 'Europe/Lisbon',
      at: event.start,
      endAt: event.end,
      city: true,
      onanswer: fn()
    }
  })
</script>

<Story name="One time zone" />
<Story name="Two time zones" args={{ endZone: 'Asia/Tokyo' }} />
<Story name="Outlook event" args={{ city: false }} />
