import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FlipbookStoredMeta } from '../shared/flipbook.js'
import type { StorageProvider } from './storage/types.js'

const TARGET_PAGE_WIDTH = 1200
const JPEG_QUALITY = 80

type QueueJob = {
  id: string
  token: number
}

export function createPageImageQueue(storage: StorageProvider) {
  const queue: QueueJob[] = []
  const tokens = new Map<string, number>()
  let pumping = false
  let workerReady = false

  function enqueue(id: string) {
    const token = (tokens.get(id) ?? 0) + 1
    tokens.set(id, token)
    queue.push({ id, token })
    void pump()
  }

  async function hold(id: string) {
    await markPending(id)
    enqueue(id)
  }

  async function backfill() {
    if (!nodeSupportsPageImages()) {
      console.warn(
        `[pages] Node ${process.versions.node} cannot render page images (need Node 22+). Readers will use the PDF.`,
      )
      return
    }
    const all = await storage.listAllMeta()
    for (const meta of all) {
      if (isCurrent(meta)) continue
      enqueue(meta.id, false)
    }
    if (queue.length > 0) {
      console.log(`[pages] queued ${queue.length} magazine${queue.length === 1 ? '' : 's'} for page images`)
    }
  }

  function isCurrent(meta: FlipbookStoredMeta) {
    return (
      meta.pageImagesStatus === 'ready' &&
      typeof meta.pageImageVersion === 'number' &&
      meta.pageImageVersion > 0 &&
      (meta.pagesReady ?? 0) > 0 &&
      (meta.pageCount ?? 0) > 0 &&
      (meta.pagesReady ?? 0) >= (meta.pageCount ?? 0)
    )
  }

  async function markPending(id: string) {
    const meta = await storage.readMeta(id)
    if (!meta) return
    meta.pageImagesStatus = 'pending'
    meta.pagesReady = 0
    delete meta.pageImageVersion
    await storage.saveMeta(meta)
  }

  async function patch(id: string, token: number, fields: Partial<FlipbookStoredMeta>) {
    const latest = await storage.readMeta(id)
    if (!latest || tokens.get(id) !== token) return null
    Object.assign(latest, fields)
    await storage.saveMeta(latest)
    return latest
  }

  async function pump() {
    if (pumping) return
    pumping = true
    try {
      while (queue.length > 0) {
        const job = queue.shift()
        if (!job || tokens.get(job.id) !== job.token) continue
        await renderJob(job).catch((error) => {
          console.error(`[pages] ${job.id} failed`, error)
        })
      }
    } finally {
      pumping = false
      if (queue.length > 0) void pump()
    }
  }

  async function renderJob(job: QueueJob) {
    if (!nodeSupportsPageImages()) {
      console.warn(
        `[pages] Node ${process.versions.node} cannot render page images (need Node 22+). Readers will use the PDF.`,
      )
      await patch(job.id, job.token, { pageImagesStatus: 'failed', pagesReady: 0 })
      return
    }

    const version = Date.now()
    const started = await patch(job.id, job.token, {
      pageImagesStatus: 'pending',
      pageImageVersion: version,
      pagesReady: 0,
    })
    if (!started) return

    console.log(`[pages] rendering ${job.id}`)
    try {
      await renderPdf(job.id, job.token, version)
    } catch (error) {
      console.error(`[pages] ${job.id} failed`, error)
      await patch(job.id, job.token, { pageImagesStatus: 'failed' })
    }
  }

  async function ensurePdfWorker() {
    if (workerReady) return
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const require = createRequire(import.meta.url)
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
      require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
    ).href
    workerReady = true
  }

  async function renderPdf(id: string, token: number, version: number) {
    await ensurePdfWorker()
    const [{ createCanvas }, pdfjs] = await Promise.all([
      import('@napi-rs/canvas'),
      import('pdfjs-dist/legacy/build/pdf.mjs'),
    ])

    const pdfBytes = await storage.readPdf(id)
    if (tokens.get(id) !== token) return
    const require = createRequire(import.meta.url)
    const wasmUrl = `${path.dirname(require.resolve('pdfjs-dist/wasm/openjpeg.wasm'))}${path.sep}`
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(pdfBytes),
      useSystemFonts: true,
      wasmUrl,
    })

    try {
      const pdf = await loadingTask.promise
      const pageCount = pdf.numPages
      const counted = await patch(id, token, { pageCount, pageImageVersion: version, pagesReady: 0 })
      if (!counted) return

      const texts: string[] = []
      for (let index = 0; index < pageCount; index += 1) {
        if (tokens.get(id) !== token) return
        const pageNumber = index + 1
        const page = await pdf.getPage(pageNumber)
        try {
          const base = page.getViewport({ scale: 1 })
          const scale = TARGET_PAGE_WIDTH / Math.max(1, base.width)
          const viewport = page.getViewport({ scale })
          const width = Math.max(1, Math.ceil(viewport.width))
          const height = Math.max(1, Math.ceil(viewport.height))
          const canvas = createCanvas(width, height)
          const context = canvas.getContext('2d')
          context.fillStyle = '#ffffff'
          context.fillRect(0, 0, width, height)
          await page.render({ canvasContext: context, viewport, canvas }).promise
          const jpeg = canvas.toBuffer('image/jpeg', JPEG_QUALITY)
          canvas.width = 0
          canvas.height = 0
          await storage.savePageFile(id, version, `${pageNumber}.jpg`, jpeg, 'image/jpeg')
          if (pageNumber === 1) {
            await storage.saveCover(id, jpeg, 'image/jpeg')
          }
          texts.push(await pageText(page))
        } finally {
          page.cleanup()
        }

        if (pageNumber === pageCount) {
          await storage.savePageFile(
            id,
            version,
            'texts.json',
            Buffer.from(JSON.stringify({ texts })),
            'application/json',
          )
        }

        const updated = await patch(id, token, {
          pageImageVersion: version,
          pageCount,
          pagesReady: pageNumber,
          pageImagesStatus: pageNumber === pageCount ? 'ready' : 'pending',
        })
        if (!updated) return
        if (pageNumber === 1 || pageNumber === pageCount || pageNumber % 10 === 0) {
          console.log(`[pages] ${id} ${pageNumber}/${pageCount}`)
        }
        await new Promise((resolve) => setImmediate(resolve))
      }

      await storage.deleteOtherPageVersions(id, version).catch((error) => {
        console.error(`[pages] could not delete old images for ${id}`, error)
      })
      console.log(`[pages] ready ${id} (${pageCount} pages)`)
    } finally {
      await loadingTask.destroy()
    }
  }

  return { enqueue, hold, backfill }
}

function nodeSupportsPageImages() {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  return Number.isFinite(nodeMajor) && nodeMajor >= 22
}

async function pageText(page: {
  getTextContent: () => Promise<{ items: Array<{ str?: string }> }>
}): Promise<string> {
  try {
    const content = await page.getTextContent()
    return content.items
      .map((item) => (typeof item.str === 'string' ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  } catch {
    return ''
  }
}
