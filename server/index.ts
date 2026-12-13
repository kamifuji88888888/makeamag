import cors from 'cors'
import 'dotenv/config'
import express from 'express'
import multer from 'multer'
import path from 'path'
import { fileURLToPath } from 'url'
import type { AnalyticsEventInput } from '../shared/analytics.js'
import type {
  BrandingConfig,
  ContentRating,
  FlipbookStoredMeta,
  FlipbookVisibility,
  LeadCaptureConfig,
  LinkHotspot,
  ModerationStatus,
  MonetizationConfig,
  PopUpPanel,
  PopUpPanelStyle,
  PublicationInfo,
  TocEntry,
  VideoEmbed,
} from '../shared/flipbook.js'
import { createShortId, isLikelyShortId } from '../shared/shortId.js'
import {
  DEFAULT_BRANDING,
  DEFAULT_CONTENT_RATING,
  DEFAULT_LEAD_CAPTURE,
  DEFAULT_MODERATION_STATUS,
  DEFAULT_MONETIZATION,
  DEFAULT_PUBLICATION,
  isFlipbookPubliclyAvailable,
  isValidDomain,
  normalizeBranding,
  normalizeContentRating,
  normalizeLeadCapture,
  normalizeModerationStatus,
  normalizeMonetization,
  normalizePopUpPanelStyle,
  normalizePopUpPanels,
  normalizePublication,
  normalizeVisibility,
  sharePathId,
  toPublicMeta,
} from '../shared/flipbook.js'
import { MAX_PDF_UPLOAD_BYTES, getPlan, maxPdfUploadBytes, parsePlanId } from '../shared/plans.js'
import {
  clearSessionCookie,
  createAccessToken,
  createLeadCaptureToken,
  createMagicLinkToken,
  createMonetizationToken,
  createPasswordResetToken,
  createSessionToken,
  extractBearerToken,
  hashPassword,
  readSessionFromRequest,
  setSessionCookie,
  verifyAccessToken,
  verifyMagicLinkToken,
  verifyMonetizationToken,
  verifyPassword,
  verifyPasswordResetToken,
} from './auth.js'
import { sendMagicLinkEmail, sendPasswordResetEmail, isAuthEmailEnabled, isMagicLinkEnabled, authEmailProvider } from './email.js'
import { createUsersStore, type UserRecord } from './users.js'
import { createDomainRegistry } from './domains.js'
import { createAnalyticsStore } from './analytics.js'
import { createLeadsStore, isValidLeadEmail } from './leads.js'
import { createReportsStore } from './reports.js'
import { createStorage } from './storage/index.js'
import { createShortIdRegistry } from './shortIds.js'
import { buildAdminMetrics, isAdminAuthorized } from './adminMetrics.js'
import { createBillingStore, isBillingConfigured } from './billing.js'
import {
  founderBillingStatus,
  isPlanOverrideEmail,
  planOverrideEmails,
} from './founderAccess.js'
import { aiProvider, analyzePublication, draftSocialPosts } from './ai.js'
import type { AiAnalyzeRequest, SocialPostsRequest } from '../shared/ai.js'
import {
  buildShareMetaTags,
  injectShareMetaHtml,
  readIndexHtml,
} from './shareMeta.js'
import {
  createReaderCheckoutSession,
  createStripeConnectLink,
  isStripeConfigured,
  refreshStripeConnectLink,
  syncStripePrice,
  verifyStripeCheckoutSession,
} from './stripe.js'
import { createPageImageQueue } from './pageImages.js'

const clientUrl = process.env.CLIENT_URL ?? 'http://localhost:5173'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, 'data')
const PORT = Number(process.env.PORT) || 3001
const isProduction = process.env.NODE_ENV === 'production'
const storage = createStorage()
const pageImages = createPageImageQueue(storage)
const domains = createDomainRegistry(DATA_DIR)
const shortIds = createShortIdRegistry(DATA_DIR)
const analytics = createAnalyticsStore(DATA_DIR)
const leads = createLeadsStore(DATA_DIR)
const reports = createReportsStore(DATA_DIR)
const users = createUsersStore(DATA_DIR)

function respondIfUnavailable(
  meta: FlipbookStoredMeta,
  res: { status: (code: number) => { json: (body: unknown) => void } },
  session?: ReturnType<typeof readSessionFromRequest>,
): boolean {
  if (isFlipbookPubliclyAvailable(meta)) return false
  if (session && canEditFlipbook(meta, session)) return false
  res.status(404).json({ error: 'This magazine is unavailable' })
  return true
}

async function allocateUniqueShortId(): Promise<string> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = createShortId()
    if (await shortIds.isTaken(candidate)) continue
    const existing = await storage.readMeta(candidate)
    if (existing) continue
    return candidate
  }
  throw new Error('Could not allocate a unique short id')
}

/** Resolve by storage id or short public id; assign a short id to legacy UUID flipbooks. */
async function resolveFlipbookMeta(idOrShort: string): Promise<FlipbookStoredMeta | null> {
  const key = idOrShort.trim()
  if (!key) return null

  let meta = await storage.readMeta(key)
  if (!meta && isLikelyShortId(key)) {
    const canonicalId = await shortIds.resolve(key)
    if (canonicalId) {
      meta = await storage.readMeta(canonicalId)
    }
  }
  if (!meta) return null

  if (meta.shortId?.trim()) {
    if (meta.shortId !== meta.id) {
      await shortIds.assign(meta.shortId, meta.id)
    }
    return meta
  }

  // Legacy UUID flipbooks: mint a short public id and keep the long storage id.
  const shortId = meta.id.length <= 12 && isLikelyShortId(meta.id) ? meta.id : await allocateUniqueShortId()
  const updated: FlipbookStoredMeta = { ...meta, shortId }
  await storage.saveMeta(updated)
  if (shortId !== updated.id) {
    await shortIds.assign(shortId, updated.id)
  }
  return updated
}

