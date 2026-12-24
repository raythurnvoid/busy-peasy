<script lang="ts">
  import type { Snippet } from 'svelte'

  const { title, intro, children }: { title: string; intro: string; children: Snippet } = $props()
</script>

<main>
  <h1>{title}</h1>
  <p class="intro">{intro}</p>
  {@render children()}
</main>

<style>
  main {
    max-width: 64rem;
    padding: 2rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
  }

  .intro {
    max-width: 44rem;
    margin: 0.5rem 0 0;
    font-size: 1rem;
  }

  main > :global(h2) {
    margin: 2.5rem 0 0.75rem;
    font-size: 1.125rem;
  }

  main > :global(p) {
    max-width: 44rem;
  }

  main > :global(table) {
    margin-top: 1rem;
  }

  main :global(table) {
    border-collapse: collapse;
  }

  main :global(:is(th, td)) {
    border-bottom: 1px solid var(--line);
    padding: 0.5rem 1.5rem 0.5rem 0;
    text-align: start;
  }

  main :global(th) {
    font-weight: 600;
  }

  main :global(code) {
    font-size: 0.8125rem;
  }
</style>
