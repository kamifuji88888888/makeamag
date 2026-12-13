import type * as PdfJs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { TocEntry } from '../../shared/flipbook'
import { extractPageText } from './pdfTextExtraction'

type PdfJsModule = typeof PdfJs

declare global {
  interface Window {
    __makeamagPdfjs?: PdfJsModule
    __makeamagPdfjsAssets?: {
      version?: string
      rev?: string
      wasmUrl?: string
      iccUrl?: string
    }
  }
}

function absoluteAssetUrl(pathWithSlash: string) {
  if (typeof window === 'undefined') return pathWithSlash
  return new URL(pathWithSlash, window.location.origin).href
}

function ownedPdfBytes(data: ArrayBuffer | Uint8Array): Uint8Array {
  // Copy so the worker can transfer the buffer without detaching caller memory.
  return data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0))
}

type PdfDocumentLoadOptions = {
  data?: Uint8Array
  url?: string
  useSystemFonts: true
  useWasm: true
  wasmUrl: string
  iccUrl: string
}

function pdfDocumentOptions(
  source: { data: ArrayBuffer | Uint8Array } | { url: string },
): PdfDocumentLoadOptions {
  const assets = typeof window !== 'undefined' ? window.__makeamagPdfjsAssets : undefined
  const wasmUrl = assets?.wasmUrl ?? absoluteAssetUrl('/pdfjs/wasm/')
  const iccUrl = assets?.iccUrl ?? absoluteAssetUrl('/pdfjs/iccs/')

  return {
    ...('url' in source ? { url: source.url } : { data: ownedPdfBytes(source.data) }),
    useSystemFonts: true,
    useWasm: true,
    // Magazines often embed JPEG2000 / JBIG2 images; without these URLs pdf.js
    // skips the images and leaves mostly blank pages with only vector text.
    wasmUrl,
    iccUrl,
  }
}

async function ensureImageDecoders(wasmUrl: string) {
  const openJpegUrl = new URL('openjpeg.wasm', wasmUrl).href
  const response = await fetch(openJpegUrl, { cache: 'force-cache' })
  if (!response.ok) {
    throw new Error(
      'PDF image decoder failed to load. Hard-refresh the page (Cmd+Shift+R) and try uploading again.',
    )
  }
}

/** Start the JPEG2000 decoder fetch before a large PDF download finishes. */
export function preloadPdfDecoders(): void {
  if (typeof window === 'undefined') return
  const assets = window.__makeamagPdfjsAssets
  const wasmUrl = assets?.wasmUrl ?? absoluteAssetUrl('/pdfjs/wasm/')
  void ensureImageDecoders(wasmUrl).catch(() => {
    // loadPdf surfaces a real failure if rendering actually needs the decoder.
  })
}

async function getPdfJs(): Promise<PdfJsModule> {
  if (window.__makeamagPdfjs) {
    return window.__makeamagPdfjs
  }

  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error('PDF engine failed to load'))
    }, 15000)

    const waitForPdfJs = () => {
      if (window.__makeamagPdfjs) {
        window.clearTimeout(timeout)
        resolve()
        return
      }
      window.requestAnimationFrame(waitForPdfJs)
    }

    waitForPdfJs()
  })

  return window.__makeamagPdfjs!
}

export interface PdfRenderResult {
  images: string[]
  aspectRatio: number
  pageCount: number
  pageTexts: string[]
}

export interface RenderPdfOptions {
  maxRenderWidth?: number
  jpegQuality?: number
}

const MAX_RENDER_WIDTH = 1400
const MIN_READER_RENDER_WIDTH = 640
const READER_MAX_DPR = 2

export function getReaderMaxRenderWidth(): number {
  if (typeof window === 'undefined') return MAX_RENDER_WIDTH

  const viewportWidth = window.innerWidth || 390
  const dpr = Math.min(window.devicePixelRatio || 1, READER_MAX_DPR)
  return Math.max(
    MIN_READER_RENDER_WIDTH,
    Math.min(MAX_RENDER_WIDTH, Math.ceil(viewportWidth * dpr)),
  )
}

/** Long issues crash phones if every page is rasterized at desktop size. */
export function getReaderRenderOptions(pageCount = 0): RenderPdfOptions {
  let maxRenderWidth = getReaderMaxRenderWidth()
  const narrow = typeof window !== 'undefined' && window.innerWidth < 900
  const memory =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined

  if (narrow) maxRenderWidth = Math.min(maxRenderWidth, 860)
  if (memory !== undefined && memory <= 4) maxRenderWidth = Math.min(maxRenderWidth, 760)
  if (pageCount >= 80) maxRenderWidth = Math.min(maxRenderWidth, 960)
  if (pageCount >= 120) {
    maxRenderWidth = Math.min(maxRenderWidth, narrow || (memory !== undefined && memory <= 4) ? 680 : 860)
  }

  const jpegQuality = pageCount >= 100 ? 0.7 : pageCount >= 40 ? 0.8 : 0.86
  return {
    maxRenderWidth: Math.max(MIN_READER_RENDER_WIDTH, Math.round(maxRenderWidth)),
    jpegQuality,
  }
}