const billing = createBillingStore(DATA_DIR, {
  async matchPlanOverride(accountId) {
    const accountUser = await users.findByBillingAccountId(accountId)
    if (accountUser && isPlanOverrideEmail(accountUser.email)) {
      return true
    }

    for (const email of planOverrideEmails()) {
      const user = await users.findByEmail(email)
      if (user?.billingAccountId === accountId) {
        return true
      }
    }
    return false
  },
})

const app = express()
app.use(cors())
app.use((req, res, next) => {
  if (req.path.startsWith('/embed/') || req.path.startsWith('/view/')) {
    const ancestors = process.env.FRAME_ANCESTORS ?? '*'
    res.setHeader('Content-Security-Policy', `frame-ancestors ${ancestors}`)
  }
  next()
})

app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    await billing.handleWebhook(req.body as Buffer, req.headers['stripe-signature'] as string | undefined)
    res.json({ received: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Webhook handling failed'
    res.status(400).json({ error: message })
  }
})

app.use(express.json({ limit: '1mb' }))

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true)
    } else {
      cb(new Error('Only PDF files are allowed'))
    }
  },
})

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.mimetype)) {
      cb(null, true)
    } else {
      cb(new Error('Logo must be PNG, JPG, WebP, or SVG'))
    }
  },
})

const coverUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)) {
      cb(null, true)
    } else {
      cb(new Error('Cover must be PNG, JPG, or WebP'))
    }
  },
})

function canEditFlipbook(
  meta: FlipbookStoredMeta,
  session: ReturnType<typeof readSessionFromRequest>,
): boolean {
  if (!meta.ownerId && !meta.ownerEmail) return true
  if (!session) return false
  if (meta.ownerId && session.userId === meta.ownerId) return true
  if (meta.ownerEmail && session.email.trim().toLowerCase() === meta.ownerEmail.trim().toLowerCase()) {
    return true
  }
  return false
}

async function attachOwnerToMeta(
  meta: FlipbookStoredMeta,
  session: NonNullable<ReturnType<typeof readSessionFromRequest>>,
): Promise<FlipbookStoredMeta> {
  const email = session.email.trim().toLowerCase()
  const needsUpdate =
    meta.ownerId !== session.userId || (meta.ownerEmail?.trim().toLowerCase() ?? '') !== email
  if (!needsUpdate) return meta
  const updated: FlipbookStoredMeta = {
    ...meta,
    ownerId: session.userId,
    ownerEmail: email,
  }
  await storage.saveMeta(updated)
  return updated
}

function billingAccountForSession(
  session: ReturnType<typeof readSessionFromRequest>,
  fallback?: string,
): string {
  if (session?.billingAccountId) return session.billingAccountId
  return fallback?.trim() || ''
}

function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function parsePageCount(raw: unknown): number | undefined {
  const value = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN
  if (!Number.isFinite(value) || value < 1 || value > 10_000) return undefined
  return Math.floor(value)
}

function canAccessPdf(
  meta: FlipbookStoredMeta,
  req: express.Request,
  session: ReturnType<typeof readSessionFromRequest>,
): boolean {
  if (!meta.passwordHash) return true
  if (canEditFlipbook(meta, session)) return true
  const headerToken = extractBearerToken(req.headers.authorization)
  const queryToken = typeof req.query.t === 'string' ? req.query.t : null
  const token = headerToken ?? queryToken
  return token ? verifyAccessToken(token, meta.id) : false
}

async function syncBrandingDomain(meta: FlipbookStoredMeta) {
  const branding = normalizeBranding(meta.branding)
  meta.branding = branding
  if (branding.customDomain) {
    await domains.assign(meta.id, branding.customDomain)
  } else {
    await domains.clear(meta.id)
  }
}

app.get('/api/host-context', async (req, res) => {
  const host = req.hostname.toLowerCase()
  const canonical = (process.env.CANONICAL_HOST ?? '').toLowerCase()

  if (host === 'localhost' || host === '127.0.0.1') {
    res.json({ type: 'editor' })
    return
  }

  if (canonical && host === canonical) {
    res.json({ type: 'editor' })
    return
  }

  const flipbookId = await domains.resolve(host)
  if (flipbookId) {
    res.json({ type: 'flipbook', flipbookId })
    return
  }

  res.json({ type: 'editor' })
})

function startUserSession(res: express.Response, user: UserRecord) {
  const sessionToken = createSessionToken({
    userId: user.id,
    email: user.email,
    billingAccountId: user.billingAccountId,
  })
  setSessionCookie(res, sessionToken, isProduction)
  return users.toPublic(user)
}

app.get('/api/auth/config', (_req, res) => {
  res.json({
    magicLinkEnabled: isMagicLinkEnabled(),
    passwordResetEnabled: isAuthEmailEnabled(),
    emailProvider: authEmailProvider(),
  })
})

app.get('/api/ai/config', (_req, res) => {
  res.json({
    enabled: true,
    provider: aiProvider(),
  })
})

app.post('/api/ai/analyze-publication', async (req, res) => {
  try {
    const body = req.body as AiAnalyzeRequest
    const result = await analyzePublication(body)
    res.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to analyze publication'
    res.status(400).json({ error: message })
  }
})

app.post('/api/ai/social-posts', async (req, res) => {
  try {
    const body = req.body as SocialPostsRequest
    const result = await draftSocialPosts(body)
    res.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to draft social posts'
    res.status(400).json({ error: message })
  }
})

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, billingAccountId } = req.body as {
      email?: string
      password?: string
      billingAccountId?: string
    }
    if (!email?.trim() || !password) {
      res.status(400).json({ error: 'Email and password are required' })
      return
    }

    const user = await users.createWithPassword(email, password, billingAccountId?.trim())
    res.status(201).json({ user: startUserSession(res, user) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create account'
    const status = message.includes('already exists') ? 409 : 400
    res.status(status).json({ error: message })
  }
})

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body as { email?: string; password?: string }
    if (!email?.trim() || !password) {
      res.status(400).json({ error: 'Email and password are required' })
      return
    }

    const user = await users.authenticateWithPassword(email.trim(), password)
    if (user === 'no-password') {
      res.status(401).json({
        error:
          'No password is set for this account. Use "Email me a sign-in link" below, or reset your password to create one.',
        code: 'no_password',
      })
      return
    }
    if (user === 'invalid') {
      res.status(401).json({ error: 'Incorrect email or password', code: 'invalid_credentials' })
      return
    }

    res.json({ user: startUserSession(res, user) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to sign in'
    res.status(500).json({ error: message })
  }
})

