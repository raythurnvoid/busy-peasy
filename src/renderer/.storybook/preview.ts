import type { Preview } from '@storybook/svelte-vite'
import { addons } from 'storybook/preview-api'
// The same files in the same order as src/main.ts.
import '@fontsource-variable/cinzel'
import '@fontsource-variable/eb-garamond'
import '../src/styles/palazzo-core.css'
import '../src/styles/palazzo-busy-peasy.css'
import '../src/app.css'
import './preview.css'
import { fakeApi } from './fake-api'

// A docs page has one frame for each story, inside its own frame.
const frame = window.frameElement as HTMLElement | null
if (frame && window.parent !== window.top) {
  // A story that takes the focus must not scroll the docs page to itself.
  const focus = HTMLElement.prototype.focus
  HTMLElement.prototype.focus = function (options) {
    focus.call(this, { ...options, preventScroll: true })
  }
} else if (frame) {
  // Our CSS asks prefers-color-scheme. In a frame, the browser answers with the color-scheme of the frame, and the
  // frames inside follow.
  const setTheme = ({ globals }: { globals: { theme: string } }): void => {
    frame.style.colorScheme = globals.theme
  }
  addons.getChannel().on('setGlobals', setTheme)
  addons.getChannel().on('globalsUpdated', setTheme)
}

const preview: Preview = {
  tags: ['autodocs'],
  globalTypes: {
    theme: {
      description: 'Light or dark, like the theme in Settings',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        dynamicTitle: true,
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' }
        ]
      }
    }
  },
  // Starts with the theme of the PC. A frame inside a docs page starts with the theme of that page.
  initialGlobals: { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' },
  beforeEach: () => {
    window.api = fakeApi()
  },
  parameters: {
    controls: { expanded: true },
    // On the docs page each story has its own frame: open dialogs would cover each other.
    docs: { story: { inline: false, height: '420px' } }
  }
}

export default preview
