// The design pages read the app's own source as text, so they always show what the code says today.
const source = import.meta.glob<string>(['../../**/*.{svelte,css}', '!../**'], {
  query: '?raw',
  import: 'default',
  eager: true
})

export const files = Object.entries(source).map(([path, text]) => ({
  name: path.split('/').at(-1)!,
  text
}))

type Rule = { file: string; media: string; selector: string; values: Record<string, string> }

// Every CSS rule, with the @media line when the rule is the first one in it.
export const rules: Rule[] = files.flatMap(({ name, text }) => {
  const css = name.endsWith('.css') ? text : (text.split(/<style.*?>/)[1] ?? '')
  const found = css
    .replace(/\/\*.*?\*\//gs, '')
    .replace(/\s+/g, ' ')
    .replace(/:global\(([^)]*(?:\([^)]*\))?[^)]*)\)/g, '$1')
    .matchAll(/(?:(@media[^{]+)\{)? ?([^{};]+)\{([^{}]*)\}/g)
  return [...found].map(([, media = '', selector, body]) => ({
    file: name,
    media,
    selector: selector.trim(),
    values: Object.fromEntries(
      body
        .split(';')
        .filter((line) => line.trim())
        .map((line) => line.split(/:(.*)/).map((part) => part.trim()))
    )
  }))
})

// The CSS of one rule, for a style attribute.
export const styleOf = (rule: Rule): string =>
  Object.entries(rule.values)
    .map((pair) => pair.join(':'))
    .join(';')

type Amount = { text: string; size: number; files: string[] }

export const sizeOf = (text: string): number =>
  parseFloat(text) * (text.endsWith('rem') ? 16 : text.endsWith('ms') ? 0.001 : 1)

// Every amount the app uses for these properties, from small to large, with the files that use it.
export function amounts(property: RegExp, unit = /-?[\d.]+(rem|px)/g): Amount[] {
  const found: Record<string, Amount> = {}
  for (const { file, values } of rules) {
    for (const [name, value] of Object.entries(values)) {
      if (!property.test(name)) continue
      // env(name, 0px): the 0px is only for a browser that does not know the name.
      for (const [text] of value.replace(/env\(.*?\)/g, '').matchAll(unit)) {
        found[text] ??= { text, size: sizeOf(text), files: [] }
        found[text].files.push(file)
      }
    }
  }
  return Object.values(found).sort((a, b) => a.size - b.size)
}

export const SPACING = /^(padding|margin|gap|row-gap|column-gap)/