app.post('/api/auth/magic-link', async (req, res) => {
  try {
    if (!isMagicLinkEnabled() && process.env.NODE_ENV === 'production') {
      res.status(503).json({ error: 'Email sign-in is not enabled on this server' })
      return
    }

    const { email } = req.body as {
      email?: string
    }
    if (!email?.trim() || !email.includes('@')) {
      res.status(400).json({ error: 'A valid email address is required' })
      return
    }

    const token = createMagicLinkToken(email)
    const delivery = await sendMagicLinkEmail(email.trim(), token)
    res.json({
      ok: true,
      delivered: delivery.delivered,
      ...(delivery.devLink ? { devLink: delivery.devLink } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to send sign-in link'
    res.status(500).json({ error: message })
  }
})

app.post('/api/auth/verify', async (req, res) => {
  try {
    const { token, billingAccountId } = req.body as {
      token?: string
      billingAccountId?: string
    }
    if (!token?.trim()) {
      res.status(400).json({ error: 'Sign-in token is required' })
      return
    }

    const email = verifyMagicLinkToken(token.trim())
    if (!email) {
      res.status(400).json({ error: 'This sign-in link is invalid or has expired' })
      return
    }

    const user = await users.findOrCreate(email, billingAccountId?.trim())
    res.json({ user: startUserSession(res, user) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to verify sign-in link'
    res.status(500).json({ error: message })
  }
})

app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    if (!isAuthEmailEnabled() && process.env.NODE_ENV === 'production') {
      res.status(503).json({
        error:
          'Password reset email is not configured yet. Set AUTH_EMAIL_FROM and AWS credentials for Amazon SES, then redeploy.',
      })
      return
    }

    const { email } = req.body as { email?: string }
    if (!email?.trim() || !email.includes('@')) {
      res.status(400).json({ error: 'A valid email address is required' })
      return
    }

    const normalized = email.trim().toLowerCase()
    const token = createPasswordResetToken(normalized)
    const delivery = await sendPasswordResetEmail(normalized, token)
    res.json({
      ok: true,
      delivered: delivery.delivered,
      ...(delivery.devLink ? { devLink: delivery.devLink } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to send password reset email'
    res.status(500).json({ error: message })
  }
})

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { token, password } = req.body as { token?: string; password?: string }
    if (!token?.trim()) {
      res.status(400).json({ error: 'Reset token is required' })
      return
    }
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters' })
      return
    }

    const email = verifyPasswordResetToken(token.trim())
    if (!email) {
      res.status(400).json({ error: 'This reset link is invalid or has expired' })
      return
    }

    const existing = await users.findByEmail(email)
    if (!existing) {
      await users.findOrCreate(email)
    }

    const user = await users.updatePassword(email, password)
    if (!user) {
      res.status(400).json({ error: 'This reset link is invalid or has expired' })
      return
    }

    res.json({ user: startUserSession(res, user) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to reset password'
    res.status(500).json({ error: message })
  }
})

app.get('/api/auth/me', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!session) {
    res.status(401).json({ error: 'Not signed in' })
    return
  }

  const user = await users.findById(session.userId)
  if (!user) {
    clearSessionCookie(res, isProduction)
    res.status(401).json({ error: 'Not signed in' })
    return
  }

  res.json({ user: users.toPublic(user) })
})

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res, isProduction)
  res.status(204).end()
})

app.get('/api/auth/flipbooks', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!session) {
    res.status(401).json({ error: 'Sign in to view your published flipbooks' })
    return
  }

  const sessionEmail = session.email.trim().toLowerCase()
  const all = await storage.listAllMeta()
  const owned: Array<{
    id: string
    shortId?: string
    fileName: string
    createdAt: string
    publication: FlipbookStoredMeta['publication']
    isPasswordProtected: boolean
    visibility: FlipbookStoredMeta['visibility']
    pageCount?: number
  }> = []

  for (const meta of all) {
    const emailMatch =
      Boolean(meta.ownerEmail) && meta.ownerEmail!.trim().toLowerCase() === sessionEmail
    const idMatch = meta.ownerId === session.userId

    let isOwner = idMatch || emailMatch

    // After ephemeral user-store wipes, magazines keep a dead ownerId. Founders can reclaim those.
    if (!isOwner && isPlanOverrideEmail(sessionEmail)) {
      const ownerMissing = !meta.ownerId && !meta.ownerEmail
      const ownerGone = meta.ownerId ? !(await users.findById(meta.ownerId)) : false
      if (ownerMissing || ownerGone) {
        const claimed = await attachOwnerToMeta(meta, session)
        owned.push({
          id: claimed.id,
          shortId: claimed.shortId,
          fileName: claimed.fileName,
          createdAt: claimed.createdAt,
          publication: claimed.publication,
          isPasswordProtected: claimed.isPasswordProtected,
          visibility: claimed.visibility,
          ...(typeof claimed.pageCount === 'number' && claimed.pageCount > 0
            ? { pageCount: claimed.pageCount }
            : {}),
        })
        continue
      }
    }

    if (!isOwner) continue

    const attached = await attachOwnerToMeta(meta, session)
    owned.push({
      id: attached.id,
      shortId: attached.shortId,
      fileName: attached.fileName,
      createdAt: attached.createdAt,
      publication: attached.publication,
      isPasswordProtected: attached.isPasswordProtected,
      visibility: attached.visibility,
      ...(typeof attached.pageCount === 'number' && attached.pageCount > 0
        ? { pageCount: attached.pageCount }
        : {}),
    })
  }

  owned.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  res.json({ flipbooks: owned })
})

