// ---- TEMPORARY: load diagnostics ----
// Settings → "Copy load report" copies what happened on the last few opens, to
// track down slow opens on the phone. Remove this file, its imports and the
// Settings button once that's solved.

const LOG_KEY = 'easels-load-log'
const REASON_KEY = 'easels-reload-reason'

export const loadMarks = { jsStart: Math.round(performance.now()) }
const openId = Date.now()

// Time (ms since the page started loading) the first time each step happens
export function markLoad(name) {
  if (!(name in loadMarks)) loadMarks[name] = Math.round(performance.now())
}

// Called just before the app reloads itself, so the next open can say why
export function noteReload(reason) {
  try { sessionStorage.setItem(REASON_KEY, reason) } catch { /* ignore */ }
}
let reloadReason = null
try { reloadReason = sessionStorage.getItem(REASON_KEY); sessionStorage.removeItem(REASON_KEY) } catch { /* ignore */ }

const entryOf = (html) => {
  const m = html && html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)
  return m ? m[1].split('/').pop() : null
}

async function snapshot() {
  const nav = performance.getEntriesByType('navigation')[0] || {}
  const fcp = performance.getEntriesByName('first-contentful-paint')[0]
  const assets = performance.getEntriesByType('resource')
    .filter(r => /\/assets\/[^/]+\.(js|css)$/.test(r.name))
    .map(r => `${r.name.split('/').pop()} ${Math.round(r.duration)}ms ${Math.round((r.transferSize || 0) / 1024)}KB${r.workerStart > 0 ? ' via-sw' : ''}`)

  let lsChars = 0
  const bigKeys = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      const n = k.length + (localStorage.getItem(k) || '').length
      lsChars += n
      if (n > 10000) bigKeys[k.replace(/state-[0-9a-f-]{20,}/, 'state-…')] = Math.round(n / 1000) + 'k'
    }
  } catch { /* ignore */ }

  let storage = null
  try {
    const e = await navigator.storage?.estimate?.()
    if (e) storage = `${(e.usage / 1e6).toFixed(1)}MB of ${(e.quota / 1e6).toFixed(0)}MB`
  } catch { /* ignore */ }

  let cachedEntry = null, cachedAssets = null, cacheNames = null
  try {
    cacheNames = await caches.keys()
    for (const n of cacheNames) {
      const c = await caches.open(n)
      const page = await c.match('/index.html')
      if (page) cachedEntry = entryOf(await page.text())
      cachedAssets = (await c.keys()).filter(q => q.url.includes('/assets/')).length
    }
  } catch { /* ignore */ }

  let liveEntry = null
  try {
    const r = await fetch('/index.html?v=' + Date.now(), { cache: 'no-store' })
    liveEntry = entryOf(await r.text())
  } catch { liveEntry = 'offline' }

  const s = document.querySelector('script[type="module"][src*="/assets/"]')
  return {
    id: openId,
    at: new Date(openId).toLocaleString(),
    opened: s ? s.src.split('/').pop() : '?',
    cachedPage: cachedEntry,
    livePage: liveEntry,
    cachedAssets,
    cacheNames,
    sw: navigator.serviceWorker?.controller ? 'controlling' : 'none',
    standalone: !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches),
    navType: nav.type,
    reloadReason,
    awayMin: window.__awayMin ?? '?',
    shell: window.__shellStatus || 'no shell script (old page)',
    htmlMs: Math.round(nav.responseEnd || 0),
    htmlViaSw: (nav.workerStart || 0) > 0,
    fcp: fcp ? Math.round(fcp.startTime) : null,
    ...loadMarks,
    assets,
    localStorage: `${Math.round(lsChars / 1000)}k chars`,
    bigKeys,
    storage,
  }
}

function save(rec) {
  try {
    const log = (JSON.parse(localStorage.getItem(LOG_KEY) || '[]') || []).filter(r => r.id !== rec.id)
    log.push(rec)
    localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-6)))
  } catch { /* ignore */ }
}

// Record this open twice: early (in case the app reloads itself straight
// away) and again once things have settled
export function installLoadReport() {
  if (typeof window === 'undefined') return
  window.addEventListener('load', () => {
    setTimeout(() => snapshot().then(save), 1500)
    setTimeout(() => snapshot().then(save), 12000)
  })
}

// The text the Settings button copies
export async function buildLoadReport() {
  const now = await snapshot()
  let log = []
  try { log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]') || [] } catch { /* ignore */ }
  return 'Easels load report\n' + JSON.stringify({ now, previousOpens: log.filter(r => r.id !== now.id) }, null, 1)
}
