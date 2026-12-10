const DB_NAME = 'makeamag_reader_pages'
const DB_VERSION = 1
const META_STORE = 'issues'
const PAGE_STORE = 'pages'

export const READER_PAGE_PLACEHOLDER =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="100%" height="100%" fill="white"/></svg>',
  )

interface CachedIssue {
  pageCount: number
  aspectRatio: number
}

interface CachedPage {
  image: string
  text: string
}

export interface ReaderPageCache {
  pageCount: number
  aspectRatio: number
  images: string[]
  texts: string[]
  complete: boolean
}

function issueKey(flipbookId: string, byteSize: number) {
  return `${flipbookId}:${byteSize}`
}

function pageKey(flipbookId: string, byteSize: number, index: number) {
  return `${issueKey(flipbookId, byteSize)}:${String(index).padStart(4, '0')}`
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE)
      if (!db.objectStoreNames.contains(PAGE_STORE)) db.createObjectStore(PAGE_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
  })
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result ?? null)
    request.onerror = () => resolve(null)
  })
}

export async function readReaderPageCache(
  flipbookId: string,
  byteSize: number,
): Promise<ReaderPageCache | null> {
  if (!flipbookId || byteSize <= 0) return null
  const db = await openDb()
  if (!db) return null
  try {
    const meta = await requestToPromise(
      db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get(issueKey(flipbookId, byteSize)),
    )
    const issue = meta as CachedIssue | null
    if (!issue || issue.pageCount < 1) return null

    const store = db.transaction(PAGE_STORE, 'readonly').objectStore(PAGE_STORE)
    const pages = await Promise.all(
      Array.from({ length: issue.pageCount }, (_, index) =>
        requestToPromise(store.get(pageKey(flipbookId, byteSize, index))) as Promise<CachedPage | null>,
      ),
    )
    const images: string[] = []
    const texts: string[] = []
    let complete = true
    for (const page of pages) {
      if (!page?.image) {
        images.push(READER_PAGE_PLACEHOLDER)
        texts.push('')
        complete = false
        continue
      }
      images.push(page.image)
      texts.push(page.text ?? '')
    }
    return {
      pageCount: issue.pageCount,
      aspectRatio: issue.aspectRatio,
      images,
      texts,
      complete,
    }
  } catch {
    return null
  } finally {
    db.close()
  }
}

export async function writeReaderPage(
  flipbookId: string,
  byteSize: number,
  page: { index: number; image: string; text: string; pageCount: number; aspectRatio: number },
): Promise<void> {
  if (!flipbookId || byteSize <= 0 || !page.image) return
  const db = await openDb()
  if (!db) return
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction([META_STORE, PAGE_STORE], 'readwrite')
      tx.objectStore(META_STORE).put(
        { pageCount: page.pageCount, aspectRatio: page.aspectRatio } satisfies CachedIssue,
        issueKey(flipbookId, byteSize),
      )
      tx.objectStore(PAGE_STORE).put(
        { image: page.image, text: page.text } satisfies CachedPage,
        pageKey(flipbookId, byteSize, page.index),
      )
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {
    // Ignore quota and private-mode failures. The live render still works.
  } finally {
    db.close()
  }
}