app.post('/api/flipbooks', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'PDF file is required' })
      return
    }

    const planId = parsePlanId(req.body.planId)
    const uploadLimit = maxPdfUploadBytes(planId)
    if (req.file.size > uploadLimit) {
      res.status(413).json({
        error: `PDF exceeds your ${getPlan(planId).name} plan limit of ${getPlan(planId).limits.maxPdfUploadMb} MB. Upgrade for larger uploads.`,
      })
      return
    }

    const id = await allocateUniqueShortId()
    let videoEmbeds: VideoEmbed[] = []
    if (req.body.videoEmbeds) {
      videoEmbeds = JSON.parse(req.body.videoEmbeds) as VideoEmbed[]
    }

    const password = typeof req.body.password === 'string' ? req.body.password.trim() : ''
    const publication = normalizePublication(
      parseJsonField<Partial<PublicationInfo>>(req.body.publication, DEFAULT_PUBLICATION),
    )
    const tableOfContents = parseJsonField<TocEntry[]>(req.body.tableOfContents, [])
    const linkHotspots = parseJsonField<LinkHotspot[]>(req.body.linkHotspots, [])
    const popUpPanels = normalizePopUpPanels(parseJsonField<PopUpPanel[]>(req.body.popUpPanels, []))
    const popUpPanelStyle = normalizePopUpPanelStyle(
      parseJsonField<Partial<PopUpPanelStyle>>(req.body.popUpPanelStyle, undefined),
    )
    const spreadView = req.body.spreadView === 'true' || req.body.spreadView === true
    const branding = normalizeBranding(
      parseJsonField<Partial<BrandingConfig>>(req.body.branding, DEFAULT_BRANDING),
    )
    const monetization = normalizeMonetization(
      parseJsonField<Partial<MonetizationConfig>>(req.body.monetization, DEFAULT_MONETIZATION),
    )
    const leadCapture = normalizeLeadCapture(
      parseJsonField<Partial<LeadCaptureConfig>>(req.body.leadCapture, DEFAULT_LEAD_CAPTURE),
    )
    const subscriberAccessCode =
      typeof req.body.subscriberAccessCode === 'string' ? req.body.subscriberAccessCode.trim() : ''
    const visibility = normalizeVisibility(
      typeof req.body.visibility === 'string' ? req.body.visibility : undefined,
    )
    const contentRating = normalizeContentRating(
      typeof req.body.contentRating === 'string' ? req.body.contentRating : undefined,
    )
    const pageCount = parsePageCount(req.body.pageCount)
    const session = readSessionFromRequest(req)
    const billingAccountId = billingAccountForSession(
      session,
      typeof req.body.billingAccountId === 'string' ? req.body.billingAccountId : '',
    )
    const pdfKey = await storage.savePdf(id, req.file.buffer)

    const meta: FlipbookStoredMeta = {
      id,
      shortId: id,
      fileName: req.file.originalname,
      createdAt: new Date().toISOString(),
      videoEmbeds,
      publication,
      tableOfContents,
      linkHotspots,
      popUpPanels,
      popUpPanelStyle,
      spreadView,
      branding,
      monetization,
      leadCapture,
      visibility,
      contentRating,
      moderationStatus: DEFAULT_MODERATION_STATUS,
      pdfKey,
      pdfSizeBytes: req.file.size,
      ...(pageCount ? { pageCount } : {}),
      ...(billingAccountId ? { billingAccountId } : {}),
      ...(session
        ? {
            ownerId: session.userId,
            ownerEmail: session.email.trim().toLowerCase(),
          }
        : {}),
      isPasswordProtected: Boolean(password),
      hasSubscriberAccess: Boolean(subscriberAccessCode),
      ...(password ? { passwordHash: await hashPassword(password) } : {}),
      ...(subscriberAccessCode
        ? { subscriberAccessHash: await hashPassword(subscriberAccessCode) }
        : {}),
    }

    await storage.saveMeta(meta)
    await syncBrandingDomain(meta)
    await pageImages.hold(meta.id)
    res.status(201).json(toPublicMeta(await storage.readMeta(meta.id) ?? meta))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upload failed'
    res.status(500).json({ error: message })
  }
})

app.get('/api/flipbooks/:id', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }
  const session = readSessionFromRequest(req)
  if (respondIfUnavailable(meta, res, session)) return
  if (!meta.pdfSizeBytes) {
    try {
      meta.pdfSizeBytes = await storage.pdfByteSize(meta.id)
      await storage.saveMeta(meta)
    } catch {
      // Size is only used to cache rendered pages. The reader still opens without it.
    }
  }
  res.json(toPublicMeta(meta))
})

app.post('/api/flipbooks/:id/unlock', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }
  if (respondIfUnavailable(meta, res, readSessionFromRequest(req))) return

  if (!meta.passwordHash) {
    res.json({ accessToken: createAccessToken(meta.id) })
    return
  }

  const { password } = req.body as { password?: string }
  if (!password || !(await verifyPassword(password, meta.passwordHash))) {
    res.status(401).json({ error: 'Incorrect password' })
    return
  }

  res.json({ accessToken: createAccessToken(meta.id) })
})

app.post('/api/flipbooks/:id/monetization-unlock', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  if (!meta.subscriberAccessHash) {
    res.status(400).json({ error: 'Subscriber access is not configured for this flipbook' })
    return
  }

  const { accessCode } = req.body as { accessCode?: string }
  if (!accessCode || !(await verifyPassword(accessCode.trim(), meta.subscriberAccessHash))) {
    res.status(401).json({ error: 'Incorrect access code' })
    return
  }

  res.json({ accessToken: createMonetizationToken(meta.id) })
})

app.post('/api/flipbooks/:id/lead-capture', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const leadCapture = normalizeLeadCapture(meta.leadCapture)
  if (!leadCapture.enabled) {
    res.status(400).json({ error: 'Lead capture is not enabled for this flipbook' })
    return
  }

  const { email, consent } = req.body as { email?: string; consent?: boolean }
  if (!email?.trim() || !isValidLeadEmail(email)) {
    res.status(400).json({ error: 'A valid email address is required' })
    return
  }

  if (!consent) {
    res.status(400).json({ error: 'Consent is required to continue' })
    return
  }

  const referrer = typeof req.headers.referer === 'string' ? req.headers.referer : undefined
  await leads.addLead(meta.id, email, referrer)
  res.json({ accessToken: createLeadCaptureToken(meta.id) })
})

