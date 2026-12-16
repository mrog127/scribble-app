// iPhone Duo front screen: the buttons at the top of the right-hand column
// (Settings, New canvas / ⋯, a detail page's X) sit right under the camera.
// A Live Activity can make the Dynamic Island tall enough to cover them, and
// iOS doesn't tell web pages the Island's size — so a swipe down in the
// column, below them, drops them below its tallest (html.duo-top-low,
// styles/duo.css); a swipe up raises them again. A reload starts them up.

const TOP_SELECTORS = [
  '.note-detail-page.open .note-detail-done',
  '.page.active > .page-header .home-settings-btn:not(.home-expand-btn)',
  '.page.active .category-header-actions > .dots-menu-wrap',
]
const LOWER_SELECTORS = [
  '.note-detail-page.open .detail-footer-controls',
  '.footer .add-row',
]

function visibleRect(el) {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return null
  if (parseFloat(getComputedStyle(el).opacity) === 0) return null
  return r
}

// The stretch of the column between the top buttons and the controls below
function zone() {
  const app = document.getElementById('app')
  if (!app) return null
  const left = app.getBoundingClientRect().right
  let top = 0
  for (const s of TOP_SELECTORS) { const r = visibleRect(document.querySelector(s)); if (r) top = Math.max(top, r.bottom) }
  let bottom = window.innerHeight
  for (const s of LOWER_SELECTORS) { const r = visibleRect(document.querySelector(s)); if (r && r.top > top) bottom = Math.min(bottom, r.top) }
  // (with nothing up top, from just under where they'd sit)
  if (!top) top = 140
  return { left, top: top + 4, bottom: bottom - 4 }
}

export function installDuoColumnSwipe() {
  const html = document.documentElement
  let start = null
  document.addEventListener('touchstart', (e) => {
    start = null
    if (!html.classList.contains('duo-rail') || e.touches.length !== 1) return
    const t = e.touches[0]
    const z = zone()
    if (!z || t.clientX < z.left || t.clientY < z.top || t.clientY > z.bottom) return
    start = { x: t.clientX, y: t.clientY, done: false }
  }, { capture: true, passive: true })
  document.addEventListener('touchmove', (e) => {
    if (!start) return
    // the column swipe, not a page scroll
    if (e.cancelable) e.preventDefault()
    if (start.done) return
    const t = e.touches[0]
    const dy = t.clientY - start.y
    if (Math.abs(dy) < 24 || Math.abs(dy) < Math.abs(t.clientX - start.x)) return
    html.classList.toggle('duo-top-low', dy > 0)
    start.done = true
  }, { capture: true, passive: false })
  const end = () => { start = null }
  document.addEventListener('touchend', end, { capture: true, passive: true })
  document.addEventListener('touchcancel', end, { capture: true, passive: true })
}
