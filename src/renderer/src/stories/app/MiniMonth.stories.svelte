<script module lang="ts">
  import type { ComponentProps } from 'svelte'
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import MiniMonth from '../../components/MiniMonth.svelte'
  import { today } from '../data'

  /** The small month in the sidebar. A click on a day shows it in the calendar. */
  const { Story } = defineMeta({
    title: 'Components/MiniMonth',
    component: MiniMonth,
    args: { selected: today, weekStart: 1, onpick: fn() }
  })
</script>

<!-- As wide as in the sidebar. -->
{#snippet template(args: ComponentProps<typeof MiniMonth>)}
  <div style="width: 14rem"><MiniMonth {...args} /></div>
{/snippet}

<Story name="Today is selected" {template} />
<Story name="Another day is selected" args={{ selected: new Date(2026, 11, 8) }} {template} />
<Story name="Week starts on Sunday" args={{ weekStart: 0 }} {template} />
