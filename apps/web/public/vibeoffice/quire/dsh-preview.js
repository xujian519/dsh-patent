/* DSH read-only preview bridge for the vendored VibeOffice Quire page.
 *
 * The parent document (VibeOfficeBody) posts one DOCX ArrayBuffer; this script loads it through
 * Quire's own reader, locks the document read-only, hides the editor chrome, and reports the
 * resulting page count. It never offers save, open, print, or edit paths.
 */
(() => {
  'use strict'
  const SOURCE = 'dsh-vibeoffice'
  const PARENT = window.parent
  if (!PARENT || PARENT === window) return

  const origin = window.location.origin
  const targetOrigin = origin === 'null' ? '*' : origin
  const post = (message) => PARENT.postMessage({ source: SOURCE, ...message }, targetOrigin)

  const STYLE = `
html.dsh-quire-preview .cmdbars,
html.dsh-quire-preview #drawrow,
html.dsh-quire-preview #statusbar,
html.dsh-quire-preview #hruler,
html.dsh-quire-preview #vruler,
html.dsh-quire-preview #rcorner,
html.dsh-quire-preview #taskpane,
html.dsh-quire-preview #docmap,
html.dsh-quire-preview #revpane,
html.dsh-quire-preview #split-map { display: none !important; }
html.dsh-quire-preview, html.dsh-quire-preview body { background: #fff; }
`
  let locked = false
  let openSequence = 0

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  function codedError(code) {
    const error = new Error(code)
    error.previewCode = code
    return error
  }

  function installChrome() {
    const root = document.documentElement
    if (!root.classList.contains('dsh-quire-preview')) root.classList.add('dsh-quire-preview')
    if (!document.getElementById('dsh-quire-preview-style')) {
      const style = document.createElement('style')
      style.id = 'dsh-quire-preview-style'
      style.textContent = STYLE
      document.head.appendChild(style)
    }
    if (locked) return
    locked = true
    window.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey
      if (mod && ['s', 'p', 'o', 'n'].includes(String(event.key || '').toLowerCase())) {
        event.preventDefault()
        event.stopPropagation()
      }
    }, true)
    for (const type of ['beforeinput', 'paste', 'cut', 'drop', 'dragover']) {
      window.addEventListener(type, (event) => {
        event.preventDefault()
        event.stopPropagation()
      }, true)
    }
  }

  function ready() {
    const L = window.L
    return !!(L && L.app && typeof L.app.loadDoc === 'function' && L.D && L.D.doc
      && L.docx && typeof L.docx.read === 'function' && L.layout && L.layout.root && L.ed)
  }

  async function waitReady() {
    for (let i = 0; i < 600 && !ready(); i++) await delay(50)
    if (!ready()) throw codedError('engine-not-ready')
  }

  function lockDocument() {
    const L = window.L
    L.ed.readOnly = true
    const root = L.layout.root
    if (root) root.contentEditable = 'false'
    installChrome()
  }

  async function render(buffer) {
    await waitReady()
    const L = window.L
    const result = await L.docx.read(buffer)
    if (!result || !result.doc) throw codedError('unreadable')
    L.app.loadDoc(result.doc, 'document', { saved: true })
    // loadDoc resets the editor for the new document, so lock after it returns.
    lockDocument()
    await document.fonts.ready
    L.layout.render()
    let last = -1
    let same = 0
    for (let k = 0; k < 120 && same < 3; k++) {
      await delay(100)
      const count = L.layout.pages ? L.layout.pages.length : 0
      same = count === last ? same + 1 : 0
      last = count
    }
    return last < 0 ? 0 : last
  }

  window.addEventListener('message', (event) => {
    if (event.source !== PARENT) return
    if (origin !== 'null' && event.origin !== origin) return
    const data = event.data
    if (!data || data.source !== SOURCE) return
    if (data.type === 'ping') {
      post({ type: 'hello' })
      return
    }
    if (data.type !== 'open') return
    if (!(data.bytes instanceof ArrayBuffer)) {
      post({ type: 'failed', code: 'missing-bytes' })
      return
    }
    const sequence = ++openSequence
    render(data.bytes).then(
      (pages) => { if (sequence === openSequence) post({ type: 'rendered', pages }) },
      (error) => {
        if (sequence !== openSequence) return
        if (error && error.previewCode) post({ type: 'failed', code: error.previewCode })
        else post({ type: 'failed', message: String(error && error.message ? error.message : error) })
      },
    )
  })

  const hello = () => post({ type: 'hello' })
  if (document.readyState === 'complete') hello()
  else window.addEventListener('load', hello, { once: true })
})()
