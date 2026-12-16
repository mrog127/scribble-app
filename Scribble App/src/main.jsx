import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './styles/layout.css'
import './styles/cards.css'
import './styles/skeleton.css'
import './styles/duo.css'
// Mirrors the desktop hover styles onto .is-pressed for touch — must come last
// so it can override the hover rules it was generated from.
import './styles/touch-press.css'
import './menuScrollLock.js'
import { installPressState } from './pressState.js'
import { installOutbox, inFlight } from './outbox.js'
import { installPushSync } from './push.js'
import { installTheme } from './themes.js'
import { installRowFlashPill } from './rowFlashPill.js'
import { installShellSnapshot } from './shellSnapshot.js'
import { installDuoColumnSwipe } from './duoColumnSwipe.js'
import { installLoadReport, noteReload, logEvent } from './loadReport.js'   // TEMPORARY diagnostics

// Paint in the saved theme before the first render
installTheme()
installPressState()
// Row flashes play on the hover pill in the Dots themes
installRowFlashPill()
// Replay any writes that were made while offline
installOutbox()
// Keep the morning summary's time zone in step with the phone's clock
installPushSync()
// Keep a copy of the app's frame for index.html to paint on the next open
installShellSnapshot()
installDuoColumnSwipe()
installLoadReport()

// The app shell is cached by a service worker, so it opens (and starts) with no
// network. Registration is deliberately after load — it must never delay paint.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* http, or blocked */ })
  })
  // A newer build is out: switch to it. Two ways to find out —
  //  1. The page opened from the offline cache and the service worker then
  //     fetched a different page (it posts 'app-updated').
  //  2. The app has simply been left open (a dock app can run for days without
  //     ever reloading), so it checks the live page itself whenever it comes
  //     back to the front, and every 15 minutes.
  // It never reloads in front of you: the switch happens while the app is in
  // the background (on a phone, the moment you leave it; on a computer, also
  // when you switch to another window), never mid-typing or with a save still
  // in flight. The next time you look, it's already on the new version.
  // (It used to reload straight away if it had only just opened, and on a
  // window 'blur' — which iPhone also fires while the app is in use — both of
  // which showed up as a reload while being used.)
  let updatePending = false
  const typing = () => {
    const a = document.activeElement
    return !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName)))
  }
  const quiet = () => !typing() && inFlight() === 0
  const reloadIfQuiet = () => { if (updatePending && quiet() && (document.visibilityState === 'hidden' || desktopBlurred)) { noteReload('update, while away'); location.reload() } }
  const markUpdated = () => {
    if (updatePending) return
    updatePending = true
    logEvent('update waiting until the app is in the background')
    if (document.visibilityState === 'hidden' && quiet()) { noteReload('update, while in the background'); location.reload() }
  }
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'app-updated') markUpdated()
  })

  // The build's entry script is content-hashed, so a different name on the
  // live page means a new deploy
  const currentEntry = () => {
    const s = document.querySelector('script[type="module"][src*="/assets/"]')
    return s ? new URL(s.src, location.href).pathname : null
  }
  let lastCheck = 0
  const checkForUpdate = async () => {
    if (updatePending || !navigator.onLine) return
    if (Date.now() - lastCheck < 60000) return
    lastCheck = Date.now()
    const mine = currentEntry()
    if (!mine) return   // dev server: nothing to compare
    try {
      const res = await fetch('/index.html?v=' + Date.now(), { cache: 'no-store' })
      if (!res.ok) return
      const html = await res.text()
      const m = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/) || html.match(/<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/)
      if (m && new URL(m[1], location.href).pathname !== mine) {
        // Have the service worker download the new build first; it says
        // 'app-updated' once it's ready, so the switch is instant. Without
        // one (first visit, or not supported), just reload.
        const sw = navigator.serviceWorker?.controller
        logEvent('noticed a new version; downloading it')
        if (sw) { sw.postMessage({ type: 'refresh-shell' }) } else markUpdated()
      }
    } catch { /* offline or blocked: try again later */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') reloadIfQuiet()
    else checkForUpdate()
  })
  window.addEventListener('focus', checkForUpdate)
  // Computer only: switching to another window counts as away. On a phone
  // 'blur' also fires while the app is on screen, so it's ignored there.
  let desktopBlurred = false
  if (!matchMedia('(pointer: coarse)').matches) {
    window.addEventListener('blur', () => { desktopBlurred = true; reloadIfQuiet() })
    window.addEventListener('focus', () => { desktopBlurred = false })
  }
  setInterval(checkForUpdate, 15 * 60 * 1000)
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
