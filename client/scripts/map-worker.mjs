// MapLibre starts its web worker from a URL, so its two worker files are served from public/. Runs before dev and build.
import { cp, mkdir, readFile, rm } from 'node:fs/promises'

const from = new URL('../node_modules/maplibre-gl/', import.meta.url)
const { version } = JSON.parse(await readFile(new URL('package.json', from), 'utf8'))
const to = new URL('../public/maplibre/', import.meta.url)
await rm(to, { recursive: true, force: true })
await mkdir(new URL(`${version}/`, to), { recursive: true })
for (const f of ['maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) await cp(new URL(`dist/${f}`, from), new URL(`${version}/${f}`, to))
