import type { Readable } from 'node:stream'
import type { FlipbookStoredMeta } from '../../shared/flipbook.js'

export interface PdfObjectStream {
  stream: Readable
  abort: () => void
}

export interface LogoAsset {
  buffer: Buffer
  contentType: string
}

export interface StorageProvider {
  savePdf(id: string, buffer: Buffer): Promise<string>
  readPdf(id: string): Promise<Buffer>
  pdfByteSize(id: string): Promise<number>
  /** Stream the PDF, or a byte range, so readers can render the first pages before the whole file arrives. */
  openPdf(id: string, range?: { start: number; end: number }): Promise<PdfObjectStream>
  getPdfRedirectUrl(id: string): Promise<string | null>
  saveMeta(meta: FlipbookStoredMeta): Promise<void>
  readMeta(id: string): Promise<FlipbookStoredMeta | null>
  listAllMeta(): Promise<FlipbookStoredMeta[]>
  deleteFlipbook(id: string): Promise<void>
  saveLogo(id: string, buffer: Buffer, contentType: string): Promise<string>
  readLogo(id: string): Promise<LogoAsset | null>
  deleteLogo(id: string): Promise<void>
  saveCover(id: string, buffer: Buffer, contentType: string): Promise<string>
  readCover(id: string): Promise<LogoAsset | null>
  deleteCover(id: string): Promise<void>
  savePageFile(id: string, version: number, name: string, buffer: Buffer, contentType: string): Promise<void>
  readPageFile(id: string, version: number, name: string): Promise<LogoAsset | null>
  deleteOtherPageVersions(id: string, keepVersion: number): Promise<void>
}
