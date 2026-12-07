import { useEffect } from 'react'
import { createPortal } from 'react-dom'

interface ConfirmDialogProps {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'OK',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        aria-label="Dismiss"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="relative z-[1] w-full max-w-md rounded-[18px] bg-white shadow-[0_24px_80px_rgb(0_0_0_/_0.18)]"
      >
        <div className="px-6 py-5">
          <h3
            id="confirm-dialog-title"
            className="text-[1.25rem] font-semibold tracking-tight text-[#1d1d1f]"
          >
            {title}
          </h3>
          {message ? (
            <p className="mt-3 text-[0.9375rem] leading-relaxed text-[#6e6e73]">{message}</p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-black/10 px-6 py-4">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center justify-center rounded-full px-3.5 py-2 text-[0.8125rem] text-[#6e6e73] outline-none transition hover:bg-black/[0.04] hover:text-[#1d1d1f] focus-visible:ring-2 focus-visible:ring-[#0071e3]/40"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            autoFocus
            className="inline-flex items-center justify-center rounded-full bg-[#0071e3] px-5 py-2.5 text-[0.875rem] text-white outline-none transition hover:bg-[#0077ed] focus-visible:ring-2 focus-visible:ring-[#0071e3]/40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
