import { Link } from 'react-router-dom'
import { setSafeModeEnabled } from '../lib/safeMode'

interface MatureContentGateProps {
  title: string
  onContinue: () => void
}

export function MatureContentGate({ title, onContinue }: MatureContentGateProps) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-apple-bg px-4">
      <div className="apple-card w-full max-w-md p-8 text-center">
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-apple-muted">Safe Mode</p>
        <h1 className="mt-3 text-[1.5rem] font-semibold tracking-tight text-apple-text">
          Mature content ahead
        </h1>
        <p className="mt-3 text-[0.9375rem] leading-relaxed text-apple-muted">
          <span className="font-medium text-apple-text">{title}</span> is marked mature by the
          publisher. Safe Mode hides adult content unless you choose to continue.
        </p>
        <div className="mt-8 flex flex-col gap-3">
          <button type="button" onClick={onContinue} className="apple-btn-primary w-full">
            Continue
          </button>
          <button
            type="button"
            onClick={() => {
              setSafeModeEnabled(false)
              onContinue()
            }}
            className="apple-btn-secondary w-full"
          >
            Continue and turn off Safe Mode
          </button>
          <Link to="/" className="apple-btn-ghost w-full">
            Go back
          </Link>
        </div>
        <p className="mt-6 text-xs leading-relaxed text-apple-muted">
          See our{' '}
          <Link to="/guidelines" className="apple-link">
            content guidelines
          </Link>{' '}
          for what is allowed on MakeAMag.
        </p>
      </div>
    </div>
  )
}
