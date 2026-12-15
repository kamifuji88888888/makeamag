import { useCallback, useRef, useState } from 'react'

const STORAGE_KEY = 'makeamag.pageTurnVolume'
/** 50% of the slider matches the original flip. 100% is half the previous maximum. */
export const PAGE_TURN_DEFAULT_PERCENT = 50
const MAX_GAIN = 0.15

export interface PageTurnVolume {
  percent: number
  restore: number
}

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return PAGE_TURN_DEFAULT_PERCENT
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function readPageTurnVolume(): PageTurnVolume {
  const fallback = { percent: PAGE_TURN_DEFAULT_PERCENT, restore: PAGE_TURN_DEFAULT_PERCENT }
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as { percent?: number; restore?: number }
    const percent = clampPercent(parsed.percent ?? PAGE_TURN_DEFAULT_PERCENT)
    const restore = clampPercent(parsed.restore ?? PAGE_TURN_DEFAULT_PERCENT) || PAGE_TURN_DEFAULT_PERCENT
    return { percent, restore }
  } catch {
    return fallback
  }
}

function writePageTurnVolume(value: PageTurnVolume) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Ignore quota / private mode failures.
  }
}

export function usePageTurnVolume() {
  const [value, setValue] = useState(readPageTurnVolume)

  const setPercent = useCallback((percent: number) => {
    setValue((prev) => {
      const nextPercent = clampPercent(percent)
      const restore = nextPercent > 0 ? nextPercent : prev.restore || PAGE_TURN_DEFAULT_PERCENT
      const next = { percent: nextPercent, restore }
      writePageTurnVolume(next)
      return next
    })
  }, [])

  return { percent: value.percent, restore: value.restore, setPercent }
}

let sharedContext: AudioContext | null = null

function getAudioContext(): AudioContext {
  if (!sharedContext) {
    sharedContext = new AudioContext()
  }
  return sharedContext
}

function synthesizePageTurn(ctx: AudioContext, percent: number) {
  const duration = 0.18
  const sampleRate = ctx.sampleRate
  const length = Math.floor(sampleRate * duration)
  const buffer = ctx.createBuffer(1, length, sampleRate)
  const data = buffer.getChannelData(0)

  for (let i = 0; i < length; i++) {
    const t = i / length
    const envelope = Math.pow(1 - t, 1.8)
    data[i] = (Math.random() * 2 - 1) * envelope
  }

  const noise = ctx.createBufferSource()
  noise.buffer = buffer

  const bandpass = ctx.createBiquadFilter()
  bandpass.type = 'bandpass'
  bandpass.frequency.setValueAtTime(1200, ctx.currentTime)
  bandpass.frequency.exponentialRampToValueAtTime(400, ctx.currentTime + duration)
  bandpass.Q.value = 0.7

  const highpass = ctx.createBiquadFilter()
  highpass.type = 'highpass'
  highpass.frequency.value = 300

  const gain = ctx.createGain()
  gain.gain.setValueAtTime(Math.max(0.001, (percent / 100) * MAX_GAIN), ctx.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration)

  noise.connect(bandpass)
  bandpass.connect(highpass)
  highpass.connect(gain)
  gain.connect(ctx.destination)

  noise.start()
  noise.stop(ctx.currentTime + duration)
}

export function usePageTurnSound(percent: number) {
  const lastPlayed = useRef(0)
  // react-pageflip often keeps the first onFlip handler, so play() must read
  // the latest volume from a ref instead of a closed-over number.
  const percentRef = useRef(percent)
  percentRef.current = percent

  const play = useCallback((override?: number) => {
    const level = override ?? percentRef.current
    if (level <= 0) return

    const now = Date.now()
    if (now - lastPlayed.current < 120) return
    lastPlayed.current = now

    const ctx = getAudioContext()
    if (ctx.state === 'suspended') {
      void ctx.resume()
    }

    synthesizePageTurn(ctx, level)
  }, [])

  const unlock = useCallback(() => {
    const ctx = getAudioContext()
    if (ctx.state === 'suspended') {
      void ctx.resume()
    }
  }, [])

  return { play, unlock }
}
