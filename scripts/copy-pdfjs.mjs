import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const pdfjsRoot = path.join(root, 'node_modules', 'pdfjs-dist')
const sourceDir = path.join(pdfjsRoot, 'legacy', 'build')
const targetDir = path.join(root, 'public', 'pdfjs')

// Bump when loader/asset wiring changes but pdfjs-dist version does not.
const ASSETS_REV = 'img2'

const pdfPkg = JSON.parse(await fs.readFile(path.join(pdfjsRoot, 'package.json'), 'utf8'))
const version = pdfPkg.version

const files = ['pdf.min.mjs', 'pdf.worker.min.mjs']
const assetDirs = ['wasm', 'iccs']

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    const from = path.join(src, entry.name)
    const to = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDir(from, to)
    } else {
      await fs.copyFile(from, to)
    }
  }
}

await fs.mkdir(targetDir, { recursive: true })

for (const file of files) {
  await fs.copyFile(path.join(sourceDir, file), path.join(targetDir, file))
}

for (const dir of assetDirs) {
  await copyDir(path.join(pdfjsRoot, dir), path.join(targetDir, dir))
}

const loaderContent = `import * as pdfjs from '/pdfjs/pdf.min.mjs?v=${version}'

pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs?v=${version}'
window.__makeamagPdfjs = pdfjs
window.__makeamagPdfjsAssets = {
  version: '${version}',
  rev: '${ASSETS_REV}',
  // Absolute URLs so the pdf.js worker resolves JPEG2000/JBIG2 decoders reliably.
  wasmUrl: new URL('/pdfjs/wasm/', window.location.origin).href,
  iccUrl: new URL('/pdfjs/iccs/', window.location.origin).href,
}
`

await fs.writeFile(path.join(root, 'public', 'pdfjs-loader.mjs'), loaderContent)
await fs.writeFile(
  path.join(root, 'public', 'pdfjs', 'assets-rev.json'),
  `${JSON.stringify({ version, rev: ASSETS_REV }, null, 2)}\n`,
)

console.log(
  `Copied ${files.join(', ')} + ${assetDirs.join(', ')} to public/pdfjs/ (pdfjs-dist ${version}, assets ${ASSETS_REV})`,
)
