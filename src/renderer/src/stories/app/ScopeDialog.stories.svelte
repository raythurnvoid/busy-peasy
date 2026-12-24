<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import ScopeDialog from '../../components/ScopeDialog.svelte'

  /**
   * Asks which events of a repeating event to change: this one, this and the next ones, or all.
   */
  const { Story } = defineMeta({
    title: 'Components/ScopeDialog',
    component: ScopeDialog,
    args: { kind: 'edit', choices: ['event', 'following', 'series'], onanswer: fn() }
  })
</script>

<Story name="Edit" />
<Story name="Edit with guests" args={{ guests: true }} />
<Story name="Delete" args={{ kind: 'delete' }} />
<Story name="Two choices" args={{ choices: ['event', 'series'] }} />
