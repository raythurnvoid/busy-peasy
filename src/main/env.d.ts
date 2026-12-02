// Read from the gitignored .env at build time.
interface ImportMetaEnv {
  readonly MAIN_VITE_GOOGLE_CLIENT_ID: string
  readonly MAIN_VITE_GOOGLE_CLIENT_SECRET: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

// Vite puts the file's text in the build.
declare module '*?raw' {
  const text: string
  export default text
}
