<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import { fn } from 'storybook/test'
  import type { ApprovalRequest } from '../../../../shared/approval'
  import AgentApproval from '../../components/AgentApproval.svelte'

  const request: ApprovalRequest = { id: '1', name: 'Test agent', twin: false, trayAccess: 'full' }

  // The buttons work one second after the window has the focus.
  /** Asks the user to allow a new agent or app. It stays open until the user picks an answer. */
  const { Story } = defineMeta({
    title: 'Components/AgentApproval',
    component: AgentApproval,
    args: { request, onanswer: fn() }
  })
</script>

<Story name="New agent" />
<Story
  name="Second agent with the same name"
  args={{ request: { ...request, name: 'Test agent (2)', twin: true, trayAccess: 'read' } }}
/>
<Story name="Agent asks for full access" args={{ request: { ...request, upgrade: true } }} />
<Story
  name="App asks to read events"
  args={{ request: { ...request, name: 'Test app', program: true } }}
/>
<Story
  name="Long name"
  args={{
    request: { ...request, name: 'Test agent with a very long name that does not fit on one line' }
  }}
/>
