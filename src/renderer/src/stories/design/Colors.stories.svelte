<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { files, rules } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Colors', tags: ['!autodocs'] })

  const groups = [
    {
      file: 'palazzo-core.css',
      title: 'Palazzo colors',
      text: 'The base: stone, ink, orange and the button states. Copied from Only Whispers.'
    },
    {
      file: 'palazzo-busy-peasy.css',
      title: 'App names',
      text: 'The names our components use. They point at the Palazzo colors, so with “same” the color can still be another one in dark.'
    }
  ]

  const root = rules.filter((rule) => rule.selector === ':root')
  const dark = Object.assign(
    {},
    ...root.filter(({ media }) => media.includes('dark')).map(({ values }) => values)
  )

  const tokens = root
    .filter(({ media }) => !media)
    .flatMap(({ file, values }) =>
      Object.entries(values)
        .filter(([name]) => name.startsWith('--'))
        .map(([name, light]) => ({
          file,
          name,
          light,
          dark: dark[name] ?? 'same',
          uses: files.reduce((sum, { text }) => sum + text.split(`var(${name})`).length - 1, 0)
        }))
    )

  // Colors written as a number in a rule, not as a name.
  const fixed = rules.flatMap(({ file, selector, values }) =>
    selector === ':root'
      ? []
      : Object.values(values).flatMap((value) =>
          (value.match(/#[\da-f]{3,8}\b|rgb\(.*?\)/gi) ?? []).map((color) => ({
            file,
            selector,
            color
          }))
        )
  )

  const isColor = (name: string): boolean =>
    CSS.supports('color', getComputedStyle(document.documentElement).getPropertyValue(name))
</script>

{#snippet values(token: (typeof tokens)[number])}
  <td><code>{token.name}</code></td>
  <td><code>{token.light}</code></td>
  <td><code>{token.dark}</code></td>
  <td>{token.uses}</td>
{/snippet}

{#snippet head()}
  <thead>
    <tr><th>Now</th><th>Name</th><th>Light</th><th>Dark</th><th>Uses</th></tr>
  </thead>
{/snippet}

<Story name="Colors">
  <DesignPage
    title="Colors"
    intro="Almost every color comes from a name. Change the value in the CSS file and it changes here. “Now” shows the theme you picked in the toolbar. “Uses” counts the places in our CSS and components."
  >
    {#each groups as group (group.file)}
      <h2>{group.title}</h2>
      <p>{group.text} File: <code>styles/{group.file}</code></p>
      <table>
        {@render head()}
        <tbody>
          {#each tokens.filter((t) => t.file === group.file && isColor(t.name)) as token (token.name)}
            <tr>
              <td><div class="color" style:background="var({token.name})"></div></td>
              {@render values(token)}
            </tr>
          {/each}
        </tbody>
      </table>
    {/each}

    <h2>Colors with no name</h2>
    <table>
      <thead>
        <tr><th>Color</th><th>Value</th><th>File</th><th>Rule</th></tr>
      </thead>
      <tbody>
        {#each fixed as { file, selector, color }, i (i)}
          <tr>
            <td><div class="color" style:background={color}></div></td>
            <td><code>{color}</code></td>
            <td>{file}</td>
            <td><code>{selector}</code></td>
          </tr>
        {/each}
      </tbody>
    </table>

    <h2>Not colors</h2>
    <table>
      {@render head()}
      <tbody>
        {#each tokens.filter((t) => !isColor(t.name)) as token (token.name)}
          <tr>
            <td>
              {#if token.name.startsWith('--font')}
                <span class="sample" style:font-family="var({token.name})">Aa 24</span>
              {:else if token.name === '--marble'}
                <div class="color pz-marble"></div>
              {:else if token.name === '--shadow-float'}
                <div class="color" style="box-shadow: var(--shadow-float)"></div>
              {:else}
                <div class="color" style="border-radius: var(--radius)"></div>
              {/if}
            </td>
            {@render values(token)}
          </tr>
        {/each}
      </tbody>
    </table>
  </DesignPage>
</Story>

<style>
  .color {
    width: 6rem;
    height: 2.5rem;
    border: 1px solid var(--line);
  }

  .sample {
    font-size: 1.25rem;
    white-space: nowrap;
  }
</style>
