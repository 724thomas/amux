import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// What this build is, for the update check on the empty start screen
// (src/lib/update.svelte.ts): the app version and the git commit it was built
// from. Read once per build (and per dev start); null pieces when the source
// is not a git checkout.
function git(...args: string[]): string | null {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
const commit = git('rev-parse', 'HEAD')
const buildInfo = {
  version: pkg.version,
  commit,
  date: commit ? git('log', '-1', '--format=%cI') : null,
  // Uncommitted changes in tracked files: this build is not exactly that commit.
  dirty: commit ? (git('status', '--porcelain', '--untracked-files=no') ?? '') !== '' : false,
}

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  // Dev runs under bun (system Node is too old for Vite). Under bun, the
  // plugin's extracted-CSS virtual module (?svelte&type=style) serves the
  // raw .svelte source instead of compiled CSS, dropping every scoped style.
  // Injected CSS sidesteps that in dev; production builds extract normally.
  plugins: [svelte({ emitCss: command === 'build' })],
  define: { __AMUX_BUILD__: JSON.stringify(buildInfo) },
}))