async function loadPdf(data: ArrayBuffer) {
  const pdfjsLib = await getPdfJs()
  const options = pdfDocumentOptions({ data })
  if (typeof options.wasmUrl === 'string') {
    await ensureImageDecoders(options.wasmUrl)
  }
  return pdfjsLib.getDocument(options).promise
}

function createPageCanvas(pageViewport: { width: number; height: number }) {
  const width = Math.max(1, Math.floor(pageViewport.width))
  const height = Math.max(1, Math.floor(pageViewport.height))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const context = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d')
  if (!context) {
    throw new Error('Could not create canvas context for PDF rendering')
  }

  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  return { canvas, context }
}

function canvasToDataUrl(canvas: HTMLCanvasElement, jpegQuality = 0.88): string {
  const jpeg = canvas.toDataURL('image/jpeg', jpegQuality)
  if (jpeg.startsWith('data:image/jpeg')) {
    return jpeg
  }
  return canvas.toDataURL('image/png')
}

function looksLikeMissingImages(dataUrl: string, width: number, height: number) {
  // JPEG2000 failures leave nearly empty JPEGs (vector text only) for photo pages.
  const approxBytes = Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75)
  const megapixels = (width * height) / 1_000_000
  return megapixels >= 0.4 && approxBytes > 0 && approxBytes < 90_000
}

async function renderPageToDataUrl(
  page: PdfJs.PDFPageProxy,
  pageViewport: ReturnType<PdfJs.PDFPageProxy['getViewport']>,
  jpegQuality: number,
): Promise<string> {
  const pdfjsLib = await getPdfJs()
  const { canvas, context } = createPageCanvas(pageViewport)

  const renderTask = page.render({
    canvas,
    canvasContext: context,
    viewport: pageViewport,
    intent: 'display',
    annotationMode: pdfjsLib.AnnotationMode.DISABLE,
    background: '#ffffff',
  })

  await renderTask.promise

  const dataUrl = canvasToDataUrl(canvas, jpegQuality)
  canvas.width = 0
  canvas.height = 0
  return dataUrl
}

async function destroyPdf(pdf: PdfJs.PDFDocumentProxy) {
  try {
    if (typeof pdf.cleanup === 'function') {
      await pdf.cleanup()
      return
    }
    const legacyPdf = pdf as PdfJs.PDFDocumentProxy & { destroy?: () => Promise<void> }
    if (typeof legacyPdf.destroy === 'function') {
      await legacyPdf.destroy()
    }
  } catch {
    // Ignore cleanup failures after a successful render.
  }
}

export interface RenderedPdfPage {
  index: number
  image: string
  text: string
  pageCount: number
  aspectRatio: number
}

interface RenderHooks {
  onPage?: (page: RenderedPdfPage) => void
  isCancelled?: () => boolean
  cachedPage?: (index: number) => { image: string; text: string } | null
}

async function renderPages(
  pdf: PdfJs.PDFDocumentProxy,
  onProgress?: (progress: number) => void,
  options: RenderPdfOptions = {},
  hooks: RenderHooks = {},
): Promise<PdfRenderResult> {
  const maxRenderWidth = options.maxRenderWidth ?? MAX_RENDER_WIDTH
  const jpegQuality = options.jpegQuality ?? 0.88
  const numPages = pdf.numPages
  const images: string[] = []
  const pageTexts: string[] = []

  const firstPage = await pdf.getPage(1)
  const baseViewport = firstPage.getViewport({ scale: 1 })
  const scale = maxRenderWidth / baseViewport.width
  const aspectRatio = baseViewport.width / baseViewport.height

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    if (hooks.isCancelled?.()) break
    const index = pageNum - 1
    try {
      const cached = hooks.cachedPage?.(index)
      if (cached?.image) {
        let text = cached.text ?? ''
        if (!text) {
          try {
            const page = pageNum === 1 ? firstPage : await pdf.getPage(pageNum)
            text = await extractPageText(page)
            if (pageNum !== 1) page.cleanup()
          } catch {
            text = ''
          }
        }
        images.push(cached.image)
        pageTexts.push(text)
        hooks.onPage?.({
          index,
          image: cached.image,
          text,
          pageCount: numPages,
          aspectRatio,
        })
        onProgress?.(pageNum / numPages)
        await yieldToBrowser()
        continue
      }

      const page = pageNum === 1 ? firstPage : await pdf.getPage(pageNum)
      const pageViewport = page.getViewport({ scale })
      const dataUrl = await renderPageToDataUrl(page, pageViewport, jpegQuality)
      if (pageNum === 1 && looksLikeMissingImages(dataUrl, pageViewport.width, pageViewport.height)) {
        throw new Error(
          'Photos in this PDF did not render (JPEG2000 decoder). Hard-refresh the page (Cmd+Shift+R), then upload again.',
        )
      }
      let text = ''
      try {
        text = await extractPageText(page)
      } catch {
        text = ''
      }
      if (pageNum !== 1) page.cleanup()
      images.push(dataUrl)
      pageTexts.push(text)
      hooks.onPage?.({ index, image: dataUrl, text, pageCount: numPages, aspectRatio })
      onProgress?.(pageNum / numPages)
      await yieldToBrowser()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`Failed to render page ${pageNum}: ${detail}`)
    }
  }

  return { images, aspectRatio, pageCount: numPages, pageTexts }
}

