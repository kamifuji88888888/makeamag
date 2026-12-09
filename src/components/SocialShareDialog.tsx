import { useEffect, useState } from 'react'
import type { PublicationInfo } from '../../shared/flipbook'
import { displayTitle } from '../../shared/flipbook'
import type { BrandingConfig } from '../../shared/flipbook'
import type { SocialPlatform, SocialPostsResult } from '../../shared/ai'
import { SOCIAL_PLATFORMS } from '../../shared/ai'
import { getSharePageUrl } from '../lib/api'
import { draftSocialPosts, samplePagesForSocialPosts } from '../lib/aiApi'
import {
  buildFacebookShareUrl,
  buildLinkedInShareUrl,
  buildTwitterShareUrl,
  canUseNativeShare,
  downloadPageImage,
  openShareWindow,
  sharePageNative,
} from '../lib/socialShare'

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  instagram: 'Instagram',
  x: 'X',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
}

interface SocialShareDialogProps {
  flipbookId: string | null
  fileName: string
  publication: PublicationInfo
  branding: BrandingConfig
  pageIndex: number
  pageImage: string
  pageTexts?: string[]
  onClose: () => void
}

export function SocialShareDialog({
  flipbookId,
  fileName,
  publication,
  branding,
  pageIndex,
  pageImage,
  pageTexts = [],
  onClose,
}: SocialShareDialogProps) {
  const [platform, setPlatform] = useState<SocialPlatform>('instagram')
  const [captions, setCaptions] = useState<Partial<Record<SocialPlatform, string>>>({})
  const [provider, setProvider] = useState<SocialPostsResult['provider'] | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const title = displayTitle({ fileName, publication })
  const pageUrl = flipbookId ? getSharePageUrl(flipbookId, pageIndex, branding) : null
  const caption = captions[platform] ?? ''
  const imageFilename = `${title.replace(/[^\w.-]+/g, '-').toLowerCase()}-page-${pageIndex + 1}.png`

  async function generate() {
    setLoading(true)
    setError(null)
    setStatus(null)
    try {
      const result = await draftSocialPosts({
        fileName,
        pages: samplePagesForSocialPosts(pageTexts, pageIndex),
        focusPageIndex: pageIndex,
        shareUrl: pageUrl ?? undefined,
        publicationContext: {
          title: publication.title,
          publisherName: publication.publisherName,
          issueLabel: publication.issueLabel,
          description: publication.description,
        },
      })
      const next: Partial<Record<SocialPlatform, string>> = {}
      for (const post of result.posts) next[post.platform] = post.caption
      setCaptions(next)
      setProvider(result.provider)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not draft posts')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void generate()
    // Draft once per open. Regenerate is explicit so edits are not wiped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function copyCaption() {
    if (!caption.trim()) return false
    await navigator.clipboard.writeText(caption)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
    return true
  }

  async function handlePrimary() {
    if (!caption.trim()) return
    setBusy(true)
    setStatus(null)
    try {
      if (platform === 'instagram') {
        await copyCaption()
        if (canUseNativeShare() && pageUrl) {
          await sharePageNative({
            title,
            text: caption,
            url: pageUrl,
            imageSrc: pageImage,
          })
          setStatus('Caption copied. If Instagram left the text out, paste it from your clipboard.')
        } else {
          await downloadPageImage(pageImage, imageFilename)
          setStatus('Caption copied and image saved. Open Instagram, add the image, and paste.')
        }
        return
      }

      if (!pageUrl) {
        await copyCaption()
        setStatus('Caption copied. Publish the magazine to get a link for this post.')
        return
      }

      await copyCaption()
      if (platform === 'x') {
        openShareWindow(buildTwitterShareUrl(pageUrl, caption))
        setStatus('Opened X with this caption. Paste again if the composer trims it.')
      } else if (platform === 'facebook') {
        openShareWindow(buildFacebookShareUrl(pageUrl))
        setStatus('Caption copied. Paste it into the Facebook post — Facebook only takes the link from here.')
      } else {
        openShareWindow(buildLinkedInShareUrl(pageUrl))
        setStatus('Caption copied. Paste it into the LinkedIn post — LinkedIn only takes the link from here.')
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      setStatus(err instanceof Error ? err.message : 'Could not share this post')
    } finally {
      setBusy(false)
    }
  }

  const primaryLabel =
    platform === 'instagram'
      ? canUseNativeShare()
        ? 'Share to Instagram'
        : 'Copy caption & save image'
      : platform === 'x'
        ? 'Post on X'
        : platform === 'facebook'
          ? 'Copy caption & open Facebook'
          : 'Copy caption & open LinkedIn'

  return (
    <div className="apple-modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="apple-modal flex max-h-[90vh] w-full max-w-lg flex-col">
        <div className="flex items-start justify-between border-b border-apple-border-light px-6 py-5">
          <div>
            <h3 className="text-[1.375rem] font-semibold tracking-tight text-apple-text">
              Promote this issue
            </h3>
            <p className="mt-1 text-sm text-apple-muted">
              Posts drafted from your magazine · page {pageIndex + 1}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-apple-muted hover:bg-apple-gray"
            aria-label="Close"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-6 py-6">
          <div className="overflow-hidden rounded-xl border border-apple-border-light bg-apple-gray">
            <img src={pageImage} alt={`Page ${pageIndex + 1}`} className="mx-auto max-h-48 w-full object-contain" />
          </div>

          <div
            className="inline-flex w-full rounded-full border border-apple-border-light bg-apple-gray p-0.5"
            role="tablist"
            aria-label="Social network"
          >
            {SOCIAL_PLATFORMS.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={platform === id}
                onClick={() => {
                  setPlatform(id)
                  setStatus(null)
                }}
                className={[
                  'flex-1 rounded-full px-2 py-1.5 text-xs font-medium transition',
                  platform === id ? 'bg-white text-apple-text shadow-sm' : 'text-apple-muted',
                ].join(' ')}
              >
                {PLATFORM_LABELS[id]}
              </button>
            ))}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <label htmlFor="social-share-message" className="text-sm text-apple-muted">
                {PLATFORM_LABELS[platform]} caption
              </label>
              <button
                type="button"
                onClick={() => void generate()}
                disabled={loading}
                className="text-xs font-medium text-apple-blue disabled:opacity-50"
              >
                {loading ? 'Writing…' : 'Rewrite'}
              </button>
            </div>
            <textarea
              id="social-share-message"
              value={loading ? '' : caption}
              onChange={(event) =>
                setCaptions((current) => ({ ...current, [platform]: event.target.value }))
              }
              placeholder={loading ? 'Writing a post from your magazine…' : 'Caption'}
              rows={8}
              disabled={loading}
              className="apple-input resize-none text-sm leading-relaxed"
            />
            {provider && !loading && (
              <p className="mt-2 text-xs text-apple-muted">
                {provider === 'openai' ? 'Written with AI from your pages.' : 'Drafted from your title and page text.'}{' '}
                Edit anything before you share.
              </p>
            )}
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}
          {status && <p className="text-sm leading-relaxed text-apple-text">{status}</p>}

          <button
            type="button"
            onClick={() => void handlePrimary()}
            disabled={busy || loading || !caption.trim()}
            className="apple-btn-primary w-full"
          >
            {busy ? 'Working…' : primaryLabel}
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void copyCaption()}
              disabled={loading || !caption.trim()}
              className="apple-btn-secondary"
            >
              {copied ? 'Copied' : 'Copy caption'}
            </button>
            <button
              type="button"
              onClick={() => void downloadPageImage(pageImage, imageFilename)}
              disabled={busy}
              className="apple-btn-secondary"
            >
              Download image
            </button>
          </div>

          <p className="text-xs leading-relaxed text-apple-muted">
            Instagram has no website post button, so we copy the caption and hand you the page image.
            X opens with the caption. Facebook and LinkedIn open with the link — paste the copied caption there.
          </p>
        </div>
      </div>
    </div>
  )
}
