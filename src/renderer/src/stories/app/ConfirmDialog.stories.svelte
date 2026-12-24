<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import type { AccountQuestion } from '../../../../shared/approval'
  import ConfirmDialog from '../../components/ConfirmDialog.svelte'
  import { account, LONG_EMAIL } from '../data'

  const question: AccountQuestion = {
    id: '1',
    kind: 'remove',
    email: account.email,
    provider: 'google'
  }

  /** Asks before something is lost or saved for good: unsaved changes, an account, a password. */
  const { Story } = defineMeta({
    title: 'Components/ConfirmDialog',
    component: ConfirmDialog,
    args: { onanswer: fn() }
  })
</script>

<Story name="Discard changes" />
<Story name="Discard changes and restart" args={{ restart: true }} />
<!-- These have buttons that work one second after the window has the focus. -->
<Story name="Remove account" args={{ question }} />
<Story
  name="Save password"
  args={{ question: { ...question, kind: 'password', provider: 'outlook' } }}
/>
<Story name="Long address" args={{ question: { ...question, email: LONG_EMAIL } }} />
