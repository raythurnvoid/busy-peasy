/// <reference types="svelte" />
/// <reference types="vite/client" />

// Svelte's types do not know this ARIA attribute yet.
declare module 'svelte/elements' {
  interface AriaAttributes {
    'aria-description'?: string | null
  }
}

export {}
