<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { rules, styleOf } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Dialog box', tags: ['!autodocs'] })

  const dialogs = rules.filter(({ selector, values }) => selector === 'dialog' && values.width)
  const titleOf = (file: string): Record<string, string> | undefined =>
    rules.find((rule) => rule.file === file && rule.selector === 'h2')?.values

  let modal: HTMLDialogElement
</script>

{#snippet content(id: string)}
  <h2 {id}>Delete this event?</h2>
  <p>Example text. Guests get an email.</p>
  <div class="dialog-actions">
    <button class="pill-btn" onclick={() => modal.close()}>Cancel</button>
    <button class="filled-btn" onclick={() => modal.close()}>Delete</button>
  </div>
{/snippet}

<Story name="Dialog box">
  <DesignPage
    title="Dialog box"
    intro="The browser's own dialog element with the class .pz-panel. The shadow and the dark page behind it come from app.css. The size and the space inside come from each component."
  >
    <div class="example">
      <dialog class="pz-panel" open style={styleOf(dialogs[0])} aria-labelledby="open">
        {@render content('open')}
      </dialog>
    </div>
    <button class="pill-btn" onclick={() => modal.showModal()}>Show over the page</button>
    <dialog class="pz-panel" bind:this={modal} style={styleOf(dialogs[0])} aria-labelledby="modal">
      {@render content('modal')}
    </dialog>

    <h2>All dialog boxes</h2>
    <table>
      <thead>
        <tr>
          <th>File</th><th>Width</th><th>Padding</th><th>Title font</th><th>Title size</th>
          <th>Title weight</th>
        </tr>
      </thead>
      <tbody>
        {#each dialogs as { file, values } (file)}
          <tr>
            <td>{file}</td>
            <td><code>{values.width}</code></td>
            <td><code>{values.padding}</code></td>
            <!-- Titles are Cinzel (palazzo-core.css) if the component does not say something else. -->
            <td>{titleOf(file)?.['font-family'] ? 'EB Garamond' : 'Cinzel'}</td>
            <td><code>{titleOf(file)?.['font-size']}</code></td>
            <td><code>{titleOf(file)?.['font-weight']}</code></td>
          </tr>
        {/each}
      </tbody>
    </table>
  </DesignPage>
</Story>

<style>
  .example {
    margin: 1.5rem 0;
  }

  .example dialog {
    position: static;
    margin: 0;
  }
</style>
