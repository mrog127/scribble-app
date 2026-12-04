// ---- Pre-paint shell ----
// Opening the app means downloading and starting a large script before React can
// draw anything, which left a blank white screen for a moment on every open. To
// cover that, the app keeps a copy of its own frame — the page header, the
// buttons, the control bar — with every card swapped for an empty loading
// card, and the inline script in index.html paints that copy straight from
// localStorage on the next open, before any script has loaded. React then
// replaces it with the real thing.
//
// One copy for the Gallery and one for the last Easel page, saved as the app
// goes to the background (and once shortly after it opens).

import { soloItem } from './soloWindow.js'

export const SHELL_KEY = 'easels-shell'
const MAX_SHELL = 40000   // characters per copy

// Same markup as components/LoadingSkeleton.jsx
const ROW_WIDTHS = [[78, 64, 86, 52], [70, 82, 58], [88, 60, 74, 66]]
const skeletonHTML = () =>
  '<div class="skel-cards" aria-hidden="true">' +
  ROW_WIDTHS.map(rows =>
    '<div class="card skel-card"><div class="skel-card-head"><span class="skel-bar skel-title"></span></div>' +
    rows.map(w => `<div class="skel-row"><span class="skel-dot"></span><span class="skel-bar skel-line" style="width:${w}%"></span></div>`).join('') +
    '</div>'
  ).join('') +
  '</div>'

// Passing states that shouldn't be frozen into the copy
const TRANSIENT = ['open', 'is-pressed', 'pressed', 'row-lifted', 'focused', 'pulse-active', 'pulse-spin', 'pulse-flash',
  'page-entering', 'page-exiting', 'tab-drag', 'tab-drag-from', 'tab-drag-to', 'drag-incoming']

function snapshot() {
  const app = document.getElementById('app')
  if (!app) return null
  const page = app.querySelector(':scope > .page.active:not(.page-exiting):not(.drag-incoming)')
  if (!page || !page.id) return null
  const tab = page.id.replace(/^page-/, '')
  if (!tab || tab === 'menu') return null

  const clone = app.cloneNode(true)
  // Keep only the frame: the desktop date sidebar (when it shows), the current
  // page, the control bar and the animation layers. Detail pages, panels,
  // menus and toasts are all left out.
  const keep = (orig) =>
    orig === page ||
    (orig.classList.contains('footer')) ||
    (orig.classList.contains('sidebar-date') && getComputedStyle(orig).display !== 'none') ||
    /^animation-portal/.test(orig.id)
  ;[...app.children].forEach((orig, i) => {
    const c = clone.children[i]
    if (!c) return
    if (!keep(orig)) c.setAttribute('data-shell-drop', '')
    else if (/^animation-portal/.test(orig.id)) c.innerHTML = ''
  })
  clone.querySelectorAll(':scope > [data-shell-drop]').forEach(el => el.remove())

  const pageClone = clone.querySelector(`:scope > #${CSS.escape(page.id)}`)
  if (!pageClone) return null
  // Every card becomes an empty loading card
  const areas = pageClone.querySelectorAll('.cards-area')
  if (!areas.length) return null
  areas.forEach((a, i) => { if (i === 0) a.innerHTML = skeletonHTML(); else a.remove() })
  pageClone.querySelectorAll('.empty-state, .skel-cards ~ .skel-cards').forEach(el => el.remove())
  // Headers as they sit at the top of the page, not mid-scroll
  pageClone.querySelectorAll('.page-header').forEach(h => { h.style.opacity = ''; h.style.transform = '' })

  // Big decorative drawings (the Gallery's background shape is ~80KB of path
  // data) are left out: the copy shares localStorage with the app's saved
  // canvases, so it has to stay small. They appear a moment later with the app.
  clone.querySelectorAll('svg').forEach(svg => {
    if (svg.innerHTML.length > 3000) svg.innerHTML = ''
  })

  clone.className = 'phone'
  clone.querySelectorAll('*').forEach(el => {
    TRANSIENT.forEach(t => el.classList.contains(t) && el.classList.remove(t))
    el.removeAttribute('contenteditable')
    el.removeAttribute('autofocus')
  })
  clone.querySelectorAll('input, textarea').forEach(el => { el.removeAttribute('value'); el.textContent = '' })

  return {
    tab,
    html: `<div class="app-wrap shell-snapshot" aria-hidden="true">${clone.outerHTML}</div>`,
    theme: document.documentElement.dataset.theme || '',
    wide: window.innerWidth >= 1000,
    at: Date.now(),
  }
}

export function saveShell() {
  if (soloItem) return
  try {
    const s = snapshot()
    if (!s) return
    // Never let this crowd out the app's saved canvases: skip it if it's
    // unexpectedly large
    if (s.html.length > MAX_SHELL) return
    const all = JSON.parse(localStorage.getItem(SHELL_KEY) || 'null') || {}
    all[s.tab === 'star' ? 'star' : 'easel'] = s
    localStorage.setItem(SHELL_KEY, JSON.stringify(all))
  } catch {
    // Storage full: drop the copies rather than leave a stale one
    try { localStorage.removeItem(SHELL_KEY) } catch { /* ignore */ }
  }
}

export function installShellSnapshot() {
  if (typeof window === 'undefined' || soloItem) return
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveShell()
  })
  window.addEventListener('pagehide', saveShell)
  // A first copy once the app has settled, in case it's closed without ever
  // being backgrounded cleanly
  window.addEventListener('load', () => setTimeout(() => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 0))
    idle(saveShell)
  }, 3000))
}
