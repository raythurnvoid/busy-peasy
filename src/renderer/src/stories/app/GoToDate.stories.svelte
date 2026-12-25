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

<Story name="Normal" />
<Story
  name="Wrong date"
  play={async ({ canvas, userEvent }) => {
    await userEvent.clear(canvas.getByLabelText('Date'))
    await userEvent.type(canvas.getByLabelText('Date'), '2/31/2026{Enter}')
  }}
/>
