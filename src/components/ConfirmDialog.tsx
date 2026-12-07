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
    <div className="apple-modal-overlay fixed inset-0 z-[100] flex items-center justify-center p-4">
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
        className="apple-modal relative z-[1] w-full max-w-md"
      >
        <div className="px-6 py-5">
          <h3
            id="confirm-dialog-title"
            className="text-[1.25rem] font-semibold tracking-tight text-apple-text"
          >
            {title}
          </h3>
          {message ? (
            <p className="mt-3 text-[0.9375rem] leading-relaxed text-apple-muted">{message}</p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-apple-border-light px-6 py-4">
          <button type="button" onClick={onCancel} className="apple-btn-ghost">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} className="apple-btn-primary" autoFocus>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
