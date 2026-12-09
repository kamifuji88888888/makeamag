export interface AiPageSample {
  pageIndex: number
  text: string
}

export interface AiPublicationSuggestion {
  title: string
  publisherName: string
  issueLabel: string
  description: string
}

export interface AiTocSuggestion {
  title: string
  pageIndex: number
}

export interface AiAnalysisResult {
  provider: 'openai' | 'heuristic'
  publication: AiPublicationSuggestion
  tableOfContents: AiTocSuggestion[]
}

export interface AiAnalyzeRequest {
  fileName: string
  pages: AiPageSample[]
  existingTocCount?: number
  publicationContext?: {
    title?: string
    publisherName?: string
    issueLabel?: string
  }
  focus?: 'full' | 'description'
}

export const SOCIAL_PLATFORMS = ['instagram', 'x', 'facebook', 'linkedin'] as const
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]

export interface SocialPostDraft {
  platform: SocialPlatform
  caption: string
}

export interface SocialPostsRequest {
  fileName: string
  pages?: AiPageSample[]
  focusPageIndex?: number
  shareUrl?: string
  publicationContext?: {
    title?: string
    publisherName?: string
    issueLabel?: string
    description?: string
  }
}

export interface SocialPostsResult {
  provider: 'openai' | 'heuristic'
  posts: SocialPostDraft[]
}
