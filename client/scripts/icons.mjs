// Draws the PNG icons that phones need from public/icon.svg. Run by hand after changing the drawing: node scripts/icons.mjs
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'

const at = (p) => new URL(`../${p}`, import.meta.url)
const svg = await readFile(at('public/icon.svg'), 'utf8')
const out = (source, size, file) => sharp(Buffer.from(source), { density: 600 }).resize(size, size).png().toFile(decodeURIComponent(at(file).pathname).replace(/^\/([A-Z]:)/, '$1'))
const full = svg.replace(' rx="14"', '') // phones cut their own corners
const small = full.replace('/><path', '/><g transform="translate(6.4 6.4) scale(.8)"><path').replace('</svg>', '</g></svg>') // inside the area no phone cuts off
const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="12 12 40 40"><path fill="#fff" d="M15 47V18h7.500L32 32l9.500-14H49v29h-7.500V30.500L32 44l-9.500-13.500V47z"/></svg>'
await Promise.all([out(svg, 192, 'public/icon-192.png'), out(svg, 512, 'public/icon-512.png'), out(small, 512, 'public/icon-maskable.png'), out(full, 180, 'src/app/apple-icon.png'), out(mark, 96, 'public/badge.png')])