app.get('/api/flipbooks/:id/leads', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to view leads for this flipbook' })
    return
  }

  const captured = await leads.listLeads(meta.id)
  res.json({ leads: captured, total: captured.length })
})

function parseByteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || size <= 0) return 'unsatisfiable'
  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if (!startText && !endText) return 'unsatisfiable'

  let start: number
  let end: number
  if (!startText) {
    const suffix = Number(endText)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(startText)
    end = endText ? Number(endText) : size - 1
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'unsatisfiable'
    if (end >= size) end = size - 1
  }

  if (start < 0 || start >= size || end < start) return 'unsatisfiable'
  return { start, end }
}

function pageImageCacheControl(meta: FlipbookStoredMeta) {
  if (meta.passwordHash) return 'private, no-store'
  return 'public, max-age=31536000, immutable'
}

app.get('/api/flipbooks/:id/pages/:version/:pageFile', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Page not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (respondIfUnavailable(meta, res, session)) return
  if (!canAccessPdf(meta, req, session)) {
    res.status(401).json({ error: 'Password required' })
    return
  }

  const version = Number(req.params.version)
  const pageNumber = Number(String(req.params.pageFile).replace(/\.jpg$/i, ''))
  if (!Number.isInteger(version) || version < 1 || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000) {
    res.status(404).json({ error: 'Page not found' })
    return
  }
  if (meta.pageImageVersion !== version || pageNumber > (meta.pagesReady ?? 0)) {
    res.status(404).json({ error: 'Page not found' })
    return
  }

  const file = await storage.readPageFile(meta.id, version, `${pageNumber}.jpg`)
  if (!file) {
    res.status(404).json({ error: 'Page not found' })
    return
  }

  res.setHeader('Content-Type', 'image/jpeg')
  res.setHeader('Content-Length', String(file.buffer.length))
  res.setHeader('Cache-Control', pageImageCacheControl(meta))
  res.send(file.buffer)
})

app.get('/api/flipbooks/:id/page-texts/:version', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (respondIfUnavailable(meta, res, session)) return
  if (!canAccessPdf(meta, req, session)) {
    res.status(401).json({ error: 'Password required' })
    return
  }

  const version = Number(req.params.version)
  if (!Number.isInteger(version) || meta.pageImageVersion !== version) {
    res.status(404).json({ error: 'Page text not found' })
    return
  }

  const file = await storage.readPageFile(meta.id, version, 'texts.json')
  if (!file) {
    res.status(404).json({ error: 'Page text not found' })
    return
  }

  try {
    const parsed = JSON.parse(file.buffer.toString('utf8')) as { texts?: unknown }
    const texts = Array.isArray(parsed.texts)
      ? parsed.texts.filter((item): item is string => typeof item === 'string')
      : []
    res.setHeader('Cache-Control', pageImageCacheControl(meta))
    res.json({ texts })
  } catch {
    res.status(404).json({ error: 'Page text not found' })
  }
})

