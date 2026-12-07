import { useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { reportFlipbook } from '../lib/api'

const REASONS = [
  { id: 'explicit', label: 'Pornography or sexually explicit content' },
  { id: 'illegal', label: 'Illegal or harmful content' },
  { id: 'copyright', label: 'Copyright or IP infringement' },
  { id: 'harassment', label: 'Harassment, hate, or abuse' },
  { id: 'other', label: 'Other policy violation' },
] as const

interface ReportFlipbookDialogProps {
  flipbookId: string
  shareUrl: string
  onClose: () => void
}

export function ReportFlipbookDialog({ flipbookId, shareUrl, onClose }: ReportFlipbookDialogProps) {
  const [reason, setReason] = useState<(typeof REASONS)[number]['id']>('explicit')
  const [details, setDetails] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await reportFlipbook({
        flipbookId,
        url: shareUrl,
        reason,
        details: details.trim(),
        email: email.trim() || undefined,
      })
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report')
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className="apple-modal-overlay fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="apple-modal w-full max-w-md">
        <div className="flex items-center justify-between border-b border-apple-border-light px-6 py-4">
          <h3 className="text-[1.25rem] font-semibold tracking-tight text-apple-text">Report content</h3>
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

        {done ? (
          <div className="px-6 py-6">
            <p className="text-[0.9375rem] leading-relaxed text-apple-muted">
              Thanks — we received your report and will review it. Formal copyright claims should still
              use our DMCA process.
            </p>
            <button type="button" onClick={onClose} className="apple-btn-primary mt-6 w-full">
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="px-6 py-5">
            <p className="text-sm leading-relaxed text-apple-muted">
              Reports help us enforce our content guidelines. False or abusive reports may be ignored.
            </p>
            <fieldset className="mt-5 space-y-2">
              <legend className="mb-2 text-sm text-apple-muted">Reason</legend>
              {REASONS.map((item) => (
                <label key={item.id} className="flex cursor-pointer items-start gap-2 text-sm text-apple-text">
                  <input
                    type="radio"
                    name="report-reason"
                    value={item.id}
                    checked={reason === item.id}
                    onChange={() => setReason(item.id)}
                    className="mt-0.5"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </fieldset>
            <label className="mt-5 block text-sm text-apple-muted" htmlFor="report-details">
              Details (optional)
            </label>
            <textarea
              id="report-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              rows={3}
              className="apple-input mt-2"
              placeholder="What should we know?"
            />
            <label className="mt-4 block text-sm text-apple-muted" htmlFor="report-email">
              Email (optional)
            </label>
            <input
              id="report-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="apple-input mt-2"
              placeholder="you@example.com"
            />
            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={onClose} className="apple-btn-ghost">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="apple-btn-primary disabled:opacity-50">
                {busy ? 'Sending…' : 'Submit report'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  )
}
