<script module lang="ts">
  import { defineMeta } from '@storybook/svelte-vite'
  import DesignPage from './DesignPage.svelte'
  import { rules, styleOf } from './css-values'

  const { Story } = defineMeta({ title: 'Design/Fields', tags: ['!autodocs'] })

  const fields = rules
    .filter(
      ({ selector, values }) =>
        /\b(input|select|textarea)\b/.test(selector) && (values.border ?? '0') !== '0'
    )
    .map((rule) => {
      const tag = rule.selector.includes('input') ? 'input' : 'select'
      const parts = rule.selector.split(', ').filter((part) => part.endsWith(tag))
      // A component can write the width or the space of the same field in another rule.
      const all = rules.filter(
        ({ file, selector }) =>
          file === rule.file && selector.split(', ').some((part) => parts.includes(part))
      )
      return { ...rule, tag, values: Object.assign({}, ...all.map(({ values }) => values)) }
    })
  const states = ['', 'input:disabled', "input[aria-invalid='true']"]
</script>

<Story name="Fields">
  <DesignPage
    title="Fields"
    intro="There is no shared class for a field. Each component writes its own CSS. This page takes the CSS out of each file and puts it on an example. Fields with no border are not here: the titles in QuickCreate and EventDialog, and the search in App."
  >
    <table>
      <thead>
        <tr>
          <th>File</th><th>Normal</th><th>Disabled</th><th>Wrong value</th><th>Height</th>
          <th>Padding</th><th>Background</th>
        </tr>
      </thead>
      <tbody>
        {#each fields as rule (rule.file + rule.selector)}
          <tr>
            <td>{rule.file}<br /><code>{rule.selector}</code></td>
            {#each states as state (state)}
              {@const own = rules.filter((r) => r.file === rule.file && r.selector === state)}
              {@const style = [rule, ...own].map(styleOf).join(';')}
              {@const disabled = state === 'input:disabled'}
              <td>
                {#if rule.tag === 'input'}
                  <input {style} value="Lunch" aria-label={rule.file} {disabled} />
                {:else}
                  <select {style} aria-label={rule.file} {disabled}>
                    <option>Lunch</option>
                  </select>
                {/if}
              </td>
            {/each}
            <td><code>{rule.values.height ?? 'not set'}</code></td>
            <td>
              <code>{rule.values.padding ?? rule.values['padding-inline'] ?? 'not set'}</code>
            </td>
            <td><code>{rule.values.background ?? 'not set'}</code></td>
          </tr>
        {/each}
      </tbody>
    </table>

    <h2>Checkbox and radio button</h2>
    <p>The browser draws them. <code>accent-color</code> in app.css makes them orange.</p>
    <table>
      <thead>
        <tr><th>Kind</th><th>Off</th><th>On</th><th>Off, disabled</th><th>On, disabled</th></tr>
      </thead>
      <tbody>
        {#each ['checkbox', 'radio'] as type (type)}
          <tr>
            <td>{type}</td>
            <td><input {type} aria-label="Off" /></td>
            <td><input {type} aria-label="On" checked /></td>
            <td><input {type} aria-label="Off, disabled" disabled /></td>
            <td><input {type} aria-label="On, disabled" checked disabled /></td>
          </tr>
        {/each}
      </tbody>
    </table>
  </DesignPage>
</Story>
