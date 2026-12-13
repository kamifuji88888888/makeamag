import { createReadStream } from 'node:fs'
import fs from 'fs/promises'
import path from 'path'
import type { FlipbookStoredMeta } from '../../shared/flipbook.js'
import type { StorageProvider } from './types.js'

export function createLocalStorage(dataDir: string): StorageProvider {
  const pdfDir = path.join(dataDir, 'pdfs')
  const metaDir = path.join(dataDir, 'meta')
  const logoDir = path.join(dataDir, 'logos')
  const coverDir = path.join(dataDir, 'covers')
  const pagesDir = path.join(dataDir, 'pages')

  async function ensureDirs() {
    await fs.mkdir(pdfDir, { recursive: true })
    await fs.mkdir(metaDir, { recursive: true })
    await fs.mkdir(logoDir, { recursive: true })
    await fs.mkdir(coverDir, { recursive: true })
    await fs.mkdir(pagesDir, { recursive: true })
  }

  function pageFilePath(id: string, version: number, name: string) {
    return path.join(pagesDir, id, String(version), name)
  }

  function logoPath(id: string) {
    return path.join(logoDir, `${id}.logo`)
  }

  function logoMetaPath(id: string) {
    return path.join(logoDir, `${id}.meta.json`)
  }

  function coverPath(id: string) {
    return path.join(coverDir, `${id}.cover`)
  }

  function coverMetaPath(id: string) {
    return path.join(coverDir, `${id}.meta.json`)
  }

  return {
    async savePdf(id, buffer) {
      await ensureDirs()
      const key = `${id}.pdf`
      await fs.writeFile(path.join(pdfDir, key), buffer)
      return key
    },

    async readPdf(id) {
      const meta = await this.readMeta(id)
      if (!meta) throw new Error('Flipbook not found')
      return fs.readFile(path.join(pdfDir, meta.pdfKey))
    },

    async pdfByteSize(id) {
      const meta = await this.readMeta(id)
      if (!meta) throw new Error('Flipbook not found')
      if (meta.pdfSizeBytes && meta.pdfSizeBytes > 0) return meta.pdfSizeBytes
      const stat = await fs.stat(path.join(pdfDir, meta.pdfKey))
      return stat.size
    },

    async openPdf(id, range) {
      const meta = await this.readMeta(id)
      if (!meta) throw new Error('Flipbook not found')
      const filePath = path.join(pdfDir, meta.pdfKey)
      const stream = createReadStream(filePath, range ? { start: range.start, end: range.end } : undefined)
      return {
        stream,
        abort: () => {
          stream.destroy()
        },
      }
    },

    async getPdfRedirectUrl() {
      return null
    },

    async saveMeta(meta) {
      await ensureDirs()
      await fs.writeFile(
        path.join(metaDir, `${meta.id}.json`),
        JSON.stringify(meta, null, 2),
      )
    },

    async readMeta(id) {
      try {
        const raw = await fs.readFile(path.join(metaDir, `${id}.json`), 'utf-8')
        return JSON.parse(raw) as FlipbookStoredMeta
      } catch {
        return null
      }
    },

    async listAllMeta() {
      await ensureDirs()
      let files: string[]
      try {
        files = await fs.readdir(metaDir)
      } catch {
        return []
      }

      const metas: FlipbookStoredMeta[] = []
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        try {
          const raw = await fs.readFile(path.join(metaDir, file), 'utf-8')
          metas.push(JSON.parse(raw) as FlipbookStoredMeta)
        } catch {
          // skip corrupt meta files
        }
      }
      return metas
    },

    async deleteFlipbook(id) {
      await ensureDirs()
      const meta = await this.readMeta(id)
      await fs.rm(path.join(metaDir, `${id}.json`), { force: true })
      if (meta?.pdfKey) {
        await fs.rm(path.join(pdfDir, meta.pdfKey), { force: true })
      } else {
        await fs.rm(path.join(pdfDir, `${id}.pdf`), { force: true })
      }
      await this.deleteLogo(id)
      await this.deleteCover(id)
      await fs.rm(path.join(pagesDir, id), { recursive: true, force: true })
    },

    async saveLogo(id, buffer, contentType) {
      await ensureDirs()
      await fs.writeFile(logoPath(id), buffer)
      await fs.writeFile(logoMetaPath(id), JSON.stringify({ contentType }))
      return `${id}.logo`
    },

    async readLogo(id) {
      try {
        const metaRaw = await fs.readFile(logoMetaPath(id), 'utf-8')
        const meta = JSON.parse(metaRaw) as { contentType: string }
        const buffer = await fs.readFile(logoPath(id))
        return { buffer, contentType: meta.contentType }
      } catch {
        return null
      }
    },

    async deleteLogo(id) {
      await fs.rm(logoPath(id), { force: true })
      await fs.rm(logoMetaPath(id), { force: true })
    },

    async saveCover(id, buffer, contentType) {
      await ensureDirs()
      await fs.writeFile(coverPath(id), buffer)
      await fs.writeFile(coverMetaPath(id), JSON.stringify({ contentType }))
      return `${id}.cover`
    },

    async readCover(id) {
      try {
        const metaRaw = await fs.readFile(coverMetaPath(id), 'utf-8')
        const meta = JSON.parse(metaRaw) as { contentType: string }
        const buffer = await fs.readFile(coverPath(id))
        return { buffer, contentType: meta.contentType }
      } catch {
        return null
      }
    },

    async deleteCover(id) {
      await fs.rm(coverPath(id), { force: true })
      await fs.rm(coverMetaPath(id), { force: true })
    },

    async savePageFile(id, version, name, buffer) {
      await ensureDirs()
      const filePath = pageFilePath(id, version, name)
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      await fs.writeFile(filePath, buffer)
    },

    async readPageFile(id, version, name) {
      try {
        const buffer = await fs.readFile(pageFilePath(id, version, name))
        const contentType = name.endsWith('.json') ? 'application/json' : 'image/jpeg'
        return { buffer, contentType }
      } catch {
        return null
      }
    },

    async deleteOtherPageVersions(id, keepVersion) {
      const root = path.join(pagesDir, id)
      let versions: string[]
      try {
        versions = await fs.readdir(root)
      } catch {
        return
      }
      await Promise.all(
        versions
          .filter((version) => version !== String(keepVersion))
          .map((version) => fs.rm(path.join(root, version), { recursive: true, force: true })),
      )
    },
  }
}
