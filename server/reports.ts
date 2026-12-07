import { getDurableStore } from './durableStore.js'

export interface ContentReport {
  id: string
  flipbookId: string
  url: string
  reason: string
  details?: string
  email?: string
  createdAt: string
  userAgent?: string
}

const REPORTS_KEY = 'reports/reports.json'
const MAX_REPORTS = 5000

export function createReportsStore(dataDir: string) {
  const store = getDurableStore(dataDir)

  async function readAll(): Promise<ContentReport[]> {
    const raw = await store.readText(REPORTS_KEY)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as ContentReport[]
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  async function writeAll(reports: ContentReport[]) {
    await store.writeText(REPORTS_KEY, JSON.stringify(reports, null, 2))
  }

  return {
    async addReport(input: {
      flipbookId: string
      url: string
      reason: string
      details?: string
      email?: string
      userAgent?: string
    }): Promise<ContentReport> {
      const reports = await readAll()
      const report: ContentReport = {
        id: `rpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        flipbookId: input.flipbookId.trim(),
        url: input.url.trim().slice(0, 2000),
        reason: input.reason.trim().slice(0, 80),
        createdAt: new Date().toISOString(),
        ...(input.details?.trim() ? { details: input.details.trim().slice(0, 4000) } : {}),
        ...(input.email?.trim() ? { email: input.email.trim().toLowerCase().slice(0, 320) } : {}),
        ...(input.userAgent ? { userAgent: input.userAgent.slice(0, 500) } : {}),
      }
      reports.unshift(report)
      await writeAll(reports.slice(0, MAX_REPORTS))
      return report
    },

    async listReports(limit = 100): Promise<ContentReport[]> {
      const reports = await readAll()
      return reports.slice(0, Math.max(1, Math.min(limit, 500)))
    },
  }
}
