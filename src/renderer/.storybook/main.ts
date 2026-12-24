import type { StorybookConfig } from '@storybook/svelte-vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import type { Channel } from 'storybook/internal/channels'

// Storybook calls experimental_serverChannel, but its type for this file does not have it.
const config: StorybookConfig & {
  experimental_serverChannel: (channel: Channel) => Promise<Channel>
} = {
  framework: '@storybook/svelte-vite',
  stories: ['../src/stories/**/*.stories.@(ts|svelte)'],
  storySorts: [
    [
      'Design',
      ['Colors', 'Text', 'Spacing', 'Buttons', 'Fields', 'Dialog box', 'Icons', 'Proposal'],
      'Pages',
      'Components'
    ]
  ],
  addons: ['@storybook/addon-docs', '@storybook/addon-a11y'],
  features: {
    backgrounds: false,
    sidebarOnboardingChecklist: false,
    menuOnboardingChecklist: false
  },
  // Storybook does not read electron.vite.config.ts. First in the list: its own plugin needs the compiled stories.
  viteFinal: (vite) => ({ ...vite, plugins: [svelte(), ...(vite.plugins ?? [])] }),
  // --disable-telemetry in package.json turns off usage data. Without this, each opened page still loads news from
  // storybook.js.org. The setting core.disableWhatsNewNotifications only hides the news, it still loads (11.1.0).
  experimental_serverChannel: async (channel) => {
    channel.removeAllListeners('requestWhatsNewData')
    return channel
  }
}

export default config
