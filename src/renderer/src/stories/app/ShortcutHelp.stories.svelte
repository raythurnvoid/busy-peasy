<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import ShortcutHelp from '../../components/ShortcutHelp.svelte'

  /** The list of keys. Opens with the key “?”. */
  const { Story } = defineMeta({
    title: 'Components/ShortcutHelp',
    component: ShortcutHelp,
    args: { onclose: fn() }
  })
</script>

<Story name="Normal" />
