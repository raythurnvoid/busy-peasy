<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { files } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Icons', tags: ['!autodocs'] })

  // Every icon in the components. The same drawing shows once.
  const icons: Record<string, { box: string; line: boolean; files: string[] }> = {}
  for (const { name, text } of files) {
    const add = (drawing: string, box = '0 0 24 24'): void => {
      const icon = { box, line: text.includes('stroke: currentColor'), files: [] }
      ;(icons[drawing.replace(/\s+/g, ' ').trim()] ??= icon).files.push(name)
    }
    for (const [, box, drawing] of text.matchAll(/<svg[^>]*viewBox="([^"]+)"[^>]*>(.*?)<\/svg/gs)) {
      // An {#if} picks one of many drawings.
      for (const part of drawing.split(/\{[#:/][^}]*\}/)) {
        if (part.trim() && !part.includes('{')) add(part, box)
      }
    }
    for (const [, d] of text.matchAll(/'(M[\d.]+ [^']+z)'/g)) add(`<path d="${d}" />`)
  }
</script>

<Story name="Icons">
  <DesignPage
    title="Icons"
    intro="Each component has its icons in its own markup. This page finds them there. A number shows how often the same drawing is copied."
  >
    <ul>
      {#each Object.entries(icons) as [drawing, { box, line, files }] (drawing)}
        <li>
          <svg viewBox={box} class:line aria-hidden="true">
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- our own source code -->
            {@html drawing}
          </svg>
          {[...new Set(files)].join(', ')}
          {#if files.length > 1}({files.length}){/if}
        </li>
      {/each}
    </ul>

    <h2>Ornaments</h2>
    <p>
      Only for the frame of the window, never inside a card, a row, a button or a menu. Each one is
      an SVG file, painted in <code>--ornament</code>.
    </p>
    <div class="frame pz-shell">
      <div class="pz-column">
        <div class="pz-ornament pz-column-capital"></div>
        <div class="pz-ornament pz-column-shaft"></div>
        <div class="pz-ornament pz-column-base"></div>
      </div>
      <p><code>.pz-shell</code>: the marble of the window</p>
      <div class="pz-ornament pz-moulding"></div>
      <p><code>.pz-moulding</code>: under the top bar and in the sidebar</p>
      <p><code>.pz-column</code>: between the sidebar and the calendar</p>
    </div>
  </DesignPage>
</Story>

<style>
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
    gap: 1.5rem;
    margin: 2rem 0 0;
    padding: 0;
    list-style: none;
  }

  .frame {
    position: relative;
    max-width: 32rem;
    padding: 1rem 3rem 1rem 1rem;
  }

  svg {
    display: block;
    width: 1.5rem;
    height: 1.5rem;
    margin-bottom: 0.5rem;
    fill: currentColor;
  }

  .line {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }
</style>