export async function renderPdfToImages(
  file: File,
  onProgress?: (progress: number) => void,
  options?: RenderPdfOptions,
): Promise<PdfRenderResult> {
  const arrayBuffer = await file.arrayBuffer()
  return renderPdfFromBuffer(arrayBuffer, onProgress, options)
}

export async function renderPdfFromBuffer(
  data: ArrayBuffer,
  onProgress?: (progress: number) => void,
  options?: RenderPdfOptions,
  hooks?: RenderHooks,
): Promise<PdfRenderResult> {
  const pdf = await loadPdf(data)
  try {
    return await renderPages(pdf, onProgress, options, hooks)
  } finally {
    await destroyPdf(pdf)
  }
}

export async function renderPdfFromUrl(
  url: string,
  onProgress?: (progress: number) => void,
  options?: RenderPdfOptions,
): Promise<PdfRenderResult> {
  const pdf = await openPdfUrl(url)
  try {
    return await renderPages(pdf, onProgress, options)
  } finally {
    await destroyPdf(pdf)
  }
}

async function openPdfUrl(
  url: string,
  httpHeaders?: Record<string, string>,
): Promise<PdfJs.PDFDocumentProxy> {
  const pdfjsLib = await getPdfJs()
  const optionsWithAssets = pdfDocumentOptions({ url })
  if (typeof optionsWithAssets.wasmUrl === 'string') {
    await ensureImageDecoders(optionsWithAssets.wasmUrl)
  }
  return pdfjsLib.getDocument({
    ...optionsWithAssets,
    // Non-linearized magazines keep the xref at the end of the file, so a
    // streaming read cannot paint page 1 until the whole download finishes.
    // Ranges fetch just the objects each page needs. Skip the background
    // full-file fetch so those ranges are not competing for bandwidth.
    disableStream: true,
    disableAutoFetch: true,
    withCredentials: true,
    rangeChunkSize: 1024 * 1024,
    ...(httpHeaders && Object.keys(httpHeaders).length > 0 ? { httpHeaders } : {}),
  }).promise
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve())
      return
    }
    setTimeout(resolve, 0)
  })
}

/** Paint pages as they render instead of waiting for the whole issue. */
export async function renderPdfFromUrlProgressive(
  url: string,
  options: RenderPdfOptions | undefined,
  hooks: RenderHooks & { httpHeaders?: Record<string, string> },
): Promise<PdfRenderResult> {
  const pdf = await openPdfUrl(url, hooks.httpHeaders)
  try {
    return await renderPages(pdf, undefined, options, hooks)
  } finally {
    await destroyPdf(pdf)
  }
}

async function resolveOutlinePageIndex(
  pdf: PdfJs.PDFDocumentProxy,
  item: { dest?: string | unknown[] | null; title?: string },
): Promise<number | null> {
  if (!item.dest) return null

  try {
    let dest: unknown = item.dest
    if (typeof dest === 'string') {
      dest = await pdf.getDestination(dest)
    }
    if (!Array.isArray(dest) || !dest[0]) return null
    return await pdf.getPageIndex(dest[0] as Parameters<PdfJs.PDFDocumentProxy['getPageIndex']>[0])
  } catch {
    return null
  }
}

async function flattenOutline(
  pdf: PdfJs.PDFDocumentProxy,
  items: NonNullable<Awaited<ReturnType<PdfJs.PDFDocumentProxy['getOutline']>>>,
  acc: TocEntry[] = [],
): Promise<TocEntry[]> {
  for (const item of items) {
    const pageIndex = await resolveOutlinePageIndex(pdf, item)
    if (pageIndex !== null && item.title?.trim()) {
      acc.push({
        id: crypto.randomUUID(),
        title: item.title.trim(),
        pageIndex,
      })
    }
    if (item.items?.length) {
      await flattenOutline(pdf, item.items, acc)
    }
  }
  return acc
}

export async function extractPdfOutline(file: File): Promise<TocEntry[]> {
  const buffer = await file.arrayBuffer()
  const pdf = await loadPdf(buffer)
  try {
    const outline = await pdf.getOutline()
    if (!outline?.length) return []
    return flattenOutline(pdf, outline)
  } finally {
    await destroyPdf(pdf)
  }
}
