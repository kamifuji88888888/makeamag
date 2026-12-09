import type {
  AiAnalysisResult,
  AiAnalyzeRequest,
  AiPageSample,
  SocialPostsRequest,
  SocialPostsResult,
} from '../../shared/ai'

const API_BASE = '/api'

export async function fetchAiConfig(): Promise<{ enabled: boolean; provider: 'openai' | 'heuristic' }> {
  const response = await fetch(`${API_BASE}/ai/config`)
  if (!response.ok) {
    return { enabled: true, provider: 'heuristic' }
  }
  return response.json() as Promise<{ enabled: boolean; provider: 'openai' | 'heuristic' }>
}

export async function analyzePublication(request: AiAnalyzeRequest): Promise<AiAnalysisResult> {
  const response = await fetch(`${API_BASE}/ai/analyze-publication`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? 'Failed to analyze publication')
  }

  return response.json() as Promise<AiAnalysisResult>
}

export function samplePagesForSocialPosts(
  pageTexts: string[],
  focusPageIndex: number,
): AiPageSample[] {
  const indexes = new Set<number>()
  if (pageTexts.length > 0) indexes.add(0)
  if (focusPageIndex >= 0 && focusPageIndex < pageTexts.length) indexes.add(focusPageIndex)
  const step = Math.max(1, Math.floor(pageTexts.length / 6))
  for (let index = 0; index < pageTexts.length && indexes.size < 8; index += step) {
    indexes.add(index)
  }

  return [...indexes]
    .sort((a, b) => a - b)
    .map((pageIndex) => ({
      pageIndex,
      text: (pageTexts[pageIndex] ?? '').trim().slice(0, 900),
    }))
    .filter((page) => page.text.length > 0)
}

export async function draftSocialPosts(request: SocialPostsRequest): Promise<SocialPostsResult> {
  const response = await fetch(`${API_BASE}/ai/social-posts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    throw new Error(body.error ?? 'Failed to draft social posts')
  }

  return response.json() as Promise<SocialPostsResult>
}