app.get('/api/flipbooks/:id/pdf', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (respondIfUnavailable(meta, res, session)) return
  if (!canAccessPdf(meta, req, session)) {
    res.status(401).json({ error: 'Password required' })
    return
  }

  try {
    const size = await storage.pdfByteSize(meta.id)
    const rangeHeader = Array.isArray(req.headers.range) ? req.headers.range[0] : req.headers.range
    const range = parseByteRange(rangeHeader, size)
    if (range === 'unsatisfiable') {
      res.status(416)
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }

    const opened = await storage.openPdf(meta.id, range ?? undefined)
    res.status(range ? 206 : 200)
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${meta.fileName.replace(/"/g, '')}"`)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.setHeader('Content-Length', String(range ? range.end - range.start + 1 : size))
    if (range) {
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    }
    res.on('close', () => {
      if (!res.writableEnded) opened.abort()
    })
    opened.stream.on('error', () => {
      if (!res.headersSent) {
        res.status(404).json({ error: 'PDF file not found' })
      } else {
        res.destroy()
      }
    })
    opened.stream.pipe(res)
  } catch {
    if (!res.headersSent) {
      res.status(404).json({ error: 'PDF file not found' })
    }
  }
})

app.post('/api/flipbooks/:id/pdf', upload.single('pdf'), async (req, res) => {
  try {
    const meta = await resolveFlipbookMeta(req.params.id)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const session = readSessionFromRequest(req)
    if (!canEditFlipbook(meta, session)) {
      res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
      return
    }

    if (!req.file) {
      res.status(400).json({ error: 'PDF file is required' })
      return
    }

    const planId = parsePlanId(req.body.planId)
    const uploadLimit = maxPdfUploadBytes(planId)
    if (req.file.size > uploadLimit) {
      res.status(413).json({
        error: `PDF exceeds your ${getPlan(planId).name} plan limit of ${getPlan(planId).limits.maxPdfUploadMb} MB. Upgrade for larger uploads.`,
      })
      return
    }

    await storage.savePdf(meta.id, req.file.buffer)
    meta.fileName = req.file.originalname
    meta.pdfSizeBytes = req.file.size
    const pageCount = parsePageCount(req.body.pageCount)
    if (pageCount) meta.pageCount = pageCount
    await storage.saveMeta(meta)
    await pageImages.hold(meta.id)
    res.json(toPublicMeta(await storage.readMeta(meta.id) ?? meta))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PDF replacement failed'
    res.status(500).json({ error: message })
  }
})

app.patch('/api/flipbooks/:id', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
    return
  }

  const {
    videoEmbeds,
    password,
    removePassword,
    publication,
    tableOfContents,
    linkHotspots,
    popUpPanels,
    popUpPanelStyle,
    spreadView,
    branding,
    monetization,
    leadCapture,
    subscriberAccessCode,
    removeSubscriberAccess,
    visibility,
    contentRating,
    pageCount: pageCountRaw,
  } = req.body as {
    videoEmbeds?: VideoEmbed[]
    password?: string
    removePassword?: boolean
    publication?: Partial<PublicationInfo>
    tableOfContents?: TocEntry[]
    linkHotspots?: LinkHotspot[]
    popUpPanels?: PopUpPanel[]
    popUpPanelStyle?: Partial<PopUpPanelStyle>
    spreadView?: boolean
    branding?: Partial<BrandingConfig>
    monetization?: Partial<MonetizationConfig>
    leadCapture?: Partial<LeadCaptureConfig>
    subscriberAccessCode?: string
    removeSubscriberAccess?: boolean
    visibility?: FlipbookVisibility
    contentRating?: ContentRating
    pageCount?: number | string
  }

  if (videoEmbeds !== undefined) {
    if (!Array.isArray(videoEmbeds)) {
      res.status(400).json({ error: 'videoEmbeds must be an array' })
      return
    }
    meta.videoEmbeds = videoEmbeds
  }

  if (publication !== undefined) {
    meta.publication = normalizePublication(publication)
  }

  if (tableOfContents !== undefined) {
    if (!Array.isArray(tableOfContents)) {
      res.status(400).json({ error: 'tableOfContents must be an array' })
      return
    }
    meta.tableOfContents = tableOfContents
  }

  if (linkHotspots !== undefined) {
    if (!Array.isArray(linkHotspots)) {
      res.status(400).json({ error: 'linkHotspots must be an array' })
      return
    }
    meta.linkHotspots = linkHotspots
  }

  if (popUpPanels !== undefined) {
    if (!Array.isArray(popUpPanels)) {
      res.status(400).json({ error: 'popUpPanels must be an array' })
      return
    }
    meta.popUpPanels = normalizePopUpPanels(popUpPanels)
  }

  if (popUpPanelStyle !== undefined) {
    meta.popUpPanelStyle = normalizePopUpPanelStyle(popUpPanelStyle)
  }

  if (spreadView !== undefined) {
    meta.spreadView = Boolean(spreadView)
  }

  if (branding !== undefined) {
    const normalized = normalizeBranding({ ...meta.branding, ...branding })
    if (!isValidDomain(normalized.customDomain)) {
      res.status(400).json({ error: 'Invalid custom domain' })
      return
    }
    meta.branding = normalized
  }

  if (monetization !== undefined) {
    meta.monetization = normalizeMonetization({ ...meta.monetization, ...monetization })
    if (
      meta.stripeAccountId &&
      meta.monetization.paymentMethod === 'stripe' &&
      meta.monetization.stripePriceCents > 0
    ) {
      try {
        await syncStripePrice(meta)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Stripe price sync failed'
        res.status(400).json({ error: message })
        return
      }
    }
  }

  if (leadCapture !== undefined) {
    meta.leadCapture = normalizeLeadCapture({ ...meta.leadCapture, ...leadCapture })
  }

  if (visibility !== undefined) {
    meta.visibility = normalizeVisibility(visibility)
  }

  if (contentRating !== undefined) {
    meta.contentRating = normalizeContentRating(contentRating)
  }

  if (meta.contentRating === undefined) {
    meta.contentRating = DEFAULT_CONTENT_RATING
  }
  if (meta.moderationStatus === undefined) {
    meta.moderationStatus = DEFAULT_MODERATION_STATUS
  }

  const pageCount = parsePageCount(pageCountRaw)
  if (pageCount) {
    meta.pageCount = pageCount
  }

  if (removeSubscriberAccess) {
    delete meta.subscriberAccessHash
  } else if (typeof subscriberAccessCode === 'string' && subscriberAccessCode.trim()) {
    meta.subscriberAccessHash = await hashPassword(subscriberAccessCode.trim())
  }

  if (removePassword) {
    delete meta.passwordHash
  } else if (typeof password === 'string' && password.trim()) {
    meta.passwordHash = await hashPassword(password.trim())
  }

  meta.isPasswordProtected = Boolean(meta.passwordHash)
  meta.hasSubscriberAccess = Boolean(meta.subscriberAccessHash)
  await storage.saveMeta(meta)
  await syncBrandingDomain(meta)
  res.json(toPublicMeta(meta))
})

app.delete('/api/flipbooks/:id', async (req, res) => {
  try {
    const meta = await resolveFlipbookMeta(req.params.id)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const session = readSessionFromRequest(req)
    if (!canEditFlipbook(meta, session)) {
      res.status(403).json({ error: 'You do not have permission to delete this flipbook' })
      return
    }

    await domains.clear(meta.id)
    await shortIds.unassignForFlipbook(meta.id)
    await storage.deleteFlipbook(meta.id)
    res.status(204).end()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete flipbook'
    res.status(500).json({ error: message })
  }
})

app.get('/api/admin/metrics', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!isAdminAuthorized(req.headers.authorization, process.env.ADMIN_SECRET, session?.email)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  try {
    const metrics = await buildAdminMetrics(storage, DATA_DIR)
    res.json(metrics)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load admin metrics'
    res.status(500).json({ error: message })
  }
})

app.post('/api/reports', async (req, res) => {
  try {
    const body = req.body as {
      flipbookId?: string
      url?: string
      reason?: string
      details?: string
      email?: string
    }
    const flipbookId = typeof body.flipbookId === 'string' ? body.flipbookId.trim() : ''
    const url = typeof body.url === 'string' ? body.url.trim() : ''
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (!flipbookId || !url || !reason) {
      res.status(400).json({ error: 'flipbookId, url, and reason are required' })
      return
    }

    const report = await reports.addReport({
      flipbookId,
      url,
      reason,
      details: typeof body.details === 'string' ? body.details : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
    })
    res.status(201).json({ ok: true, id: report.id })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to submit report'
    res.status(500).json({ error: message })
  }
})

app.get('/api/admin/reports', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!isAdminAuthorized(req.headers.authorization, process.env.ADMIN_SECRET, session?.email)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }
  const limit = Number(req.query.limit)
  const list = await reports.listReports(Number.isFinite(limit) ? limit : 100)
  res.json({ reports: list })
})

app.post('/api/admin/flipbooks/:id/hide', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!isAdminAuthorized(req.headers.authorization, process.env.ADMIN_SECRET, session?.email)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const reason =
    typeof (req.body as { reason?: string })?.reason === 'string'
      ? (req.body as { reason: string }).reason.trim()
      : 'Policy violation'

  meta.moderationStatus = 'hidden' satisfies ModerationStatus
  meta.moderatedAt = new Date().toISOString()
  meta.moderatedReason = reason.slice(0, 500) || 'Policy violation'
  await storage.saveMeta(meta)
  res.json(toPublicMeta(meta))
})

app.post('/api/admin/flipbooks/:id/unhide', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!isAdminAuthorized(req.headers.authorization, process.env.ADMIN_SECRET, session?.email)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  meta.moderationStatus = 'active'
  delete meta.moderatedAt
  delete meta.moderatedReason
  await storage.saveMeta(meta)
  res.json(toPublicMeta(meta))
})

app.post('/api/admin/set-password', async (req, res) => {
  const session = readSessionFromRequest(req)
  if (!isAdminAuthorized(req.headers.authorization, process.env.ADMIN_SECRET, session?.email)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  try {
    const { email, password } = req.body as { email?: string; password?: string }
    if (!email?.trim() || !email.includes('@')) {
      res.status(400).json({ error: 'A valid email address is required' })
      return
    }
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters' })
      return
    }

    const existing = await users.findByEmail(email.trim())
    if (!existing) {
      await users.findOrCreate(email.trim())
    }

    const user = await users.updatePassword(email.trim(), password)
    if (!user) {
      res.status(404).json({ error: 'No account found for that email' })
      return
    }

    res.json({ ok: true, email: user.email })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to set password'
    res.status(500).json({ error: message })
  }
})

app.get('/api/stripe/status', (_req, res) => {
  res.json({
    configured: isStripeConfigured(),
    billingEnabled: isBillingConfigured(),
  })
})

app.get('/api/billing/status', async (req, res) => {
  const accountId = typeof req.query.accountId === 'string' ? req.query.accountId.trim() : ''
  if (!accountId) {
    res.status(400).json({ error: 'accountId is required' })
    return
  }

  try {
    const session = readSessionFromRequest(req)
    if (session && isPlanOverrideEmail(session.email)) {
      res.json(founderBillingStatus(accountId))
      return
    }

    const status = await billing.getStatus(accountId)
    res.json(status)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load billing status'
    res.status(500).json({ error: message })
  }
})

app.post('/api/billing/checkout', async (req, res) => {
  try {
    const { accountId, planId, billing: billingInterval, email } = req.body as {
      accountId?: string
      planId?: string
      billing?: 'monthly' | 'annual'
      email?: string
    }

    if (!accountId?.trim()) {
      res.status(400).json({ error: 'accountId is required' })
      return
    }
    if (planId !== 'starter' && planId !== 'pro' && planId !== 'publisher') {
      res.status(400).json({ error: 'A paid plan is required for checkout' })
      return
    }
    if (billingInterval !== 'monthly' && billingInterval !== 'annual') {
      res.status(400).json({ error: 'billing must be monthly or annual' })
      return
    }

    const url = await billing.createCheckoutSession(accountId.trim(), planId, billingInterval, email)
    res.json({ url })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create checkout session'
    res.status(500).json({ error: message })
  }
})

app.post('/api/billing/verify', async (req, res) => {
  try {
    const { accountId, sessionId } = req.body as { accountId?: string; sessionId?: string }
    if (!accountId?.trim() || !sessionId?.trim()) {
      res.status(400).json({ error: 'accountId and sessionId are required' })
      return
    }

    const status = await billing.verifyCheckoutSession(accountId.trim(), sessionId.trim())
    res.json(status)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to verify checkout session'
    res.status(400).json({ error: message })
  }
})

app.post('/api/billing/portal', async (req, res) => {
  try {
    const { accountId } = req.body as { accountId?: string }
    if (!accountId?.trim()) {
      res.status(400).json({ error: 'accountId is required' })
      return
    }

    const url = await billing.createPortalSession(accountId.trim())
    res.json({ url })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to open billing portal'
    res.status(500).json({ error: message })
  }
})

app.post('/api/flipbooks/:id/stripe/connect', async (req, res) => {
  try {
    if (!isStripeConfigured()) {
      res.status(503).json({ error: 'Stripe is not configured on this server' })
      return
    }

    const meta = await resolveFlipbookMeta(req.params.id)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const session = readSessionFromRequest(req)
    if (!canEditFlipbook(meta, session)) {
      res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
      return
    }

    const url = await createStripeConnectLink(meta)
    await storage.saveMeta(meta)
    res.json({ url })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to start Stripe connect'
    res.status(500).json({ error: message })
  }
})

app.get('/api/stripe/return', async (req, res) => {
  const flipbookId = typeof req.query.flipbookId === 'string' ? req.query.flipbookId : ''
  const redirect = `${clientUrl.replace(/\/$/, '')}/?stripeConnected=${encodeURIComponent(flipbookId)}`
  res.redirect(redirect)
})

app.get('/api/stripe/refresh', async (req, res) => {
  try {
    const flipbookId = typeof req.query.flipbookId === 'string' ? req.query.flipbookId : ''
    const meta = await resolveFlipbookMeta(flipbookId)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const url = await refreshStripeConnectLink(meta)
    res.redirect(url)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to refresh Stripe connect'
    res.status(500).json({ error: message })
  }
})

app.post('/api/flipbooks/:id/stripe-checkout', async (req, res) => {
  try {
    if (!isStripeConfigured()) {
      res.status(503).json({ error: 'Stripe is not configured on this server' })
      return
    }

    const meta = await resolveFlipbookMeta(req.params.id)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const { mode } = req.body as { mode?: 'view' | 'embed' }
    const url = await createReaderCheckoutSession(meta, mode === 'embed' ? 'embed' : 'view')
    res.json({ url })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create checkout'
    res.status(500).json({ error: message })
  }
})

app.post('/api/flipbooks/:id/stripe-verify', async (req, res) => {
  try {
    if (!isStripeConfigured()) {
      res.status(503).json({ error: 'Stripe is not configured on this server' })
      return
    }

    const meta = await resolveFlipbookMeta(req.params.id)
    if (!meta) {
      res.status(404).json({ error: 'Flipbook not found' })
      return
    }

    const { sessionId } = req.body as { sessionId?: string }
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required' })
      return
    }

    const paid = await verifyStripeCheckoutSession(meta, sessionId)
    if (!paid) {
      res.status(402).json({ error: 'Payment not completed' })
      return
    }

    res.json({ accessToken: createMonetizationToken(meta.id) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to verify payment'
    res.status(500).json({ error: message })
  }
})

app.post('/api/flipbooks/:id/logo', logoUpload.single('logo'), async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
    return
  }

  if (!req.file) {
    res.status(400).json({ error: 'Logo file is required' })
    return
  }

  await storage.saveLogo(meta.id, req.file.buffer, req.file.mimetype)
  meta.branding = normalizeBranding({
    ...meta.branding,
    logoUrl: `/api/flipbooks/${meta.id}/logo`,
  })
  await storage.saveMeta(meta)
  res.json(toPublicMeta(meta))
})

app.delete('/api/flipbooks/:id/logo', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
    return
  }

  await storage.deleteLogo(meta.id)
  meta.branding = normalizeBranding({ ...meta.branding, logoUrl: '' })
  await storage.saveMeta(meta)
  res.json(toPublicMeta(meta))
})

app.get('/api/flipbooks/:id/logo', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Logo not found' })
    return
  }

  const logo = await storage.readLogo(meta.id)
  if (!logo) {
    res.status(404).json({ error: 'Logo not found' })
    return
  }

  res.setHeader('Content-Type', logo.contentType)
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.send(logo.buffer)
})

app.post('/api/flipbooks/:id/cover', coverUpload.single('cover'), async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to edit this flipbook' })
    return
  }

  if (!req.file) {
    res.status(400).json({ error: 'Cover image is required' })
    return
  }

  await storage.saveCover(meta.id, req.file.buffer, req.file.mimetype)
  res.json({ ok: true, coverUrl: `/api/flipbooks/${meta.id}/cover` })
})

app.get('/api/flipbooks/:id/cover', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Cover not found' })
    return
  }

  const cover = await storage.readCover(meta.id)
  if (cover) {
    res.setHeader('Content-Type', cover.contentType)
    res.setHeader('Cache-Control', 'public, max-age=86400')
    res.send(cover.buffer)
    return
  }

  const logo = await storage.readLogo(meta.id)
  if (logo) {
    res.setHeader('Content-Type', logo.contentType)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.send(logo.buffer)
    return
  }

  res.status(404).json({ error: 'Cover not found' })
})

app.post('/api/flipbooks/:id/events', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const { events } = req.body as { events?: AnalyticsEventInput[] }
  if (!Array.isArray(events) || events.length === 0) {
    res.status(400).json({ error: 'events must be a non-empty array' })
    return
  }
  if (events.length > 50) {
    res.status(400).json({ error: 'Too many events in one batch' })
    return
  }

  await analytics.recordEvents(meta.id, events)
  res.status(204).end()
})

app.get('/api/flipbooks/:id/analytics', async (req, res) => {
  const meta = await resolveFlipbookMeta(req.params.id)
  if (!meta) {
    res.status(404).json({ error: 'Flipbook not found' })
    return
  }

  const session = readSessionFromRequest(req)
  if (!canEditFlipbook(meta, session)) {
    res.status(403).json({ error: 'You do not have permission to view analytics for this flipbook' })
    return
  }

  const days = Math.min(90, Math.max(7, Number(req.query.days) || 30))
  const summary = await analytics.getSummary(meta.id, days)
  res.json(summary)
})

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

if (isProduction) {
  const distPath = path.join(__dirname, '..', 'dist')
  let indexHtmlTemplate = ''

  void readIndexHtml(distPath)
    .then((html) => {
      indexHtmlTemplate = html
    })
    .catch((error) => {
      console.error('[share-meta] Failed to read index.html:', error)
    })

  async function serveFlipbookShell(
    req: express.Request,
    res: express.Response,
    route: 'view' | 'embed',
  ) {
    const flipbookId = req.params.id
    if (!flipbookId) {
      res.sendFile(path.join(distPath, 'index.html'))
      return
    }

    try {
      const meta = await resolveFlipbookMeta(flipbookId)
      if (meta && indexHtmlTemplate) {
        const configuredOrigin = (process.env.SERVER_URL ?? process.env.CLIENT_URL ?? '').replace(
          /\/$/,
          '',
        )
        const siteOrigin = configuredOrigin || `${req.protocol}://${req.get('host')}`
        const pathId = sharePathId(meta)
        const metaTags = buildShareMetaTags(
          { ...meta, publication: normalizePublication(meta.publication) },
          {
            canonicalUrl: `${siteOrigin}/${route}/${pathId}`,
            siteOrigin,
          },
        )
        res.type('html').send(injectShareMetaHtml(indexHtmlTemplate, metaTags))
        return
      }
    } catch {
      // Fall through to the SPA shell.
    }

    res.sendFile(path.join(distPath, 'index.html'))
  }

  app.get('/view/:id', (req, res) => {
    void serveFlipbookShell(req, res, 'view')
  })

  app.get('/embed/:id', (req, res) => {
    void serveFlipbookShell(req, res, 'embed')
  })

  app.use(
    express.static(distPath, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('.mjs') || filePath.endsWith('_nowasm_fallback.js')) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        }
        if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm')
        }
        if (filePath.endsWith('pdfjs-loader.mjs')) {
          // Loader URL is versioned in query string; avoid long-lived edge caches of stale loaders.
          res.setHeader('Cache-Control', 'public, max-age=300')
        } else if (filePath.includes(`${path.sep}pdfjs${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        }
      },
    }),
  )
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'))
  })
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`MakeAMag server running on http://0.0.0.0:${PORT}`)
  void pageImages.backfill().catch((error) => {
    console.error('[pages] backfill failed', error)
  })
})
