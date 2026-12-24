<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import GoToDate from '../../components/GoToDate.svelte'
  import { today } from '../data'

  /** Jumps to another date in the same view. Opens with the key G. */
  const { Story } = defineMeta({
    title: 'Components/GoToDate',
    component: GoToDate,
    args: { initial: today, ongo: fn(), onclose: fn() }
  })
</script>

<!-- For a wrong date, the browser shows its own message after a click on Go. -->
<Story name="Normal" />
