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
import { normalizeBranding, normalizeContentRating, normalizeLeadCapture, normalizeMonetization, normalizePopUpPanelStyle, normalizePublication, normalizeVisibility, sharePathId } from '../../shared/flipbook'
import {
  clearAccessToken,
  fetchFlipbook,
  getAccessToken,
  isLeadCaptureUnlocked,
  isMonetizationUnlocked,
  submitLeadCapture,
  unlockFlipbook,
  unlockMonetization,
} from '../lib/api'
import { getReaderRenderOptions, renderPdfFromUrlProgressive } from '../lib/pdfRenderer'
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

export function useFlipbookLoader(id: string | undefined) {
  const [state, setState] = useState<FlipbookLoadState>({
    status: 'loading',
    progress: 0,
    fileName: 'Loading…',
  })

  const loadPdf = useCallback(async (flipbookId: string, meta: FlipbookPublicMeta, isCancelled: () => boolean) => {
    const byteSize = meta.pdfSizeBytes ?? 0
    const cached = await readReaderPageCache(flipbookId, byteSize)
    if (isCancelled()) return

    const monetization = normalizeMonetization(meta.monetization)
    const leadCapture = normalizeLeadCapture(meta.leadCapture)
    let images = cached?.images.slice() ?? []
    let texts = cached?.texts.slice() ?? []
    let aspectRatio = cached?.aspectRatio ?? 1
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

    if (cached?.complete) {
      publish()
      return
    }

    const openingCount = Math.min(2, cached?.pageCount ?? 2)
    const cachedOpening =
      Boolean(cached) &&
      images.slice(0, openingCount).every((src) => src && src !== READER_PAGE_PLACEHOLDER)
    if (cachedOpening) publish()
    else {
      setState({
        status: 'loading',
        progress: 0.08,
        fileName: meta.fileName,
        statusLabel: 'Opening…',
      })
    }

    const token = getAccessToken(flipbookId)
    let sinceFlush = 0

    const render = (options: ReturnType<typeof getReaderRenderOptions>) =>
      renderPdfFromUrlProgressive(
        new URL(`/api/flipbooks/${flipbookId}/pdf`, window.location.origin).href,
        options,
        {
          httpHeaders: token ? { Authorization: `Bearer ${token}` } : undefined,
          isCancelled,
          cachedPage: (index) => {
            const image = cached?.images[index]
            if (!image || image === READER_PAGE_PLACEHOLDER) return null
            return { image, text: cached?.texts[index] ?? '' }
          },
          onPage: (page) => {
            if (isCancelled()) return
            if (images.length !== page.pageCount) {
              images = Array.from({ length: page.pageCount }, (_, index) => images[index] || READER_PAGE_PLACEHOLDER)
              texts = Array.from({ length: page.pageCount }, (_, index) => texts[index] || '')
            }
            images[page.index] = page.image
            texts[page.index] = page.text
            aspectRatio = page.aspectRatio
            if (cached?.images[page.index] !== page.image) {
              void writeReaderPage(flipbookId, byteSize, page)
            }
            const needed = Math.min(2, page.pageCount)
            const openingReady = images.slice(0, needed).every((src) => src !== READER_PAGE_PLACEHOLDER)
            const finished = page.index >= page.pageCount - 1
            if (!opened && openingReady) {
              publish()
              sinceFlush = 0
              return
            }
            sinceFlush += 1
            if (finished || sinceFlush >= 4) {
              sinceFlush = 0
              publish()
            }
          },
        },
      )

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
      if (opened) return
      try {
        images = cached?.images.slice() ?? []
        texts = cached?.texts.slice() ?? []
        await render({ maxRenderWidth: 560, jpegQuality: 0.62 })
        publish()
      } catch (retryError) {
        if (isCancelled() || opened) return
        const retryMessage = retryError instanceof Error ? retryError.message : ''
        if (/401|password required/i.test(retryMessage)) {
          clearAccessToken(flipbookId)
          setState({ status: 'locked', meta })
          return
        }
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
