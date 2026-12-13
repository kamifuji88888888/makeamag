import { useCallback, useEffect, useState } from 'react'
import type {
  BrandingConfig,
  ContentRating,
  FlipbookPublicMeta,
  FlipbookVisibility,
  LeadCaptureConfig,
  LinkHotspot,
  MonetizationConfig,
  PopUpPanel,
  PopUpPanelStyle,
  PublicationInfo,
  TocEntry,
  VideoEmbed,
} from '../../shared/flipbook'
import { flipbookPageImagePath, hasPreparedPages, isPreparingPages, normalizeBranding, normalizeContentRating, normalizeLeadCapture, normalizeMonetization, normalizePopUpPanelStyle, normalizePublication, normalizeVisibility, sharePathId } from '../../shared/flipbook'
import {
  clearAccessToken,
  fetchFlipbook,
  fetchFlipbookPageTexts,
  fetchFlipbookPdf,
  getAccessToken,
  isLeadCaptureUnlocked,
  isMonetizationUnlocked,
  submitLeadCapture,
  unlockFlipbook,
  unlockMonetization,
} from '../lib/api'
import {
  getReaderRenderOptions,
  preloadPdfDecoders,
  renderPdfFromBuffer,
  renderPdfFromUrlProgressive,
} from '../lib/pdfRenderer'
import { READER_PAGE_PLACEHOLDER, readReaderPageCache, writeReaderPage } from '../lib/readerPageCache'

export type FlipbookLoadState =
  | { status: 'locked'; meta: FlipbookPublicMeta }
  | { status: 'loading'; progress: number; fileName: string; statusLabel?: string }
  | {
      status: 'ready'
      fileName: string
      images: string[]
      aspectRatio: number
      videoEmbeds: VideoEmbed[]
      linkHotspots: LinkHotspot[]
      popUpPanels: PopUpPanel[]
      popUpPanelStyle: PopUpPanelStyle
      publication: PublicationInfo
      tableOfContents: TocEntry[]
      spreadView: boolean
      branding: BrandingConfig
      visibility: FlipbookVisibility
      contentRating: ContentRating
      isPasswordProtected: boolean
      monetization: MonetizationConfig
      leadCapture: LeadCaptureConfig
      hasSubscriberAccess: boolean
      monetizationUnlocked: boolean
      leadCaptureUnlocked: boolean
      pageTexts: string[]
      shortId: string
    }
  | { status: 'error'; message: string }

const FULL_DOWNLOAD_MAX_BYTES = 48 * 1024 * 1024

function coverImageUrl(flipbookId: string) {
  return `/api/flipbooks/${encodeURIComponent(flipbookId)}/cover`
}

function loadImageSize(url: string, timeoutMs = 2500): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image()
    const timer = window.setTimeout(() => resolve(null), timeoutMs)
    const finish = (size: { width: number; height: number } | null) => {
      window.clearTimeout(timer)
      resolve(size)
    }
    img.onload = () => {
      if (img.naturalWidth < 2 || img.naturalHeight < 2) finish(null)
      else finish({ width: img.naturalWidth, height: img.naturalHeight })
    }
    img.onerror = () => finish(null)
    img.src = url
  })
}

