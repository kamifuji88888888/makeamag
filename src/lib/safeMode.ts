const SAFE_MODE_KEY = 'makeamag.safeMode'
const MATURE_UNLOCK_PREFIX = 'makeamag.matureUnlock.'

/** Issuu-like Safe Mode: on by default; filters mature-tagged magazines. */
export function getSafeModeEnabled(): boolean {
  if (typeof window === 'undefined') return true
  try {
    const raw = window.localStorage.getItem(SAFE_MODE_KEY)
    if (raw === null) return true
    return raw !== '0' && raw !== 'false'
  } catch {
    return true
  }
}

export function setSafeModeEnabled(enabled: boolean) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SAFE_MODE_KEY, enabled ? '1' : '0')
  } catch {
    // Ignore quota / private mode failures.
  }
}

export function hasUnlockedMatureFlipbook(flipbookId: string): boolean {
  if (typeof window === 'undefined' || !flipbookId) return false
  try {
    return window.sessionStorage.getItem(`${MATURE_UNLOCK_PREFIX}${flipbookId}`) === '1'
  } catch {
    return false
  }
}

export function unlockMatureFlipbook(flipbookId: string) {
  if (typeof window === 'undefined' || !flipbookId) return
  try {
    window.sessionStorage.setItem(`${MATURE_UNLOCK_PREFIX}${flipbookId}`, '1')
  } catch {
    // Ignore quota / private mode failures.
  }
}
