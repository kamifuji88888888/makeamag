import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import HTMLFlipBook from 'react-pageflip'
import type { HTMLFlipBookRef } from 'react-pageflip'
import type {
  BrandingConfig,
  ContentRating,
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
import type { PlanFeature } from '../../shared/plans'
import { DEFAULT_BRANDING, DEFAULT_LEAD_CAPTURE, DEFAULT_MONETIZATION, DEFAULT_POP_UP_PANEL_STYLE, DEFAULT_PUBLICATION, displayTitle, normalizeLeadCapture } from '../../shared/flipbook'
import { brandingScopeStyle } from '../lib/branding'
import { createStripeCheckout, getShareUrl } from '../lib/api'
import { useFlipbookAnalytics } from '../hooks/useFlipbookAnalytics'
import { READER_PAGE_PLACEHOLDER } from '../lib/readerPageCache'
import { useFlipbookZoom } from '../hooks/useFlipbookZoom'
import { PAGE_TURN_DEFAULT_PERCENT, usePageTurnSound, usePageTurnVolume } from '../hooks/usePageTurnSound'
import { FlipbookControls } from './FlipbookControls'
import { FlipbookOverlayProvider } from './FlipbookOverlayContext'
import { FlipbookPage } from './FlipbookPage'
import { PopUpPanelModal } from './PopUpPanelModal'
import { PublicationHeader } from './PublicationHeader'
import { PublisherPanel } from './PublisherPanel'
import { ReaderPaywall } from './ReaderPaywall'
import { LeadCaptureGate } from './LeadCaptureGate'
import { FlipbookSearchPanel } from './FlipbookSearchPanel'
import { FlipbookThumbnailsPanel } from './FlipbookThumbnailsPanel'
import { ReportFlipbookDialog } from './ReportFlipbookDialog'
import { ShareDialog } from './ShareDialog'
import { SocialShareDialog } from './SocialShareDialog'
import { TocSidebar } from './TocSidebar'
import { VideoEmbedEditor } from './VideoEmbedEditor'
import { VideoPositionEditor } from './VideoPositionEditor'

interface FlipbookViewerProps {
  images: string[]
  aspectRatio: number
  fileName: string
  mode?: 'editor' | 'shared' | 'embed'
  flipbookId?: string | null
  /** Public path segment for share/social links (short id when available). */
  sharePathId?: string | null
  videoEmbeds?: VideoEmbed[]
  linkHotspots?: LinkHotspot[]
  popUpPanels?: PopUpPanel[]
  popUpPanelStyle?: PopUpPanelStyle
  publication?: PublicationInfo
  tableOfContents?: TocEntry[]
  spreadView?: boolean
  branding?: BrandingConfig
  monetization?: MonetizationConfig
  leadCapture?: LeadCaptureConfig
  pageTexts?: string[]
  onPageTextsChange?: (pageTexts: string[]) => void
  hasSubscriberAccess?: boolean
  monetizationUnlocked?: boolean
  leadCaptureUnlocked?: boolean
  isCustomDomain?: boolean
  shareUrl?: string | null
  visibility?: FlipbookVisibility
  contentRating?: ContentRating
  isPasswordProtected?: boolean
  isPublishing?: boolean
  hideChrome?: boolean
  initialPage?: number
  onUploadNew?: () => void
  onShare?: (password?: string) => void
  onVideoEmbedsChange?: (embeds: VideoEmbed[]) => void
  onLinkHotspotsChange?: (hotspots: LinkHotspot[]) => void
  onPopUpPanelsChange?: (panels: PopUpPanel[]) => void
  onPopUpPanelStyleChange?: (style: PopUpPanelStyle) => void
  onPublicationChange?: (publication: PublicationInfo) => void
  onTableOfContentsChange?: (entries: TocEntry[]) => void
  onSpreadViewChange?: (spreadView: boolean) => void
  onImportOutline?: () => void
  onBrandingChange?: (branding: BrandingConfig) => void
  onMonetizationChange?: (monetization: MonetizationConfig) => void
  onLeadCaptureChange?: (leadCapture: LeadCaptureConfig) => void
  onSubscriberAccessCodeChange?: (code: string) => void
  onMonetizationUnlock?: (accessCode: string) => Promise<void>
  onLeadCaptureSubmit?: (email: string, consent: boolean) => Promise<void>
  onLogoUpload?: (file: File) => Promise<void>
  onLogoRemove?: () => Promise<void>
  onPasswordChange?: (password: string, enabled: boolean) => void
  onVisibilityChange?: (visibility: FlipbookVisibility) => void
  onContentRatingChange?: (rating: ContentRating) => void
  canPasswordProtect?: boolean
  canVideoEmbeds?: boolean
  canAnalytics?: boolean
  canCustomBranding?: boolean
  canReaderMonetization?: boolean
  canLeadCapture?: boolean
  subscriberAccessCode?: string
  stripeConfigured?: boolean
  onStripeConnect?: () => Promise<void>
  onUpgradeRequest?: (feature: PlanFeature, label: string) => void
  onReplacePdf?: (file: File) => Promise<void>
  onRefreshPages?: () => Promise<void>
  pdfActionBusy?: boolean
}

function useFlipbookDimensions(
  stageRef: RefObject<HTMLElement | null>,
  aspectRatio: number,
  mode: 'editor' | 'shared' | 'embed',
  spreadView: boolean,
  singlePageLayout: boolean,
) {
  const [dims, setDims] = useState({ width: 500, height: 700, viewportWidth: 500, viewportHeight: 700 })

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const maxSinglePageWidth = mode === 'embed' ? 1400 : mode === 'shared' ? 1200 : 960

    function fitPage(availableWidth: number, availableHeight: number, pagesWide: number) {
      // Contain the full page(s) in the stage — never size taller/wider than the viewport.
      const widthFromHeight = availableHeight * aspectRatio * pagesWide
      if (widthFromHeight <= availableWidth) {
        const pageWidth = availableHeight * aspectRatio
        return {
          width: Math.max(1, Math.floor(pageWidth)),
          height: Math.max(1, Math.floor(availableHeight)),
        }
      }
      const pageWidth = availableWidth / pagesWide
      const pageHeight = pageWidth / aspectRatio
      return {
        width: Math.max(1, Math.floor(pageWidth)),
        height: Math.max(1, Math.floor(pageHeight)),
      }
    }

    function commitDimensions(next: {
      width: number
      height: number
      viewportWidth: number
      viewportHeight: number
    }) {
      setDims((prev) => {
        const bookSizeChanged =
          Math.abs(prev.width - next.width) >= 2 || Math.abs(prev.height - next.height) >= 2
        const viewportChanged =
          Math.abs(prev.viewportWidth - next.viewportWidth) >= 2 ||
          Math.abs(prev.viewportHeight - next.viewportHeight) >= 2

        if (!bookSizeChanged && !viewportChanged) {
          return prev
        }

        return next
      })
    }

    function update() {
      const element = stageRef.current
      if (!element) return

      // Prefer the visible layout box; fall back to visualViewport on iOS Safari.
      let availableWidth = Math.max(0, element.clientWidth - 8)
      let availableHeight = Math.max(0, element.clientHeight - 8)

      const vv = window.visualViewport
      if (vv && vv.height > 0) {
        const stageRect = element.getBoundingClientRect()
        const visibleBottom = Math.min(stageRect.bottom, vv.offsetTop + vv.height)
        const visibleTop = Math.max(stageRect.top, vv.offsetTop)
        const visibleHeight = Math.max(0, visibleBottom - visibleTop - 8)
        const visibleWidth = Math.max(0, Math.min(stageRect.width, vv.width) - 8)
        if (visibleHeight >= 80) availableHeight = Math.min(availableHeight, visibleHeight)
        if (visibleWidth >= 80) availableWidth = Math.min(availableWidth, visibleWidth)
      }

      if (availableWidth < 80 || availableHeight < 80) return

      const pagesWide = spreadView && !singlePageLayout ? 2 : 1
      const cappedWidth =
        pagesWide === 1 ? Math.min(availableWidth, maxSinglePageWidth) : availableWidth
      const fitted = fitPage(cappedWidth, availableHeight, pagesWide)

      commitDimensions({
        width: fitted.width,
        height: fitted.height,
        viewportWidth: availableWidth,
        viewportHeight: availableHeight,
      })
    }

    const observer = new ResizeObserver(() => {
      update()
    })
    observer.observe(stage)
    update()

    const onViewportChange = () => {
      window.requestAnimationFrame(update)
    }
    window.addEventListener('orientationchange', onViewportChange)
    window.visualViewport?.addEventListener('resize', onViewportChange)
    window.visualViewport?.addEventListener('scroll', onViewportChange)

    // iOS Safari often settles layout a beat after rotation.
    const settleTimer = window.setTimeout(update, 250)

    return () => {
      observer.disconnect()
      window.clearTimeout(settleTimer)
      window.removeEventListener('orientationchange', onViewportChange)
      window.visualViewport?.removeEventListener('resize', onViewportChange)
      window.visualViewport?.removeEventListener('scroll', onViewportChange)
    }
  }, [aspectRatio, mode, singlePageLayout, spreadView, stageRef])

  return dims
}