export function useFlipbookLoader(id: string | undefined) {
  const [state, setState] = useState<FlipbookLoadState>({
    status: 'loading',
    progress: 0,
    fileName: 'Loading…',
    statusLabel: 'Opening…',
  })

  const loadPdf = useCallback(async (flipbookId: string, meta: FlipbookPublicMeta, isCancelled: () => boolean) => {
    const byteSize = meta.pdfSizeBytes ?? 0

    const monetization = normalizeMonetization(meta.monetization)
    const leadCapture = normalizeLeadCapture(meta.leadCapture)
    let images: string[] = []
    let texts: string[] = []
    let aspectRatio = 1
    let opened = false

    const publish = () => {
      if (isCancelled() || images.length === 0) return
      opened = true
      setState({
        status: 'ready',
        fileName: meta.fileName,
        images: images.slice(),
        aspectRatio,
        videoEmbeds: meta.videoEmbeds,
        linkHotspots: meta.linkHotspots ?? [],
        popUpPanels: meta.popUpPanels ?? [],
        popUpPanelStyle: normalizePopUpPanelStyle(meta.popUpPanelStyle),
        publication: normalizePublication(meta.publication),
        tableOfContents: meta.tableOfContents ?? [],
        spreadView: meta.spreadView ?? aspectRatio > 1.15,
        branding: normalizeBranding(meta.branding),
        visibility: normalizeVisibility(meta.visibility),
        contentRating: normalizeContentRating(meta.contentRating),
        isPasswordProtected: meta.isPasswordProtected,
        monetization,
        leadCapture,
        hasSubscriberAccess: meta.hasSubscriberAccess,
        monetizationUnlocked: isMonetizationUnlocked(flipbookId, monetization),
        leadCaptureUnlocked: isLeadCaptureUnlocked(flipbookId, leadCapture),
        pageTexts: texts.slice(),
        shortId: sharePathId(meta),
      })
    }

    if (!hasPreparedPages(meta) && (meta.pageCount ?? 0) > 0) {
      await openOnCover()
    }

    async function openOnCover() {
      const count = meta.pageCount ?? 0
      if (count < 1 || opened || isCancelled()) return
      const size = await loadImageSize(coverImageUrl(flipbookId), 4000)
      if (isCancelled() || opened || !size) return
      aspectRatio = size.width / size.height
      images = Array.from({ length: count }, (_, index) =>
        index === 0 ? coverImageUrl(flipbookId) : READER_PAGE_PLACEHOLDER,
      )
      texts = Array.from({ length: count }, () => '')
      publish()
    }

    const usedPreparedPages = await followPreparedPages()
    if (usedPreparedPages || isCancelled()) return

    const cached = await readReaderPageCache(flipbookId, byteSize)
    if (isCancelled()) return
    if (cached && (!opened || cached.complete)) {
      images = cached.images.slice()
      texts = cached.texts.slice()
      aspectRatio = cached.aspectRatio || aspectRatio
    }

    async function followPreparedPages() {
      let current = meta
      if (!isPreparingPages(current) && !hasPreparedPages(current)) return false

      const token = getAccessToken(flipbookId)
      let measured = false

      const show = async () => {
        const version = current.pageImageVersion
        const readyCount = current.pagesReady ?? 0
        const count = Math.max(current.pageCount ?? 0, readyCount)
        if (!version || count < 1 || readyCount < 1) return
        images = Array.from({ length: count }, (_, index) =>
          index < readyCount
            ? flipbookPageImagePath(
                flipbookId,
                version,
                index + 1,
                current.isPasswordProtected ? token : null,
              )
            : READER_PAGE_PLACEHOLDER,
        )
        texts = Array.from({ length: count }, (_, index) => texts[index] || '')
        if (!measured) {
          const size = await loadImageSize(images[0] || coverImageUrl(flipbookId))
          if (size) {
            aspectRatio = size.width / size.height
            measured = true
          }
        }
        publish()
      }

      const pullTexts = async () => {
        const version = current.pageImageVersion
        if (!version) return
        const next = await fetchFlipbookPageTexts(flipbookId, version)
        if (isCancelled() || next.length === 0) return
        texts = Array.from({ length: Math.max(images.length, next.length) }, (_, index) => next[index] || '')
        if (images.length > 0) publish()
      }

      if (hasPreparedPages(current)) await show()
      else if (!opened) {
        setState({
          status: 'loading',
          progress: 0.04,
          fileName: current.fileName,
          statusLabel: 'Preparing this issue…',
        })
      }

      while (!isCancelled()) {
        const readyCount = current.pagesReady ?? 0
        const total = current.pageCount ?? 0
        const finished =
          current.pageImagesStatus === 'ready' ||
          current.pageImagesStatus === 'failed' ||
          (total > 0 && readyCount >= total)
        if (finished) break
        await new Promise((resolve) => setTimeout(resolve, 1200))
        if (isCancelled()) return true
        try {
          current = await fetchFlipbook(flipbookId)
        } catch {
          break
        }
        if (!opened && isPreparingPages(current)) {
          const totalPages = current.pageCount ?? 0
          const done = current.pagesReady ?? 0
          setState({
            status: 'loading',
            progress: totalPages > 0 ? Math.max(0.04, done / totalPages) : 0.08,
            fileName: current.fileName,
            statusLabel: 'Preparing this issue…',
          })
        }
        if (hasPreparedPages(current)) await show()
      }

      if (isCancelled()) return true
      if (!hasPreparedPages(current)) return false
      await show()
      await pullTexts()
      return true
    }

    if (cached?.complete) {
      publish()
      return
    }

    const cachedOpening = Boolean(cached?.images[0] && cached.images[0] !== READER_PAGE_PLACEHOLDER)
    if (!opened) {
      if (cachedOpening) publish()
      else {
        setState({
          status: 'loading',
          progress: 0.08,
          fileName: meta.fileName,
          statusLabel: 'Opening…',
        })
      }
    }

    const showProgress = (progress: number, statusLabel: string) => {
      if (isCancelled() || opened) return
      setState({
        status: 'loading',
        progress,
        fileName: meta.fileName,
        statusLabel,
      })
    }

    const token = getAccessToken(flipbookId)
    let sinceFlush = 0
    const useFullFile = byteSize > 0 && byteSize <= FULL_DOWNLOAD_MAX_BYTES
    let pdfBuffer: ArrayBuffer | null = null
    const downloadTask = useFullFile
      ? fetchFlipbookPdf(flipbookId, (ratio) => {
          showProgress(0.05 + ratio * 0.55, 'Downloading…')
        })
      : null
    if (downloadTask) {
      preloadPdfDecoders()
      showProgress(0.05, 'Downloading…')
      void downloadTask.catch(() => {
        // The render attempt below surfaces the failure.
      })
    }

    const coverUrl = coverImageUrl(flipbookId)
    const knownPageCount = meta.pageCount ?? 0
    if (!cachedOpening && knownPageCount > 0) {
      const coverSize = await loadImageSize(coverUrl)
      if (!isCancelled() && coverSize && !opened) {
        const count = knownPageCount
        images = Array.from({ length: count }, (_, index) =>
          index === 0 ? coverUrl : images[index] || READER_PAGE_PLACEHOLDER,
        )
        texts = Array.from({ length: count }, (_, index) => texts[index] || '')
        aspectRatio = coverSize.width / coverSize.height
        publish()
      }
    }

    const render = async (options: ReturnType<typeof getReaderRenderOptions>) => {
      const hooks = {
        isCancelled,
        cachedPage: (index: number) => {
          const image = cached?.images[index]
          if (image && image !== READER_PAGE_PLACEHOLDER) {
            return { image, text: cached?.texts[index] ?? '' }
          }
          // The stored cover is page 1. Keep it and rasterize the rest.
          if (index === 0 && images[0] && images[0] !== READER_PAGE_PLACEHOLDER && !images[0].startsWith('data:')) {
            return { image: images[0], text: texts[0] ?? '' }
          }
          return null
        },
        onPage: (page: {
          index: number
          image: string
          text: string
          pageCount: number
          aspectRatio: number
        }) => {
          if (isCancelled()) return
          if (images.length !== page.pageCount) {
            images = Array.from({ length: page.pageCount }, (_, index) => images[index] || READER_PAGE_PLACEHOLDER)
            texts = Array.from({ length: page.pageCount }, (_, index) => texts[index] || '')
          }
          images[page.index] = page.image
          texts[page.index] = page.text
          const nextAspect = page.aspectRatio
          if (!(aspectRatio > 0 && Math.abs(aspectRatio - nextAspect) / nextAspect < 0.03)) {
            aspectRatio = nextAspect
          }
          if (cached?.images[page.index] !== page.image) {
            void writeReaderPage(flipbookId, byteSize, page)
          }
          const openingReady = images[0] && images[0] !== READER_PAGE_PLACEHOLDER
          const finished = page.index >= page.pageCount - 1
          if (!opened && openingReady) {
            publish()
            sinceFlush = 0
            return
          }
          sinceFlush += 1
          if (finished || page.index < 6 || sinceFlush >= 4) {
            sinceFlush = 0
            publish()
          }
        },
      }

      if (useFullFile) {
        if (!pdfBuffer) {
          pdfBuffer = await (downloadTask ?? fetchFlipbookPdf(flipbookId))
          showProgress(0.62, 'Opening…')
        }
        return renderPdfFromBuffer(
          pdfBuffer,
          (ratio) => showProgress(0.62 + ratio * 0.35, 'Opening…'),
          options,
          hooks,
        )
      }

      return renderPdfFromUrlProgressive(
        new URL(`/api/flipbooks/${flipbookId}/pdf`, window.location.origin).href,
        options,
        {
          ...hooks,
          httpHeaders: token ? { Authorization: `Bearer ${token}` } : undefined,
        },
      )
    }

    try {
      await render(getReaderRenderOptions(meta.pageCount || cached?.pageCount))
      if (isCancelled()) return
      if (!opened) throw new Error('Could not open this magazine')
      publish()
    } catch (error) {
      if (isCancelled()) return
      const message = error instanceof Error ? error.message : ''
      if (/401|password required/i.test(message)) {
        clearAccessToken(flipbookId)
        setState({ status: 'locked', meta })
        return
      }
      const renderedBeyondCover = images.some(
        (src, index) => index > 0 && Boolean(src) && src !== READER_PAGE_PLACEHOLDER,
      )
      if (opened && renderedBeyondCover) return
      try {
        images = cached?.images.slice() ?? []
        texts = cached?.texts.slice() ?? []
        await render({ maxRenderWidth: 560, jpegQuality: 0.62 })
        publish()
      } catch (retryError) {
        if (isCancelled()) return
        const retryMessage = retryError instanceof Error ? retryError.message : ''
        if (/401|password required/i.test(retryMessage)) {
          clearAccessToken(flipbookId)
          setState({ status: 'locked', meta })
          return
        }
        const renderedBeyondCover = images.some(
          (src, index) => index > 0 && Boolean(src) && src !== READER_PAGE_PLACEHOLDER,
        )
        if (renderedBeyondCover) return
        throw retryError
      }
    }
  }, [])

  useEffect(() => {
    if (!id) {
      setState({ status: 'error', message: 'Invalid flipbook link' })
      return
    }

    const flipbookId = id
    let cancelled = false

    async function init() {
      try {
        const meta = await fetchFlipbook(flipbookId)
        if (cancelled) return

        if (meta.isPasswordProtected && !getAccessToken(flipbookId)) {
          setState({ status: 'locked', meta })
          return
        }

        await loadPdf(flipbookId, meta, () => cancelled)
      } catch (error) {
        if (!cancelled) {
          const message =
            error instanceof Error ? error.message : 'Failed to load flipbook'
          setState({ status: 'error', message })
        }
      }
    }

    void init()
    return () => {
      cancelled = true
    }
  }, [id, loadPdf])

  const handleUnlock = useCallback(
    async (password: string) => {
      if (!id) return
      await unlockFlipbook(id, password)
      const meta = await fetchFlipbook(id)
      await loadPdf(id, meta, () => false)
    },
    [id, loadPdf],
  )

  const handleMonetizationUnlock = useCallback(
    async (accessCode: string) => {
      if (!id) return
      await unlockMonetization(id, accessCode)
      setState((prev) => {
        if (prev.status !== 'ready') return prev
        return { ...prev, monetizationUnlocked: true }
      })
    },
    [id],
  )

  const handleLeadCaptureSubmit = useCallback(
    async (email: string, consent: boolean) => {
      if (!id) return
      await submitLeadCapture(id, email, consent)
      setState((prev) => {
        if (prev.status !== 'ready') return prev
        return { ...prev, leadCaptureUnlocked: true }
      })
    },
    [id],
  )

  return { state, handleUnlock, handleMonetizationUnlock, handleLeadCaptureSubmit }
}
