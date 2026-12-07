declare global {
  interface Window {
    __makeamagPdfjs?: typeof import('pdfjs-dist/legacy/build/pdf.mjs')
    __makeamagPdfjsAssets?: {
      version?: string
      rev?: string
      wasmUrl?: string
      iccUrl?: string
    }
  }
}

declare const __PDFJS_VERSION__: string
declare const __PDFJS_ASSETS_REV__: string

const PDFJS_VERSION = __PDFJS_VERSION__
const PDFJS_ASSETS_REV = __PDFJS_ASSETS_REV__

function pdfJsReady() {
  return (
    window.__makeamagPdfjs?.version === PDFJS_VERSION &&
    window.__makeamagPdfjsAssets?.rev === PDFJS_ASSETS_REV &&
    Boolean(window.__makeamagPdfjsAssets?.wasmUrl)
  )
}

export function bootstrapPdfJs(): Promise<void> {
  if (pdfJsReady()) {
    return Promise.resolve()
  }

  delete window.__makeamagPdfjs
  delete window.__makeamagPdfjsAssets
  document.querySelectorAll('script[data-makeamag-pdfjs]').forEach((node) => node.remove())

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error('PDF engine failed to load'))
    }, 15000)

    const waitForPdfJs = () => {
      if (pdfJsReady()) {
        window.clearTimeout(timeout)
        resolve()
        return
      }
      window.requestAnimationFrame(waitForPdfJs)
    }

    const script = document.createElement('script')
    script.type = 'module'
    script.src = `/pdfjs-loader.mjs?v=${PDFJS_VERSION}-${PDFJS_ASSETS_REV}`
    script.dataset.makeamagPdfjs = `${PDFJS_VERSION}-${PDFJS_ASSETS_REV}`
    script.addEventListener('load', waitForPdfJs)
    script.addEventListener('error', () => {
      window.clearTimeout(timeout)
      reject(new Error('PDF engine failed to load'))
    })
    document.head.appendChild(script)
  })
}
