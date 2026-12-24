<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { amounts, SPACING } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Spacing', tags: ['!autodocs'] })
</script>

<Story name="Spacing">
  <DesignPage
    title="Spacing"
    intro="There are no names for spacing. These are all the lengths our CSS uses today for padding, margin and gap. A minus moves a box over its neighbor."
  >
    <table>
      <thead>
        <tr><th>Length</th><th>Pixels</th><th>Uses</th><th>Size</th><th>Files</th></tr>
      </thead>
      <tbody>
        {#each amounts(SPACING) as { text, size, files } (text)}
          <tr>
            <td><code>{text}</code></td>
            <td>{size}</td>
            <td>{files.length}</td>
            <td><div class="bar" style:width="{Math.abs(size)}px"></div></td>
            <td>{[...new Set(files)].join(', ')}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </DesignPage>
</Story>

<style>
  .bar {
    height: 1rem;
    background: var(--accent);
  }
</style>
