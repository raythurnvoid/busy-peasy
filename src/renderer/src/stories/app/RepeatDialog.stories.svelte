<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import RepeatDialog from '../../components/RepeatDialog.svelte'
  import { rule } from '../../lib/repeat'

  /** Sets a custom repeat rule, such as every two weeks. Opens over EventDialog. */
  const { Story } = defineMeta({
    title: 'Components/RepeatDialog',
    component: RepeatDialog,
    args: { repeat: null, date: '2026-12-24', weekStart: 1, onanswer: fn() }
  })
</script>

<Story name="New rule" />
<Story
  name="Two days a week"
  args={{ repeat: rule({ freq: 'weekly', days: [1, 4], interval: 2 }) }}
/>
<Story
  name="Monthly"
  args={{ repeat: rule({ freq: 'monthly', monthly: 'last' }), date: '2026-12-31' }}
/>
<Story name="Ends on a date" args={{ repeat: rule({ freq: 'daily', until: '2027-01-31' }) }} />
<Story name="Ends after some events" args={{ repeat: rule({ freq: 'yearly', count: 5 }) }} />
<Story
  name="Wrong number"
  play={async ({ canvas, userEvent }) => {
    await userEvent.clear(canvas.getByRole('spinbutton', { name: 'Weeks to repeat' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Done' }))
  }}
/>
