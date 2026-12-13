import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useFlipbookLoader } from '../hooks/useFlipbookLoader'
import { FlipbookViewer } from '../components/FlipbookViewer'
import { LoadingProgress } from '../components/LoadingProgress'
import { MatureContentGate } from '../components/MatureContentGate'
import { PasswordGate } from '../components/PasswordGate'
import { brandingScopeStyle } from '../lib/branding'
import {
  getSafeModeEnabled,
  hasUnlockedMatureFlipbook,
  unlockMatureFlipbook,
} from '../lib/safeMode'
import { displayTitle, sharePathId } from '../../shared/flipbook'
import { useFlipbookDocumentMeta } from '../lib/flipbookDocumentMeta'
import { verifyStripeSession } from '../lib/api'

export function EmbedPage() {
  const { id } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const hideChrome =
    searchParams.get('chrome') === '0' || searchParams.get('chrome') === 'false'
  const { state, handleUnlock, handleMonetizationUnlock, handleLeadCaptureSubmit } = useFlipbookLoader(id)
  const [stripeUnlocked, setStripeUnlocked] = useState(false)
  const [matureUnlocked, setMatureUnlocked] = useState(() =>
    Boolean(id && hasUnlockedMatureFlipbook(id)),
  )

  useEffect(() => {
    setMatureUnlocked(Boolean(id && hasUnlockedMatureFlipbook(id)))
  }, [id])

  const publicPathId =
    state.status === 'ready'
      ? state.shortId
      : state.status === 'locked'
        ? sharePathId(state.meta)
        : id

  useFlipbookDocumentMeta({
    enabled: state.status === 'ready' || state.status === 'locked',
    fileName:
      state.status === 'ready' || state.status === 'locked'
        ? state.status === 'locked'
          ? state.meta.fileName
          : state.fileName
        : '',
    publication:
      state.status === 'ready'
        ? state.publication
        : state.status === 'locked'
          ? state.meta.publication
          : { title: '', publisherName: '', issueLabel: '', description: '' },
    flipbookId: publicPathId,
    visibility:
      state.status === 'ready'
        ? state.visibility
        : state.status === 'locked'
          ? state.meta.visibility
          : 'public',
    contentRating:
      state.status === 'ready'
        ? state.contentRating
        : state.status === 'locked'
          ? state.meta.contentRating
          : 'standard',
    moderationStatus:
      state.status === 'locked' ? state.meta.moderationStatus : 'active',
    isPasswordProtected:
      state.status === 'ready'
        ? state.isPasswordProtected
        : state.status === 'locked'
          ? state.meta.isPasswordProtected
          : false,
    pagePath: publicPathId ? `/embed/${publicPathId}` : undefined,
  })

  useEffect(() => {
    const sessionId = searchParams.get('stripe_session')
    if (!sessionId || !id) return

    void verifyStripeSession(id, sessionId)
      .then(() => {
        setStripeUnlocked(true)
        const next = new URLSearchParams(searchParams)
        next.delete('stripe_session')
        setSearchParams(next, { replace: true })
      })
      .catch(() => {
        const next = new URLSearchParams(searchParams)
        next.delete('stripe_session')
        setSearchParams(next, { replace: true })
      })
  }, [id, searchParams, setSearchParams])

  useEffect(() => {
    document.documentElement.classList.add('embed-route')
    return () => document.documentElement.classList.remove('embed-route')
  }, [])

  if (state.status === 'locked') {
    return (
      <div
        className="branded-scope embed-root flex h-full min-h-[400px] items-center justify-center bg-apple-bg p-4"
        style={brandingScopeStyle(state.meta.branding)}
      >
        <PasswordGate fileName={state.meta.fileName} onUnlock={handleUnlock} />
      </div>
    )
  }

  if (state.status === 'loading') {
    return (
      <div className="embed-root flex h-full min-h-[400px] items-center justify-center bg-apple-bg px-4">
        <LoadingProgress
          progress={state.progress}
          fileName={state.fileName}
          statusLabel={state.statusLabel}
          coverUrl={id ? `/api/flipbooks/${encodeURIComponent(id)}/cover` : undefined}
        />
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="embed-root flex h-full min-h-[400px] flex-col items-center justify-center gap-4 bg-apple-bg px-4 text-center">
        <p className="text-sm text-apple-muted">{state.message}</p>
        <Link to="/" className="apple-link text-sm">
          Create a flipbook ›
        </Link>
      </div>
    )
  }

  const chromeHidden = hideChrome || state.branding.hidePlatformChrome
  const pageParam = Number(searchParams.get('page'))
  const initialPage = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : undefined
  const title = displayTitle({ fileName: state.fileName, publication: state.publication })
  const needsMatureGate =
    state.contentRating === 'mature' &&
    getSafeModeEnabled() &&
    !matureUnlocked &&
    !(id && hasUnlockedMatureFlipbook(id))

  if (needsMatureGate) {
    return (
      <div className="embed-root flex h-full min-h-[400px] items-center justify-center bg-apple-bg px-4">
        <MatureContentGate
          title={title}
          onContinue={() => {
            if (id) unlockMatureFlipbook(id)
            setMatureUnlocked(true)
          }}
        />
      </div>
    )
  }

  return (
    <div
      className="branded-scope embed-root h-full min-h-[400px] bg-apple-bg"
      style={brandingScopeStyle(state.branding)}
    >
      <FlipbookViewer
        images={state.images}
        aspectRatio={state.aspectRatio}
        fileName={state.fileName}
        mode="embed"
        flipbookId={id ?? null}
        sharePathId={publicPathId ?? null}
        videoEmbeds={state.videoEmbeds}
        linkHotspots={state.linkHotspots}
        popUpPanels={state.popUpPanels}
        popUpPanelStyle={state.popUpPanelStyle}
        publication={state.publication}
        tableOfContents={state.tableOfContents}
        spreadView={state.spreadView}
        branding={state.branding}
        monetization={state.monetization}
        leadCapture={state.leadCapture}
        hasSubscriberAccess={state.hasSubscriberAccess}
        monetizationUnlocked={state.monetizationUnlocked || stripeUnlocked}
        leadCaptureUnlocked={state.leadCaptureUnlocked}
        pageTexts={state.pageTexts}
        visibility={state.visibility}
        contentRating={state.contentRating}
        isPasswordProtected={state.isPasswordProtected}
        onMonetizationUnlock={handleMonetizationUnlock}
        onLeadCaptureSubmit={handleLeadCaptureSubmit}
        hideChrome={chromeHidden}
        initialPage={initialPage}
      />
    </div>
  )
}
