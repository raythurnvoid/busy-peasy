<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import SendUpdates from '../../components/SendUpdates.svelte'

  /** Asks before guests get an email about a new, changed or deleted event. */
  const { Story } = defineMeta({
    title: 'Components/SendUpdates',
    component: SendUpdates,
    args: { provider: 'google', onanswer: fn() }
  })
</script>

<!-- The other texts: pick another kind in Controls. -->
<Story name="Google, moved event" />
<Story name="Google, removed guests" args={{ kind: 'cancel' }} />
<Story name="Outlook, moved event" args={{ provider: 'outlook' }} />
<Story name="Outlook, new guests" args={{ provider: 'outlook', kind: 'invite' }} />
