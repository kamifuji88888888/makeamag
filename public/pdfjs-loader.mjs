import * as pdfjs from '/pdfjs/pdf.min.mjs?v=6.1.200'

pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs?v=6.1.200'
window.__makeamagPdfjs = pdfjs
window.__makeamagPdfjsAssets = {
  version: '6.1.200',
  rev: 'img2',
  // Absolute URLs so the pdf.js worker resolves JPEG2000/JBIG2 decoders reliably.
  wasmUrl: new URL('/pdfjs/wasm/', window.location.origin).href,
  iccUrl: new URL('/pdfjs/iccs/', window.location.origin).href,
}
