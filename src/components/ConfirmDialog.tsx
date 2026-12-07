import { useEffect, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

interface ConfirmDialogProps {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

const cancelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 9999,
  padding: '8px 14px',
  fontSize: 13,
  lineHeight: 1.2,
  color: '#6e6e73',
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  outline: 'none',
}

const confirmStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 9999,
  padding: '10px 20px',
  fontSize: 14,
  lineHeight: 1.2,
  fontWeight: 400,
  color: '#ffffff',
  background: '#0071e3',
  border: 'none',
  cursor: 'pointer',
  outline: 'none',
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
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'rgba(0,0,0,0.4)',
        backdropFilter: 'blur(8px)',
      }}
    >
      <div
        role="presentation"
        style={{ position: 'absolute', inset: 0 }}
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 448,
          borderRadius: 18,
          background: '#ffffff',
          boxShadow: '0 24px 80px rgba(0,0,0,0.18)',
        }}
      >
        <div style={{ padding: '20px 24px' }}>
          <h3
            id="confirm-dialog-title"
            style={{
              margin: 0,
              fontSize: 20,
              fontWeight: 600,
              letterSpacing: '-0.02em',
              color: '#1d1d1f',
            }}
          >
            {title}
          </h3>
          {message ? (
            <p
              style={{
                margin: '12px 0 0',
                fontSize: 15,
                lineHeight: 1.5,
                color: '#6e6e73',
              }}
            >
              {message}
            </p>
          ) : null}
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '16px 24px',
            borderTop: '1px solid rgba(0,0,0,0.1)',
          }}
        >
          <button type="button" onClick={onCancel} style={cancelStyle}>
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} autoFocus style={confirmStyle}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
