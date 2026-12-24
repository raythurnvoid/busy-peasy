<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { amounts, files, rules } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Text', tags: ['!autodocs'] })

  // Palazzo classes that no component has in its markup.
  const markup = files
    .filter(({ name }) => name.endsWith('.svelte'))
    .map(({ text }) => text.split('<style')[0])
    .join()
  const classes = rules.flatMap(({ selector }) => selector.match(/\.pz-[a-z-]+/g) ?? [])
  const unused = [...new Set(classes)].filter((name) => !markup.includes(name.slice(1)))

  const styles = [
    { name: '.pz-fasti', text: 'The period in the top bar. The top bar sets its size.' },
    {
      name: ':is(h1, h2, h3, h4, h5, h6)',
      text: 'Titles. Each component sets its own size, and a few use EB Garamond: see “Dialog box”.'
    },
    { name: '.pz-label', text: 'Short labels on buttons.' },
    { name: '.pz-time', text: 'The hours in the week view.' },
    { name: 'body', text: 'All other text.' }
  ].map((style) => ({
    ...style,
    css: rules
      .filter(({ selector }) => selector === style.name)
      .flatMap(({ values }) => Object.entries(values))
      .filter(([property]) => /^(font-(family|size|weight)|letter-spacing)$/.test(property))
  }))
</script>

<Story name="Text">
  <DesignPage
    title="Text"
    intro="Two fonts. EB Garamond is for reading. Cinzel is for titles and short labels, and it has only capitals."
  >
    <h2>Styles</h2>
    <table>
      <thead>
        <tr><th>Example</th><th>CSS</th><th>Use</th></tr>
      </thead>
      <tbody>
        {#each styles as { name, text, css } (name)}
          <tr>
            <td>
              {#if name === '.pz-fasti'}
                <div class="pz-fasti">
                  <span class="pz-title-rule"></span><span>December 2026</span>
                  <span class="pz-title-rule"></span>
                </div>
              {:else if name === '.pz-label'}
                <span class="pz-label">Week</span>
              {:else if name === '.pz-time'}
                <span class="pz-time">11 AM</span>
              {:else if name === 'body'}
                Lunch with Ada
              {:else}
                <h2>New event</h2>
              {/if}
            </td>
            <td>
              <code>{name}</code>
              {#each css as [property, value] (property)}<br />{property}: {value}{/each}
            </td>
            <td>{text}</td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if unused.length}
      <p>In the CSS, but no component uses them: <code>{unused.join(', ')}</code></p>
    {/if}

    <h2>Sizes in use today</h2>
    <p>There are no names for text sizes. Each component writes its own number.</p>
    <table>
      <thead>
        <tr><th>Size</th><th>Pixels</th><th>Uses</th><th>Example</th><th>Files</th></tr>
      </thead>
      <tbody>
        {#each amounts(/^font(-size)?$/) as { text, size, files } (text)}
          <tr>
            <td><code>{text}</code></td>
            <td>{size}</td>
            <td>{files.length}</td>
            <td class="example" style:font-size={text}>Lunch with Ada</td>
            <td>{[...new Set(files)].join(', ')}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </DesignPage>
</Story>

<style>
  .example {
    white-space: nowrap;
  }
</style>