function spreadSpineForPage(
  pageIndex: number,
  totalPages: number,
  spreadView: boolean,
): 'left' | 'right' | 'single' | null {
  if (!spreadView || totalPages <= 1) return null
  if (pageIndex === 0 || pageIndex === totalPages - 1) return 'single'
  return pageIndex % 2 === 1 ? 'left' : 'right'
}

const DESKTOP_LAYOUT_MQ = '(min-width: 768px)'

function preferSpreadForViewport() {
  if (typeof window === 'undefined') return true
  return window.matchMedia(DESKTOP_LAYOUT_MQ).matches
}

function usePreferSpreadLayout() {
  const [preferSpread, setPreferSpread] = useState(preferSpreadForViewport)

  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_LAYOUT_MQ)
    const sync = () => setPreferSpread(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  return preferSpread
}

export function FlipbookViewer({
  images,
  aspectRatio,
  fileName,
  mode = 'editor',
  flipbookId = null,
  sharePathId = null,
  videoEmbeds = [],
  linkHotspots = [],
  popUpPanels = [],
  popUpPanelStyle = DEFAULT_POP_UP_PANEL_STYLE,
  publication = DEFAULT_PUBLICATION,
  tableOfContents = [],
  spreadView = false,
  branding = DEFAULT_BRANDING,
  monetization = DEFAULT_MONETIZATION,
  leadCapture = DEFAULT_LEAD_CAPTURE,
  pageTexts = [],
  onPageTextsChange,
  hasSubscriberAccess = false,
  monetizationUnlocked = true,
  leadCaptureUnlocked = true,
  isCustomDomain = false,
  shareUrl = null,
  visibility = 'public',
  contentRating = 'standard',
  isPasswordProtected = false,
  isPublishing = false,
  hideChrome = false,
  initialPage,
  onUploadNew,
  onShare,
  onVideoEmbedsChange,
  onLinkHotspotsChange,
  onPopUpPanelsChange,
  onPopUpPanelStyleChange,
  onPublicationChange,
  onTableOfContentsChange,
  onSpreadViewChange,
  onImportOutline,
  onBrandingChange,
  onMonetizationChange,
  onLeadCaptureChange,
  onSubscriberAccessCodeChange,
  onMonetizationUnlock,
  onLeadCaptureSubmit,
  onLogoUpload,
  onLogoRemove,
  onPasswordChange,
  onVisibilityChange,
  onContentRatingChange,
  canPasswordProtect = true,
  canVideoEmbeds = true,
  canAnalytics = true,
  canCustomBranding = true,
  canReaderMonetization = true,
  canLeadCapture = true,
  subscriberAccessCode = '',
  stripeConfigured = false,
  onStripeConnect,
  onUpgradeRequest,
  onReplacePdf,
  onRefreshPages,
  pdfActionBusy,
}: FlipbookViewerProps) {
  const bookRef = useRef<HTMLFlipBookRef>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [showPaywall, setShowPaywall] = useState(false)
  const [showLeadCapture, setShowLeadCapture] = useState(false)
  const [leadCaptureDismissed, setLeadCaptureDismissed] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [showThumbnails, setShowThumbnails] = useState(false)
  const { percent: pageTurnVolume, restore: pageTurnRestore, setPercent: setPageTurnVolume } = usePageTurnVolume()
  const [showVideoEditor, setShowVideoEditor] = useState(false)
  const [showPublisherPanel, setShowPublisherPanel] = useState(false)
  const [showReportDialog, setShowReportDialog] = useState(false)
  const [showTocSidebar, setShowTocSidebar] = useState(false)
  const [showPositionPreview, setShowPositionPreview] = useState(false)
  const [positionPageIndex, setPositionPageIndex] = useState(0)
  const [inlinePositionMode, setInlinePositionMode] = useState(false)
  const [selectedEmbedId, setSelectedEmbedId] = useState<string | null>(null)
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null)
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null)
  const [openPopUpPanel, setOpenPopUpPanel] = useState<PopUpPanel | null>(null)
  const [showShareDialog, setShowShareDialog] = useState(false)
  const [showSocialShareDialog, setShowSocialShareDialog] = useState(false)
  const [pendingPassword, setPendingPassword] = useState<string | undefined>()
  const preferSpreadLayout = usePreferSpreadLayout()
  const layoutOverrideRef = useRef<boolean | null>(null)
  const [layoutSpread, setLayoutSpread] = useState(() => preferSpreadForViewport())
  const wasPublishing = useRef(false)
  const initialPageApplied = useRef(false)
  const { play, unlock } = usePageTurnSound(pageTurnVolume)

  // Mobile opens single-page; desktop opens double-page. Manual Page/Spread toggles stick.
  useEffect(() => {
    if (layoutOverrideRef.current !== null) {
      setLayoutSpread(layoutOverrideRef.current)
      return
    }
    setLayoutSpread(preferSpreadLayout)
  }, [preferSpreadLayout, spreadView])

  const isShared = mode === 'shared'
  const isEmbed = mode === 'embed'
  const normalizedLeadCapture = normalizeLeadCapture(leadCapture)
  const leadCaptureActive =
    (isShared || isEmbed) &&
    normalizedLeadCapture.enabled &&
    !leadCaptureUnlocked &&
    !leadCaptureDismissed
  const paywallActive =
    (isShared || isEmbed) && monetization.enabled && !monetizationUnlocked
  let previewLimit = images.length
  if (leadCaptureActive) {
    previewLimit = Math.min(previewLimit, Math.max(1, normalizedLeadCapture.previewPageCount))
  }
  if (paywallActive) {
    previewLimit = Math.min(previewLimit, Math.max(1, monetization.previewPageCount))
  }
  const gateActive = leadCaptureActive || paywallActive
  const visibleImages = gateActive ? images.slice(0, previewLimit) : images
  const searchablePageTexts = gateActive ? pageTexts.slice(0, previewLimit) : pageTexts
  const totalPages = visibleImages.length
  const [sessionPageTexts, setSessionPageTexts] = useState<string[]>(searchablePageTexts)

  useEffect(() => {
    setSessionPageTexts(gateActive ? pageTexts.slice(0, previewLimit) : pageTexts)
  }, [gateActive, pageTexts, previewLimit])

  const handlePageTextsChange = useCallback(
    (texts: string[]) => {
      setSessionPageTexts(texts)
      onPageTextsChange?.(texts)
    },
    [onPageTextsChange],
  )
  const isCoverOrBack =
    layoutSpread && totalPages > 0 && (currentPage === 1 || currentPage === totalPages)
  const usePortraitLayout = !layoutSpread || isCoverOrBack
  const { width, height, viewportWidth, viewportHeight } = useFlipbookDimensions(
    stageRef,
    aspectRatio,
    mode,
    layoutSpread,
    usePortraitLayout,
  )
  const bookWidth = usePortraitLayout ? width : width * 2
  const {
    zoom,
    minZoom,
    maxZoom,
    isZoomed,
    setZoomLevel,
    resetZoom,
    resetPan,
    viewportStyle,
    viewportHandlers,
  } = useFlipbookZoom(bookWidth, height, viewportWidth, viewportHeight)
  const layoutMode = !layoutSpread ? 'single' : isCoverOrBack ? 'cover' : 'spread'
  const bookKey = `${layoutMode}-${width}-${height}-${totalPages}`
  const fillPagesInPlace = mode !== 'editor'
  const revealedPages = useRef(new Set<number>())

  const pageSrc = useCallback(
    (index: number, src: string) => {
      if (!src || src.startsWith('data:')) return src
      const near = Math.abs(index - (currentPage - 1)) <= 3
      if (near || revealedPages.current.has(index)) return src
      return READER_PAGE_PLACEHOLDER
    },
    [currentPage],
  )

  useLayoutEffect(() => {
    if (!fillPagesInPlace) return
    visibleImages.forEach((src, index) => {
      if (!src || src.startsWith('data:')) return
      if (Math.abs(index - (currentPage - 1)) <= 3) revealedPages.current.add(index)
    })
    const root = stageRef.current
    if (!root) return
    const pageNodes = root.querySelectorAll<HTMLElement>('[data-page-index]')
    pageNodes.forEach((page) => {
      const index = Number(page.dataset.pageIndex)
      const src = visibleImages[index]
      if (!src) return
      const next = pageSrc(index, src)
      const img = page.querySelector<HTMLImageElement>('img[data-page-image]')
      if (!img || img.getAttribute('src') === next) return
      img.src = next
    })
  }, [fillPagesInPlace, pageSrc, visibleImages])

  useEffect(() => {
    const start = Math.max(0, currentPage - 1)
    for (let index = start; index < Math.min(visibleImages.length, start + 5); index += 1) {
      const src = visibleImages[index]
      if (!src || src.startsWith('data:')) continue
      const img = new Image()
      img.decoding = 'async'
      img.src = src
    }
  }, [currentPage, visibleImages])

  const { trackPageView, trackLinkClick, trackVideoPlay, trackPaywallImpression, trackPaywallClick, trackLeadCaptureImpression, trackLeadCaptureSubmit } =
    useFlipbookAnalytics(flipbookId, mode)
  const publicPathId = sharePathId || flipbookId

  const handleLayoutChange = useCallback(
    (next: boolean) => {
      layoutOverrideRef.current = next
      setLayoutSpread(next)
      resetZoom()
      // Persist publisher preference only on desktop-sized layouts.
      if (preferSpreadLayout) {
        onSpreadViewChange?.(next)
      }
    },
    [onSpreadViewChange, preferSpreadLayout, resetZoom],
  )

  const openPaywall = useCallback(() => {
    setShowPaywall(true)
    trackPaywallImpression()
  }, [trackPaywallImpression])

  const openLeadCapture = useCallback(() => {
    setShowLeadCapture(true)
    trackLeadCaptureImpression()
  }, [trackLeadCaptureImpression])

  const displayName = displayTitle({ fileName, publication })
  const hasContents = tableOfContents.length > 0

  const syncFlipbookPage = useCallback(() => {
    const target = currentPage - 1
    const attempt = (remaining: number) => {
      const flip = bookRef.current?.pageFlip()
      if (!flip || flip.getPageCount() <= 0) {
        if (remaining > 0) {
          requestAnimationFrame(() => attempt(remaining - 1))
        }
        return
      }
      if (flip.getCurrentPageIndex() !== target) {
        flip.turnToPage(target)
      }
    }
    attempt(12)
  }, [currentPage])

  useEffect(() => {
    syncFlipbookPage()
  }, [bookKey, syncFlipbookPage])

  useEffect(() => {
    syncFlipbookPage()
  }, [zoom, syncFlipbookPage])

  useEffect(() => {
    if (wasPublishing.current && !isPublishing && shareUrl) {
      setShowShareDialog(true)
    }
    wasPublishing.current = isPublishing
  }, [isPublishing, shareUrl])

  const handleFlip = useCallback(
    (e: { data: number }) => {
      const nextPage = e.data + 1
      if (gateActive && nextPage > previewLimit) {
        if (leadCaptureActive) {
          openLeadCapture()
        } else {
          openPaywall()
        }
        window.setTimeout(() => {
          bookRef.current?.pageFlip().flip(previewLimit - 1)
        }, 0)
        setCurrentPage(previewLimit)
        return
      }

      setCurrentPage(nextPage)
      resetPan()
      trackPageView(e.data)
      if (!inlinePositionMode) {
        play()
      }
    },
    [gateActive, inlinePositionMode, leadCaptureActive, openLeadCapture, openPaywall, play, previewLimit, resetPan, trackPageView],
  )

  const flipNext = useCallback(() => {
    if (gateActive && currentPage >= previewLimit) {
      if (leadCaptureActive) {
        openLeadCapture()
      } else {
        openPaywall()
      }
      return
    }
    unlock()
    bookRef.current?.pageFlip().flipNext()
  }, [currentPage, gateActive, leadCaptureActive, openLeadCapture, openPaywall, previewLimit, unlock])

  const flipPrev = useCallback(() => {
    unlock()
    bookRef.current?.pageFlip().flipPrev()
  }, [unlock])

  const goToPage = useCallback(
    (pageIndex: number) => {
      if (gateActive && pageIndex + 1 > previewLimit) {
        if (leadCaptureActive) {
          openLeadCapture()
        } else {
          openPaywall()
        }
        return
      }
      unlock()
      bookRef.current?.pageFlip().flip(pageIndex)
      setCurrentPage(pageIndex + 1)
      resetPan()
      trackPageView(pageIndex)
    },
    [gateActive, leadCaptureActive, openLeadCapture, openPaywall, previewLimit, resetPan, trackPageView, unlock],
  )

  useEffect(() => {
    if (!initialPage || initialPageApplied.current || visibleImages.length === 0) return
    const page = Math.min(Math.max(1, initialPage), totalPages)
    initialPageApplied.current = true
    const timer = window.setTimeout(() => {
      goToPage(page - 1)
    }, 100)
    return () => window.clearTimeout(timer)
  }, [goToPage, initialPage, totalPages, visibleImages.length])

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current
    if (!el) return

    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void el.requestFullscreen()
    }
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return
      }
      if (
        showPositionPreview ||
        showVideoEditor ||
        showShareDialog ||
        showSocialShareDialog ||
        showSearch ||
        showThumbnails ||
        showLeadCapture ||
        showPaywall ||
        showPublisherPanel ||
        showTocSidebar ||
        openPopUpPanel
      ) {
        if (e.key === 'Escape' && openPopUpPanel) {
          setOpenPopUpPanel(null)
        }
        if (e.key === 'Escape' && showThumbnails) {
          setShowThumbnails(false)
        }
        return
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        if (isZoomed) return
        e.preventDefault()
        flipNext()
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        if (isZoomed) return
        e.preventDefault()
        flipPrev()
      } else if (e.key === 'Escape' && inlinePositionMode) {
        setInlinePositionMode(false)
        setSelectedEmbedId(null)
        setSelectedLinkId(null)
        setSelectedPanelId(null)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    flipNext,
    flipPrev,
    inlinePositionMode,
    isZoomed,
    openPopUpPanel,
    showPositionPreview,
    showVideoEditor,
    showShareDialog,
    showSocialShareDialog,
    showSearch,
    showThumbnails,
    showLeadCapture,
    showPaywall,
    showPublisherPanel,
    showTocSidebar,
  ])

  const handleAddVideo = useCallback(
    (embed: VideoEmbed) => {
      onVideoEmbedsChange?.([...videoEmbeds, embed])
    },
    [onVideoEmbedsChange, videoEmbeds],
  )

  const handleRemoveVideo = useCallback(
    (id: string) => {
      onVideoEmbedsChange?.(videoEmbeds.filter((embed) => embed.id !== id))
    },
    [onVideoEmbedsChange, videoEmbeds],
  )

  const handleUpdateEmbed = useCallback(
    (updated: VideoEmbed) => {
      onVideoEmbedsChange?.(
        videoEmbeds.map((embed) => (embed.id === updated.id ? updated : embed)),
      )
    },
    [onVideoEmbedsChange, videoEmbeds],
  )

  const handleUpdateLink = useCallback(
    (updated: LinkHotspot) => {
      onLinkHotspotsChange?.(
        linkHotspots.map((hotspot) => (hotspot.id === updated.id ? updated : hotspot)),
      )
    },
    [onLinkHotspotsChange, linkHotspots],
  )

  const handleUpdatePanel = useCallback(
    (updated: PopUpPanel) => {
      onPopUpPanelsChange?.(
        popUpPanels.map((panel) => (panel.id === updated.id ? updated : panel)),
      )
    },
    [onPopUpPanelsChange, popUpPanels],
  )

  const enterPanelAdjustMode = useCallback(
    (panel: PopUpPanel) => {
      setShowPublisherPanel(false)
      setInlinePositionMode(true)
      setSelectedPanelId(panel.id)
      resetZoom()
      goToPage(panel.pageIndex)
    },
    [goToPage, resetZoom],
  )

  const handleShareClick = useCallback(() => {
    onShare?.(pendingPassword)
  }, [onShare, pendingPassword])

  const handlePasswordChange = useCallback(
    (password: string, enabled: boolean) => {
      setPendingPassword(enabled ? password : undefined)
      onPasswordChange?.(password, enabled)
    },
    [onPasswordChange],
  )

  const togglePositionMode = useCallback(() => {
    setInlinePositionMode((active) => {
      if (active) {
        setSelectedEmbedId(null)
        setSelectedLinkId(null)
        setSelectedPanelId(null)
      } else {
        resetZoom()
      }
      return !active
    })
  }, [resetZoom])

  const enterVideoAdjustMode = useCallback(
    (embed: VideoEmbed) => {
      setShowVideoEditor(false)
      setInlinePositionMode(true)
      setSelectedEmbedId(embed.id)
      resetZoom()
      goToPage(embed.pageIndex)
    },
    [goToPage, resetZoom],
  )

  const overlayContextValue = useMemo(
    () => ({
      videoEmbeds,
      linkHotspots,
      popUpPanels,
      popUpPanelStyle,
      branding,
      interactiveVideos: !inlinePositionMode,
      editableVideos: inlinePositionMode,
      editableLinks: inlinePositionMode,
      editablePanels: inlinePositionMode,
      selectedEmbedId,
      selectedLinkId,
      selectedPanelId,
      onSelectEmbed: setSelectedEmbedId,
      onSelectLink: setSelectedLinkId,
      onSelectPanel: setSelectedPanelId,
      onUpdateEmbed: handleUpdateEmbed,
      onUpdateLink: handleUpdateLink,
      onUpdatePanel: handleUpdatePanel,
      onLinkClick: trackLinkClick,
      onPanelOpen: setOpenPopUpPanel,
      onVideoPlay: trackVideoPlay,
    }),
    [
      branding,
      handleUpdateEmbed,
      handleUpdateLink,
      handleUpdatePanel,
      inlinePositionMode,
      linkHotspots,
      popUpPanelStyle,
      popUpPanels,
      selectedEmbedId,
      selectedLinkId,
      selectedPanelId,
      trackLinkClick,
      trackVideoPlay,
      videoEmbeds,
    ],
  )

  // Keep page element identities stable — react-pageflip remounts HTML on every
  // children change, which breaks drag mid-move if overlays live in page props.
  const pages = useMemo(
    () =>
      visibleImages.map((src, index) => (
        <FlipbookPage
          key={index}
          src={fillPagesInPlace ? pageSrc(index, src) : src}
          pageNumber={index + 1}
          pageIndex={index}
          spreadSpine={spreadSpineForPage(index, totalPages, layoutSpread)}
        />
      )),
    [fillPagesInPlace, layoutSpread, pageSrc, totalPages, visibleImages],
  )

  const overlaysOnCurrentPage =
    videoEmbeds.some((embed) => embed.pageIndex === currentPage - 1) ||
    linkHotspots.some((hotspot) => hotspot.pageIndex === currentPage - 1) ||
    popUpPanels.some((panel) => panel.pageIndex === currentPage - 1)

  return (
    <>
      <div
        ref={containerRef}
        className={[
          'branded-scope flex flex-col items-center',
          isEmbed
            ? 'h-full gap-1.5 overflow-hidden bg-apple-bg p-2'
            : 'h-full min-h-0 gap-1.5 overflow-hidden bg-apple-bg px-3 py-2 [@media(orientation:landscape)_and_(max-height:500px)]:gap-0.5 [@media(orientation:landscape)_and_(max-height:500px)]:px-1 [@media(orientation:landscape)_and_(max-height:500px)]:py-0.5',
        ].join(' ')}
        style={brandingScopeStyle(branding)}
      >
        {!isShared && !isEmbed && !hideChrome && (
          <div className="w-full shrink-0">
            <PublicationHeader
            fileName={fileName}
            publication={publication}
            compact
            editable={mode === 'editor'}
            onTitleChange={
              mode === 'editor' && onPublicationChange
                ? (title) => onPublicationChange({ ...publication, title })
                : undefined
            }
          />
          </div>
        )}

        {isShared && !hideChrome && (
          <div className="w-full shrink-0 [@media(orientation:landscape)_and_(max-height:500px)]:hidden">
            <PublicationHeader fileName={fileName} publication={publication} compact />
          </div>
        )}

        {inlinePositionMode && mode === 'editor' && (
          <div className="flex w-full max-w-xl shrink-0 items-center justify-between gap-3 rounded-full border border-apple-blue/20 bg-apple-blue/8 px-4 py-2 text-sm text-apple-blue">
            <span>
              {overlaysOnCurrentPage
                ? 'Drag blue/green overlays to move · pull the corner to resize'
                : 'Add a video, link, or panel on this page first — then drag to position it'}
            </span>
            <button
              type="button"
              onClick={() => {
                setInlinePositionMode(false)
                setSelectedEmbedId(null)
                setSelectedLinkId(null)
                setSelectedPanelId(null)
              }}
              className="shrink-0 font-medium hover:underline"
            >
              Done
            </button>
          </div>
        )}

        <div
          ref={stageRef}
          className={[
            'flipbook-zoom-viewport flex min-h-0 w-full flex-1 items-center justify-center',
            isZoomed ? 'flipbook-zoom-viewport--active' : '',
          ].join(' ')}
          {...viewportHandlers}
        >
          <div className="flipbook-zoom-layer" style={viewportStyle}>
            <div
              className={[
                'apple-flipbook-frame relative overflow-hidden',
                layoutSpread && !usePortraitLayout ? 'apple-flipbook-frame--spread' : '',
                inlinePositionMode ? 'ring-2 ring-apple-blue/30' : '',
                isZoomed ? 'pointer-events-none' : '',
              ].join(' ')}
              style={{ width: bookWidth, height }}
            >
              <FlipbookOverlayProvider value={overlayContextValue}>
                <HTMLFlipBook
                  key={bookKey}
                  ref={bookRef}
                  className="flipbook"
                  style={{ width: bookWidth, height }}
                  width={width}
                  height={height}
                  size="fixed"
                  minWidth={80}
                  maxWidth={1400}
                  minHeight={80}
                  maxHeight={1400}
                  drawShadow
                  flippingTime={800}
                  usePortrait={usePortraitLayout}
                  startZIndex={0}
                  autoSize={false}
                  maxShadowOpacity={0.5}
                  showCover={layoutSpread && !isCoverOrBack}
                  mobileScrollSupport={!isZoomed}
                  swipeDistance={isZoomed ? 9999 : 30}
                  clickEventForward={!inlinePositionMode && !isZoomed}
                  useMouseEvents={!inlinePositionMode && !isZoomed}
                  onFlip={handleFlip}
                >
                  {pages}
                </HTMLFlipBook>
              </FlipbookOverlayProvider>
            </div>
          </div>
        </div>

        {!hideChrome && (
          <div className="flex w-full max-w-[980px] shrink-0 flex-col items-center gap-1.5 [@media(orientation:landscape)_and_(max-height:500px)]:gap-0.5">
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-1 [@media(orientation:landscape)_and_(max-height:500px)]:hidden">
              <p className="text-xs text-apple-muted">
                {isZoomed
                  ? 'Drag to pan · Reset zoom to 100% to flip pages'
                  : 'Drag corners to flip · Arrow keys to navigate'}
                {mode === 'editor' && inlinePositionMode && ' · Esc to exit position mode'}
                {gateActive && ' · Preview mode'}
                {!isZoomed && videoEmbeds.length > 0 && !inlinePositionMode && ' · Tap videos to play'}
                {!isZoomed && linkHotspots.length > 0 && !inlinePositionMode && ' · Tap links to open'}
                {!isZoomed && popUpPanels.length > 0 && !inlinePositionMode && ' · Tap + buttons for footnotes & specs'}
              </p>
            </div>

            <FlipbookControls
              currentPage={currentPage}
              totalPages={totalPages}
              soundVolume={pageTurnVolume}
              mode={mode}
              isPublishing={isPublishing}
              flipbookId={flipbookId}
              positionMode={inlinePositionMode}
              spreadView={layoutSpread}
              onSpreadViewChange={hideChrome ? undefined : handleLayoutChange}
              hasContents={hasContents}
              zoom={zoom}
              minZoom={minZoom}
              maxZoom={maxZoom}
              onZoomChange={setZoomLevel}
              onZoomReset={resetZoom}
              onPrev={flipPrev}
              onNext={flipNext}
              onGoToPage={goToPage}
              onToggleSound={() => {
                if (pageTurnVolume > 0) {
                  setPageTurnVolume(0)
                  return
                }
                const next = pageTurnRestore || PAGE_TURN_DEFAULT_PERCENT
                setPageTurnVolume(next)
                play(next)
              }}
              onSoundVolumeChange={setPageTurnVolume}
              onSoundVolumePreview={(volume) => play(volume)}
              onUploadNew={onUploadNew}
              onFullscreen={mode === 'editor' ? toggleFullscreen : undefined}
              onAddVideo={
                mode === 'editor'
                  ? () => {
                      if (!canVideoEmbeds) {
                        onUpgradeRequest?.('videoEmbeds', 'Video embeds')
                        return
                      }
                      setShowVideoEditor(true)
                    }
                  : undefined
              }
              onTogglePositionMode={mode === 'editor' ? togglePositionMode : undefined}
              onOpenPositionPreview={
                mode === 'editor'
                  ? () => {
                      setPositionPageIndex(currentPage - 1)
                      setShowPositionPreview(true)
                    }
                  : undefined
              }
              onOpenPublisher={mode === 'editor' ? () => setShowPublisherPanel(true) : undefined}
              onOpenContents={
                hasContents ? () => setShowTocSidebar(true) : undefined
              }
              onOpenSearch={visibleImages.length > 0 ? () => setShowSearch(true) : undefined}
              onOpenThumbnails={
                visibleImages.length > 0 ? () => setShowThumbnails(true) : undefined
              }
              onShare={mode === 'editor' ? handleShareClick : undefined}
              onOpenShareDialog={
                mode === 'editor' && flipbookId
                  ? () => setShowShareDialog(true)
                  : undefined
              }
              onOpenSocialShare={
                flipbookId ? () => setShowSocialShareDialog(true) : undefined
              }
              onReport={
                mode === 'shared' && (flipbookId || publicPathId)
                  ? () => setShowReportDialog(true)
                  : undefined
              }
            />

            {isShared && !branding.hidePlatformChrome && !isCustomDomain && (
              <a
                href="/"
                className="apple-link pb-0.5 text-xs [@media(orientation:landscape)_and_(max-height:500px)]:hidden"
              >
                Create your own mag ›
              </a>
            )}

            {isEmbed && !branding.hidePlatformChrome && (
              <a
                href={publicPathId ? `/view/${publicPathId}` : '/'}
                target="_blank"
                rel="noopener noreferrer"
                className="apple-link pb-0.5 text-xs"
              >
                Open {displayName} ›
              </a>
            )}
          </div>
        )}
      </div>

      {showVideoEditor && mode === 'editor' && (
        <VideoEmbedEditor
          currentPage={currentPage}
          totalPages={totalPages}
          videoEmbeds={videoEmbeds}
          onAdd={handleAddVideo}
          onRemove={handleRemoveVideo}
          onAdjust={enterVideoAdjustMode}
          onClose={() => setShowVideoEditor(false)}
        />
      )}

      {showPublisherPanel && mode === 'editor' && onPublicationChange && onTableOfContentsChange && onLinkHotspotsChange && onPopUpPanelsChange && onPopUpPanelStyleChange && onSpreadViewChange && onBrandingChange && (
        <PublisherPanel
          fileName={fileName}
          totalPages={images.length}
          pageTexts={pageTexts}
          publication={publication}
          tableOfContents={tableOfContents}
          linkHotspots={linkHotspots}
          popUpPanels={popUpPanels}
          popUpPanelStyle={popUpPanelStyle}
          spreadView={spreadView}
          monetization={monetization}
          leadCapture={normalizedLeadCapture}
          hasSubscriberAccess={hasSubscriberAccess}
          subscriberAccessCode={subscriberAccessCode}
          onPublicationChange={onPublicationChange}
          onTableOfContentsChange={onTableOfContentsChange}
          onLinkHotspotsChange={onLinkHotspotsChange}
          onPopUpPanelsChange={onPopUpPanelsChange}
          onPopUpPanelStyleChange={onPopUpPanelStyleChange}
          onPanelPosition={enterPanelAdjustMode}
          onSpreadViewChange={onSpreadViewChange}
          onMonetizationChange={onMonetizationChange}
          onLeadCaptureChange={onLeadCaptureChange}
          onSubscriberAccessCodeChange={onSubscriberAccessCodeChange}
          onImportOutline={() => onImportOutline?.()}
          onClose={() => setShowPublisherPanel(false)}
          flipbookId={flipbookId}
          contentRating={contentRating}
          onContentRatingChange={onContentRatingChange}
          branding={branding}
          onBrandingChange={onBrandingChange}
          onLogoUpload={onLogoUpload}
          onLogoRemove={onLogoRemove}
          canCustomBranding={canCustomBranding}
          canAnalytics={canAnalytics}
          canReaderMonetization={canReaderMonetization}
          canLeadCapture={canLeadCapture}
          stripeConfigured={stripeConfigured}
          onStripeConnect={onStripeConnect}
          onReplacePdf={onReplacePdf}
          onRefreshPages={onRefreshPages}
          pdfActionBusy={pdfActionBusy}
        />
      )}

      {showTocSidebar && hasContents && (
        <TocSidebar
          entries={tableOfContents}
          currentPage={currentPage}
          onGoToPage={goToPage}
          onClose={() => setShowTocSidebar(false)}
        />
      )}

      {showPositionPreview && mode === 'editor' && (
        <VideoPositionEditor
          pageImage={images[positionPageIndex] ?? images[0]}
          pageIndex={positionPageIndex}
          totalPages={totalPages}
          videoEmbeds={videoEmbeds}
          onPageChange={setPositionPageIndex}
          onUpdateEmbed={handleUpdateEmbed}
          onClose={() => setShowPositionPreview(false)}
        />
      )}

      {showShareDialog && flipbookId && (
        <ShareDialog
          shareUrl={shareUrl ?? ''}
          flipbookId={flipbookId}
          fileName={fileName}
          publication={publication}
          branding={branding}
          visibility={visibility}
          isPasswordProtected={isPasswordProtected}
          canPasswordProtect={canPasswordProtect}
          coverPageImage={images[0]}
          onUpgradeRequest={onUpgradeRequest}
          onClose={() => setShowShareDialog(false)}
          onPasswordChange={handlePasswordChange}
          onVisibilityChange={onVisibilityChange ?? (() => {})}
        />
      )}

      {showSocialShareDialog && publicPathId && (
        <SocialShareDialog
          flipbookId={publicPathId}
          fileName={fileName}
          publication={publication}
          branding={branding}
          pageIndex={currentPage - 1}
          pageImage={visibleImages[currentPage - 1] ?? visibleImages[0]}
          pageTexts={pageTexts}
          onClose={() => setShowSocialShareDialog(false)}
        />
      )}

      {showReportDialog && publicPathId && (
        <ReportFlipbookDialog
          flipbookId={publicPathId}
          shareUrl={getShareUrl(publicPathId, branding)}
          onClose={() => setShowReportDialog(false)}
        />
      )}

      {openPopUpPanel && (
        <PopUpPanelModal
          panel={openPopUpPanel}
          popUpPanelStyle={popUpPanelStyle}
          branding={branding}
          onClose={() => setOpenPopUpPanel(null)}
        />
      )}

      {showSearch && visibleImages.length > 0 && (
        <FlipbookSearchPanel
          pageTexts={sessionPageTexts}
          pageImages={visibleImages}
          currentPage={currentPage}
          onGoToPage={goToPage}
          onPageTextsChange={handlePageTextsChange}
          onClose={() => setShowSearch(false)}
        />
      )}

      {showThumbnails && visibleImages.length > 0 && (
        <FlipbookThumbnailsPanel
          pageImages={visibleImages}
          currentPage={currentPage}
          onGoToPage={goToPage}
          onClose={() => setShowThumbnails(false)}
        />
      )}

      {paywallActive && onMonetizationUnlock && (
        <ReaderPaywall
          open={showPaywall}
          fileName={fileName}
          publication={publication}
          monetization={monetization}
          hasSubscriberAccess={hasSubscriberAccess}
          onClose={() => setShowPaywall(false)}
          onCheckoutClick={() => {
            trackPaywallClick()
            setShowPaywall(false)
          }}
          onStripeCheckout={
            flipbookId
              ? async () => {
                  trackPaywallClick()
                  const url = await createStripeCheckout(
                    flipbookId,
                    mode === 'embed' ? 'embed' : 'view',
                  )
                  window.location.href = url
                }
              : undefined
          }
          onUnlock={async (accessCode) => {
            await onMonetizationUnlock(accessCode)
            setShowPaywall(false)
          }}
        />
      )}

      {leadCaptureActive && onLeadCaptureSubmit && (
        <LeadCaptureGate
          open={showLeadCapture}
          fileName={fileName}
          publication={publication}
          leadCapture={normalizedLeadCapture}
          onClose={() => {
            setShowLeadCapture(false)
            if (!normalizedLeadCapture.mandatory) {
              setLeadCaptureDismissed(true)
            }
          }}
          onSubmit={async (email, consent) => {
            await onLeadCaptureSubmit(email, consent)
            trackLeadCaptureSubmit()
            setShowLeadCapture(false)
          }}
        />
      )}
    </>
  )
}
