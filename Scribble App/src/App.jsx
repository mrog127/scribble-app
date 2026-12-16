import { markLoad, logEvent } from './loadReport.js'   // TEMPORARY diagnostics
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { isRowDragging } from './rowDragLock.js'
import { flushSync } from 'react-dom'
import { ACCENT_COLORS, getCategoryAccent, getHomeAccent, getInboxAccent, mixHex } from './theme.js'
import { useTheme } from './useTheme.js'
import ActivePage from './components/ActivePage.jsx'
import CategoryPage from './components/CategoryPage.jsx'
import TabBar from './components/TabBar.jsx'
import AuthScreen from './components/AuthScreen.jsx'
import MenuPage, { useCategoryDragReorder } from './components/MenuPage.jsx'
import ArchiveAttachmentsModal from './components/ArchiveAttachmentsModal.jsx'
import DeleteConfirmModal from './components/DeleteConfirmModal.jsx'
import MoveAttachmentsModal from './components/MoveAttachmentsModal.jsx'
import DestinationPicker, { InboxIcon } from './components/DestinationPicker.jsx'
import { EaselBadge, easelIconKey } from './easelIcons.jsx'
import { useFlipRow, GALLERY_EXPANDED_EVENT } from './flipRow.js'
import { startAddMorph, startAddMorphClose, startSendToRow, startSendToToast, recentlyPressed, morphPanelIn, morphPanelOut, morphPageIn, morphPageOut, KB_PREDICT } from './addMorph.js'
import { kickBackdrops } from './backdropKick.js'
import { AppProvider, useAppContext } from './context/AppContext.jsx'
import { useActivatePress, CalendarIcon, formatSchedule } from './components/ScheduleBits.jsx'
import CalendarPopup from './components/CalendarPopup.jsx'
import { requestProjectFocus, setOpenInCanvas, setOpenEasel } from './searchFocus.js'
import { setMoveHandler } from './moveFx.js'
import { soloItem } from './soloWindow.js'
import PinnedDetailHost, { CentralMainDetailHost } from './components/PinnedDetailHost.jsx'
import { inFlight } from './outbox.js'

// ---- Where you were, kept across reloads ----
// iOS shuts a home-screen web app down soon after it's backgrounded, so the
// next open is a fresh page load. The page you were on, its scroll position,
// any open list item / note / link page, and a half-typed Add item draft are
// kept here, so that reload lands you right back where you left off.
const VIEW_KEY = 'easels-view'
const VIEW_MAX_AGE = 24 * 60 * 60 * 1000
// Away longer than this and the app opens on the Gallery instead (any half-typed
// draft is still kept). Shared with the pre-paint shell in index.html.
const AWAY_RESET_MS = 15 * 60 * 1000
function readView() {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null')
    if (!v || Date.now() - (v.at || 0) >= VIEW_MAX_AGE) return null
    if (Date.now() - lastSeen() >= AWAY_RESET_MS) return v.draft ? { draft: v.draft, at: v.at } : null
    return v
  } catch { return null }
}
function writeView(patch) {
  if (soloItem) return   // a page opened in its own window doesn't move the main window's place
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null') || {}
    localStorage.setItem(VIEW_KEY, JSON.stringify({ ...v, ...patch, at: Date.now() }))
  } catch { /* storage full or blocked: nothing to restore next time */ }
}
// When the app was last on screen. Stamped while it's visible and as it goes to
// the background, so the gap measured on the next open (or on coming back to a
// window left running) is time actually away.
const SEEN_KEY = 'easels-last-seen'
function lastSeen() {
  try { return Number(localStorage.getItem(SEEN_KEY)) || 0 } catch { return 0 }
}
function markSeen() {
  if (soloItem) return
  try { localStorage.setItem(SEEN_KEY, String(Date.now())) } catch { /* ignore */ }
}
// Something being typed into right now (don't navigate out from under it)
function typingNow() {
  const a = document.activeElement
  return !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName)))
}
const startupView = readView()
if (typeof window !== 'undefined') {
  markSeen()
  setInterval(() => { if (document.visibilityState === 'visible') markSeen() }, 30000)
  window.addEventListener('pagehide', markSeen)
  // Coming back to the front: the app's own listener (in AppInner) checks the
  // gap first, then this stamps it
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') markSeen()
    else setTimeout(markSeen, 0)
  })
}
import AddCanvasRow from './components/AddCanvasRow.jsx'
import { NoteDetailPage } from './components/NoteCard.jsx'
import { createPortal } from 'react-dom'
import { subscribeGalleryPulse, setOrderHold } from './galleryPulse.js'
import { registerKeyboardKeeper, keepKeyboardAlive } from './keyboardKeeper.js'
import { pasteInto } from './clipboard.js'
import { ListIcon as FeatherListIcon, FileIcon as FeatherFileIcon, LinkIcon as FeatherLinkIcon } from './components/FeatherIcons.jsx'

// Wraps every case-insensitive occurrence of `q` in `text` so the matched span
// can be tinted. Returns an array of strings and <mark> nodes.
function highlightMatch(text, q, tint) {
  const s = String(text || '')
  const needle = (q || '').trim().toLowerCase()
  if (!needle) return s
  const hay = s.toLowerCase()
  const out = []
  let from = 0
  let at = hay.indexOf(needle)
  while (at !== -1) {
    if (at > from) out.push(s.slice(from, at))
    out.push(
      <mark key={`${at}`} className="search-hit" style={{ background: tint }}>
        {s.slice(at, at + needle.length)}
      </mark>
    )
    from = at + needle.length
    at = hay.indexOf(needle, from)
  }
  if (from < s.length) out.push(s.slice(from))
  return out
}
import { AuthProvider, useAuth } from './context/AuthContext.jsx'
import { useScrollable } from './useScrollable.js'
import GalleryDecoration from './assets/gallery-page-decoration.svg?react'
import { isTileDragging } from './components/ProjectCard.jsx'
import { isCardDragging } from './components/useCardDragReorder.js'
import { isPhoneLayout, SPLIT_MOBILE_QUERY } from './layoutMode'

// Pull-to-refresh, iOS style: pulling down at the top of the active page drags
// the whole page down with rubber-band resistance, revealing the spinner in the
// gap above it. Crossing the threshold starts the refresh (the spinner starts
// spinning); letting go springs the page back up to a resting gap that holds the
// spinner until the refresh finishes, then the page springs home.
// Drives the page and spinner directly through the DOM for smoothness.
function usePullToRefresh(onRefresh) {
  const spinnerRef = useRef(null)
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  useEffect(() => {
    const app = document.getElementById('app')
    if (!app) return
    const THRESHOLD = 56   // pulled distance (after resistance) that triggers a refresh
    const HOLD = 56        // gap the page rests at while refreshing
    const RANGE = 240      // rubber band: the page can never be pulled past this
    const SPINNER = 28
    const SPRING = 'transform 450ms cubic-bezier(0.2, 0.9, 0.3, 1.12)'
    const s = { active: false, startY: 0, page: null, target: null, pull: 0, refreshing: false, holding: false, fingerDown: false, doneWaiting: false }

    // iOS's rubber-band curve: close to 1:1 at first, stiffening the further you go
    const band = (dy) => RANGE * (1 - 1 / (dy * 0.55 / RANGE + 1))

    // The page the gesture is actually over. The Settings sheet sits on top of the
    // homepage and scrolls its own .page, so its scroll position is what matters there.
    const pageFor = (target) =>
      target.closest('.settings-sheet')?.querySelector('.page') ||
      document.querySelector('#app .page:not(.page-exiting)')

    // True if anything the gesture is inside is scrolled down at all — not just
    // the page. Settings (and other pages) can scroll an inner box rather than
    // .page itself, which stays at scrollTop 0 and would read as "at the top".
    const scrolledAbove = (target, page) => {
      for (let el = target; el && el !== app; el = el.parentElement) {
        if (el.scrollTop > 0) return true
      }
      return !!page && page.scrollTop > 0
    }

    // Place the page and the spinner for a pulled distance. The spinner rides in
    // the middle of the gap opening above the page, fading and turning in as it comes.
    const paint = (pull, animate) => {
      s.pull = pull
      const page = s.page
      const el = spinnerRef.current
      const t = animate ? SPRING : 'none'
      if (page) {
        page.style.transition = t
        page.style.transform = pull > 0 ? `translateY(${pull}px)` : ''
      }
      if (el) {
        const y = (Math.min(pull, RANGE) - SPINNER) / 2 - 8
        el.style.transition = animate ? `${SPRING}, opacity 250ms ease` : 'none'
        el.style.opacity = s.refreshing ? '1' : String(Math.min(1, pull / THRESHOLD))
        el.style.transform = `translateX(-50%) translateY(${y}px)` + (s.refreshing ? '' : ` rotate(${pull * 4}deg)`)
      }
    }
    const settle = () => {
      const page = s.page
      paint(0, true)
      const el = spinnerRef.current
      if (el) el.style.opacity = '0'
      setTimeout(() => {
        if (s.pull !== 0) return
        if (page) { page.style.transition = ''; page.style.transform = '' }
        if (el) { el.style.transition = ''; el.classList.remove('spinning') }
        if (!s.refreshing && !s.active) s.page = null
      }, 450)
    }
    const finish = () => {
      s.refreshing = false; s.holding = false
      if (s.fingerDown) { s.doneWaiting = true; return }   // let go first
      settle()
    }
    const startRefresh = () => {
      if (s.refreshing) return
      s.refreshing = true
      const el = spinnerRef.current
      if (el) { el.classList.add('spinning'); el.style.opacity = '1' }
      if (navigator.vibrate) navigator.vibrate(8)
      const done = () => setTimeout(finish, 500)
      Promise.resolve(onRefreshRef.current && onRefreshRef.current()).then(done, done)
    }
    const release = () => {
      s.active = false; s.fingerDown = false
      if (s.doneWaiting) { s.doneWaiting = false; settle(); return }
      if (s.refreshing) { s.holding = true; paint(HOLD, true) }
      else settle()
    }

    const onStart = (e) => {
      if (s.refreshing || s.pull > 0) return
      // Only a drag on the page itself — never one inside a menu or popup over it
      // (Move to, Save to, Schedule…), which scrolls its own list instead
      if (!e.target.closest('.page') || e.target.closest('.note-detail-page, .footer, .save-to-panel')) return
      const page = pageFor(e.target)
      if (!page || scrolledAbove(e.target, page)) return
      s.page = page; s.target = e.target; s.startY = e.touches[0].clientY; s.active = true; s.fingerDown = true
    }
    const onMove = (e) => {
      if (!s.active) return
      // Reordering a row: the page stays put and never pulls to refresh
      if (isRowDragging()) { s.active = false; s.fingerDown = false; if (s.pull && !s.refreshing) settle(); return }
      if (!s.page || (s.pull === 0 && scrolledAbove(s.target, s.page))) { s.active = false; s.fingerDown = false; return }
      const dy = e.touches[0].clientY - s.startY
      if (dy <= 0) { if (s.pull) paint(0, false); return }
      e.preventDefault()
      const pull = band(dy)
      paint(pull, false)
      if (pull >= THRESHOLD) startRefresh()
    }
    const onEnd = () => {
      if (!s.active) return
      release()
    }

    // Desktop trackpad: a pull only counts after the page has come to REST at the top
    // (no wheel activity for 300ms while at scrollTop 0), then a deliberate scroll-up.
    // Momentum from scrolling up into the top keeps resetting the idle timer, so it
    // never arms — preventing accidental refreshes just from reaching the top.
    let wheelDy = 0, wheelTimer = null, idleTimer = null, topIdle = true, wheelPage = null, wheelTarget = null
    const scheduleIdle = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        if (s.refreshing) return
        const p = wheelPage || document.querySelector('#app .page:not(.page-exiting)')
        if (p && !scrolledAbove(wheelTarget || p, p)) topIdle = true
      }, 300)
    }
    const onWheel = (e) => {
      if (s.refreshing || s.active) return
      if (!e.target.closest('.page') || e.target.closest('.note-detail-page, .footer, .save-to-panel')) return
      const page = pageFor(e.target)
      if (!page) return
      wheelPage = page; wheelTarget = e.target
      const atTop = !scrolledAbove(e.target, page)
      if (!atTop) topIdle = false
      const pulling = atTop && topIdle && e.deltaY < 0 && Math.abs(e.deltaY) >= Math.abs(e.deltaX)
      if (!pulling) {
        if (wheelDy > 0) { wheelDy = 0; settle() }
        scheduleIdle()
        return
      }
      e.preventDefault()
      s.page = page; s.fingerDown = true
      wheelDy += -e.deltaY
      const pull = band(wheelDy)
      paint(pull, false)
      if (pull >= THRESHOLD) startRefresh()
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => {
        wheelDy = 0
        release()
        topIdle = false   // require settling at the top again before the next pull
        scheduleIdle()
      }, 150)
    }

    app.addEventListener('touchstart', onStart, { passive: true })
    app.addEventListener('touchmove', onMove, { passive: false })
    app.addEventListener('touchend', onEnd)
    app.addEventListener('touchcancel', onEnd)
    app.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      app.removeEventListener('touchstart', onStart)
      app.removeEventListener('touchmove', onMove)
      app.removeEventListener('touchend', onEnd)
      app.removeEventListener('touchcancel', onEnd)
      app.removeEventListener('wheel', onWheel)
      clearTimeout(wheelTimer)
      clearTimeout(idleTimer)
    }
  }, [])

  return spinnerRef
}

// Two pages up (one locked): drag a gutter to resize.
//   'a' — three columns, cards | pages: the two pages grow/shrink together,
//         keeping their proportions; once one is at its minimum the other keeps
//         going until both are. The cards column takes up the difference.
//   'b' — between the two pages: they trade width; nothing else moves.
// Widths live on :root for the session: --dual-p2-set / --dual-p3-set (three
// columns), --dual2-p3-set (two columns, the locked page's width).
// Returns false when not in that layout (the single-panel handle then applies).
const DUAL_MIN_PAGE = 320
// The cards column (its box, padding included) keeps its cards at least 384px
// wide: 384 + its left padding (28px; 48px on the Dots themes) + 48px right
const dualMinCards = () =>
  384 + 48 + (['dark-dots', 'light-dots'].includes(document.documentElement.dataset.theme) ? 48 : 28)
function startDualResize(e, which) {
  const app = document.getElementById('app')
  if (!app || !app.classList.contains('dual') || window.innerWidth < 1000) return false
  const sec = app.querySelector('.note-detail-page.open:not(.pinned-page)')
  const pin = app.querySelector('.note-detail-page.pinned-page')
  if (!sec || !pin) return false
  const wide = window.innerWidth > 1240
  if (!wide && which === 'a') return false
  const p2 = sec.getBoundingClientRect().width
  const p3 = pin.getBoundingClientRect().width
  const cards = sec.getBoundingClientRect().left
  const startX = e.clientX
  const root = document.documentElement.style
  const px = (v) => Math.round(v) + 'px'
  const onMove = (e2) => {
    const dx = e2.clientX - startX
    if (!wide) {
      // Two columns: only the locked page's width is stored; the other page fills the rest
      const d = Math.max(DUAL_MIN_PAGE - p3, Math.min(p2 - DUAL_MIN_PAGE, -dx))
      root.setProperty('--dual2-p3-set', px(p3 + d))
      return
    }
    if (which === 'a') {
      const total = p2 + p3
      const next = Math.max(2 * DUAL_MIN_PAGE, Math.min(total + cards - dualMinCards(), total - dx))
      let n2 = p2 * next / total, n3 = next - n2
      if (n2 < DUAL_MIN_PAGE) { n2 = DUAL_MIN_PAGE; n3 = next - n2 }
      if (n3 < DUAL_MIN_PAGE) { n3 = DUAL_MIN_PAGE; n2 = next - n3 }
      root.setProperty('--dual-p2-set', px(n2))
      root.setProperty('--dual-p3-set', px(n3))
    } else {
      const d = Math.max(DUAL_MIN_PAGE - p2, Math.min(p3 - DUAL_MIN_PAGE, dx))
      root.setProperty('--dual-p2-set', px(p2 + d))
      root.setProperty('--dual-p3-set', px(p3 - d))
    }
  }
  const onUp = () => {
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', onUp)
    document.body.classList.remove('resizing-detail')
  }
  document.body.classList.add('resizing-detail')
  document.addEventListener('pointermove', onMove)
  document.addEventListener('pointerup', onUp)
  return true
}

function AppInner() {
  const {
    categories, activeTodos, activeNotes, loading,
    addActiveTodo, addActiveNote, toggleActiveTodo, deleteActiveTodo, deleteActiveNote, updateActiveNote, reorderActiveTodos, reorderActiveNotes,
    addProjectTodo, addProjectNote, addProjectLink,
    setOpenDetail, setAutoEditNoteId, refresh,
    registerComposeHandler, addCategory, reorderCategories,
    openDetail, updateProjectNote, toggleProjectNoteActivated, setProjectNoteScheduled,
    inboxIds, isInboxId, addInboxItem, pinnedDetail, pinLocked,
  } = useAppContext()
  // Is this Add item destination the Inbox?
  const isInboxTarget = (t) => !!t && isInboxId(t.categoryId)
  const pullSpinnerRef = usePullToRefresh(refresh)

  // (see goToNewNote) Once the new note's page has closed, flash its row
  const prevOpenDetailRef = useRef(null)
  useEffect(() => {
    const prev = prevOpenDetailRef.current
    prevOpenDetailRef.current = openDetail
    const pending = newNoteNavRef.current
    if (!pending || openDetail || prev?.type !== 'note') return
    if (String(prev.id) !== String(pending.holder.id)) return
    newNoteNavRef.current = null
    // Already on the right page (goToNewNote went there): just flash the row —
    // or, if it hasn't been found yet, let it flash as soon as it is
    pending.closed = true
    if (pending.flash) setTimeout(pending.flash, 150)
  }, [openDetail])
  const openSearchResultRef = useRef(null)

  // A note opened from the footer (a new note) usually opens on the page it lands
  // on — its canvas card or the Gallery's notes card renders the note page. When
  // nothing on screen is showing that note (e.g. a new, not-displayed note added
  // from the Gallery or Settings), App opens it itself so it never silently fails.
  const [orphanNoteId, setOrphanNoteId] = useState(null)
  useEffect(() => {
    if (openDetail?.type !== 'note' || openDetail.central) { setOrphanNoteId(null); return }
    const id = openDetail.id
    const t = setTimeout(() => {
      if (!document.querySelector('#app > .note-detail-page:not(.pinned-page)')) setOrphanNoteId(id)
    }, 150)
    return () => clearTimeout(t)
  }, [openDetail])
  // If the note's own page turns up after all (its canvas finished mounting),
  // step aside so there's only ever one note page
  useEffect(() => {
    if (orphanNoteId == null) return
    const iv = setInterval(() => {
      if (document.querySelectorAll('#app > .note-detail-page:not(.pinned-page)').length > 1) setOrphanNoteId(null)
    }, 200)
    return () => clearInterval(iv)
  }, [orphanNoteId])
  let orphanNote = null
  if (orphanNoteId != null && openDetail?.type === 'note' && String(openDetail.id) === String(orphanNoteId)) {
    outer:
    for (const cat of categories) {
      for (const p of cat.projects) {
        const n = p.notes.find(x => String(x.id) === String(orphanNoteId))
        if (n) { orphanNote = { note: { ...n, categoryId: cat.id }, cat, proj: p }; break outer }
      }
    }
  }
  const categoryIds = categories.map(c => c.id)
  const categoriesRef = useRef(categories)
  categoriesRef.current = categories
  const [activeTab, setActiveTab] = useState(() => {
    // A page opened in its own window: its easel's page sits behind it
    if (soloItem) {
      if (soloItem.type === 'local-note') return 'star'
      const key = { todo: 'todos', note: 'notes', link: 'links' }[soloItem.type]
      const cat = categories.find(c => c.projects.some(p => (p[key] || []).some(x => String(x.id) === soloItem.id)))
      return cat ? cat.id : 'star'
    }
    const t = startupView?.tab
    return t && categories.some(c => c.id === t && !c.archived) ? t : 'star'
  })
  const [toolbarType, setToolbarType] = useState('list')
  const [inputFocused, setInputFocused] = useState(false)
  const inputFocusedRef = useRef(false)
  inputFocusedRef.current = inputFocused
  const [toolbarFadedIn, setToolbarFadedIn] = useState(false)
  // Mobile = below the 1000px desktop breakpoint. Drives the floating action bar.
  const [isPhoneWidth, setIsPhoneWidth] = useState(
    () => typeof window !== 'undefined' && !window.matchMedia('(min-width: 1000px)').matches
  )
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1000px)')
    const onChange = () => setIsPhoneWidth(!mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  // Narrow desktop (1000–1240px) with a detail page open: the window splits into
  // two columns and the left one runs the phone layout (header + floating bar).
  // `.split-m` on #app switches the CSS over (see splitMobileCss.js).
  const [isNarrowDesktop, setIsNarrowDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(SPLIT_MOBILE_QUERY).matches
  )
  useEffect(() => {
    const mq = window.matchMedia(SPLIT_MOBILE_QUERY)
    const onChange = () => setIsNarrowDesktop(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  // A locked page plus a second one beside it: on a wide window the sidebar
  // gives way to three columns (cards | second page | locked page), and the
  // cards column gets the control bar the same way.
  const dualDetail = !!openDetail && !!pinnedDetail
  const pinnedRef = useRef(null)
  pinnedRef.current = pinnedDetail
  const splitMobile = !isPhoneWidth && (dualDetail || (isNarrowDesktop && (!!openDetail || !!pinnedDetail)))
  const isMobileView = isPhoneWidth || splitMobile

  // Search — the control bar's trailing circle expands the pill into a search field
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef(null)

  // Re-render the whole app when the theme changes, so accent colours (which are
  // read at render time) refresh with it.
  const theme = useTheme()
  const dotsTheme = theme === 'dark-dots' || theme === 'light-dots'
  // The content type picked on the resting Add item pill (Dots themes)
  const pendingTypeRef = useRef(null)
  const typePickDownRef = useRef(null)   // which resting type button a press began on
  // Dark Dots draws the add box's content-type tabs with the canvas card tabs'
  // Feather icons (2px, selected one at 24px)
  const featherTabs = ['dark-dots', 'light-dots'].includes(theme)

  // Settings sheet — mobile only; desktop still reaches Settings via the nav tab
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsMounted, setSettingsMounted] = useState(false)
  const [settingsIn, setSettingsIn] = useState(false)   // drives the .open class
  useEffect(() => {
    if (settingsOpen) {
      // Mount offscreen first, then flip .open on a later frame — applying both in
      // one commit gives the browser no start value to transition from.
      setSettingsMounted(true)
      let inner = 0
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => setSettingsIn(true))
      })
      return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
    }
    setSettingsIn(false)
    // Keep it mounted through the slide-down so the exit animation can play
    const t = setTimeout(() => setSettingsMounted(false), 350)
    return () => clearTimeout(t)
  }, [settingsOpen])

  // Activation celebration on the gallery control: two orbit rotations (833ms
  // each), then a short flash, then back to no animation at all.
  const [galleryPulse, setGalleryPulse] = useState('')      // '' | 'spin' | 'flash'
  const [pulseAccent, setPulseAccent] = useState(null)
  const pulseTimers = useRef([])
  const categoriesForPulse = useRef(categories)
  categoriesForPulse.current = categories
  // A copy of the activated row flies to the gallery control, morphing into its
  // shape while its contents fade. The original stays put (the card also freezes
  // its order), so the list is undisturbed for the whole sequence.
  const FLOAT_MS = 500
  const flyRowToGallery = useCallback((itemId) => {
    const app = document.getElementById('app')
    const portal = document.getElementById('animation-portal-under')
    const row = document.querySelector(`.swipe-row[data-swipe-id="${itemId}"]`)
    // Both controls exist at every width — the inactive one is just display:none,
    // and would hand back a zero rect. Take the first that's actually laid out.
    const target = ['.mbar-gallery', '.tab-home']
      .map(sel => document.querySelector(sel))
      .find(el => el && el.offsetParent !== null && el.getBoundingClientRect().width > 0)
    if (!app || !portal || !row || !target) return false

    const appR = app.getBoundingClientRect()
    const from = row.getBoundingClientRect()
    const to = target.getBoundingClientRect()
    const targetRadius = getComputedStyle(target).borderRadius
    // Dark Dots: the copy is the row's own card grey, with no outline — not
    // Paintbrush's cream box
    const darkDots = ['dark-dots', 'light-dots'].includes(document.documentElement.dataset.theme)
    const cardBg = darkDots ? getComputedStyle(row.closest('.card') || row).backgroundColor : null
    // A card with no fill of its own (a pinned canvas on the Gallery) falls back
    // to the theme's card colour — light in Light Dots, not Dark Dots' grey
    const dotsCardBg = document.documentElement.dataset.theme === 'light-dots' ? '#FAFAFA' : '#2B2B2B'
    const cloneBg = darkDots ? (cardBg && cardBg !== 'rgba(0, 0, 0, 0)' ? cardBg : dotsCardBg) : '#F7F6F3'

    const clone = document.createElement('div')
    clone.style.cssText = [
      'position:absolute',
      `left:${from.left - appR.left}px`,
      `top:${from.top - appR.top}px`,
      `width:${from.width}px`,
      `height:${from.height}px`,
      'overflow:hidden',
      'pointer-events:none',
      `background:${cloneBg}`,
      darkDots ? 'border:none' : 'border:1px solid #C2C1BF',
      darkDots ? 'border-radius:32px' : 'border-radius:8px',
      'box-sizing:border-box',
      'opacity:1',
      `transition:left ${FLOAT_MS}ms ease, top ${FLOAT_MS}ms ease, width ${FLOAT_MS}ms ease, height ${FLOAT_MS}ms ease, border-radius ${FLOAT_MS}ms ease, opacity ${FLOAT_MS}ms ease`,
    ].join(';')

    const inner = row.cloneNode(true)
    inner.style.transition = `opacity ${Math.round(FLOAT_MS * 0.7)}ms ease`
    inner.style.opacity = '1'
    clone.appendChild(inner)
    portal.appendChild(clone)

    requestAnimationFrame(() => {
      clone.style.left = `${to.left - appR.left}px`
      clone.style.top = `${to.top - appR.top}px`
      clone.style.width = `${to.width}px`
      clone.style.height = `${to.height}px`
      clone.style.borderRadius = targetRadius
      clone.style.opacity = '0.5'   // arrives at 50%
      inner.style.opacity = '0'
    })
    setTimeout(() => clone.remove(), FLOAT_MS + 60)
    return true
  }, [])

  useEffect(() => subscribeGalleryPulse((categoryId, itemId) => {
    const idx = categoriesForPulse.current.findIndex(c => c.id === categoryId)
    pulseTimers.current.forEach(clearTimeout)
    pulseTimers.current = []
    setPulseAccent(idx >= 0 ? getCategoryAccent(idx) : null)

    // Cards hold their current order until the whole sequence finishes, so the
    // row only slides to its new slot at the very end.
    setOrderHold(true)
    const flew = flyRowToGallery(itemId)
    const startAt = flew ? FLOAT_MS : 0

    // 'float' runs during the fly-over so the desktop selector box can fade in
    // with it; then one rotation (555ms) + a quarter-rotation fade (139ms), a
    // beat at rest, and the 500ms-in / 500ms-out flash.
    setGalleryPulse('float')
    pulseTimers.current.push(setTimeout(() => setGalleryPulse('spin'), startAt))
    pulseTimers.current.push(setTimeout(() => {
      setGalleryPulse('flash')
      setOrderHold(false)      // list re-sorts as the flash begins
    }, startAt + 794))
    pulseTimers.current.push(setTimeout(() => {
      setGalleryPulse('')
      setPulseAccent(null)
    }, startAt + 1804))
  }), [flyRowToGallery])
  useEffect(() => () => pulseTimers.current.forEach(clearTimeout), [])

  const pulseVars = pulseAccent ? {
    '--pulse-base': pulseAccent.base,
    '--pulse-light': pulseAccent.light,
    '--pulse-dark': pulseAccent.dark,
    '--pulse-base-rgb': pulseAccent.baseRgb,
  } : undefined

  // Long-press page menu hanging off the gallery/easel circle
  const [pageMenuOpen, setPageMenuOpen] = useState(false)
  // The Easels menu grows out of the control bar's easel button, and folds
  // back into it (see addMorph.js)
  const pageMenuWasOpen = useRef(false)
  useLayoutEffect(() => {
    if (pageMenuOpen === pageMenuWasOpen.current) return
    pageMenuWasOpen.current = pageMenuOpen
    // The menu grows out of the bar's add item pill (and folds back into it),
    // while the easel button itself becomes the "Add new easel" pill, with a
    // 10% squeeze through the middle of the move
    const menu = document.querySelector('.card-context-menu.mbar-page-menu')
    const btn = document.querySelector('.mbar-circle.mbar-gallery')
    const pill = document.querySelector('.footer .add-row > .link-input-stack.add-stack') || document.querySelector('.add-stack')
    const easelPill = document.querySelector('.mbar-easel-wrap .easel-stack')
    const from = pill && pill.getBoundingClientRect().width ? pill : btn
    if (menu && from && from.getBoundingClientRect().width) {
      if (pageMenuOpen) morphPanelIn(menu, { el: from })
      else morphPanelOut(menu, { el: from })
    }
    if (isPhoneLayout() && easelPill && btn && btn.getBoundingClientRect().width) {
      if (pageMenuOpen) morphPanelIn(easelPill, { el: btn }, { squeeze: 0.1 })
      else morphPanelOut(easelPill, { el: btn }, { squeeze: 0.1, host: document.getElementById('app') })
    }
  }, [pageMenuOpen])
  // "Add new easel" row at the foot of the page menu
  const [addEaselOpen, setAddEaselOpen] = useState(false)
  const [addEaselName, setAddEaselName] = useState('')
  const addEaselRef = useRef(null)
  // Press-and-hold an easel to drag it — the same reorder the Easels page uses
  const easelListRef = useRef(null)
  const { onDragPointerDown: onEaselDrag } = useCategoryDragReorder(easelListRef, categories, reorderCategories, { ghostClass: 'easel-drag-ghost', ghostInset: { left: 4, right: 16, edge: '.mbar-page-menu' } })
  // A drag shouldn't also navigate: only a quick, still press counts as a tap
  const easelTap = useRef({})
  const closeAddEasel = useCallback(() => { setAddEaselOpen(false); setAddEaselName('') }, [])
  const submitAddEasel = useCallback(() => {
    const name = addEaselName.trim()
    if (!name) return
    const id = addCategory(name)
    closeAddEasel()
    setPageMenuOpen(false)
    if (id) handleTabChangeRef.current?.(id)
  }, [addEaselName, addCategory, closeAddEasel])
  const pageMenuTimerRef = useRef(null)
  const pageMenuFiredRef = useRef(false)
  const pageMenuWrapRef = useRef(null)

  const startPageMenuPress = useCallback(() => {
    pageMenuFiredRef.current = false
    clearTimeout(pageMenuTimerRef.current)
    pageMenuTimerRef.current = setTimeout(() => {
      pageMenuFiredRef.current = true
      setPageMenuOpen(true)
    }, 450)
  }, [])

  const cancelPageMenuPress = useCallback(() => {
    clearTimeout(pageMenuTimerRef.current)
  }, [])

  useEffect(() => () => clearTimeout(pageMenuTimerRef.current), [])

  // Dismissal is handled by the full-screen scrim rendered below, so a tap
  // anywhere — including the other control-bar buttons — only closes the menu.
  const [inputValue, setInputValue] = useState('')
  const [linkUrlValue, setLinkUrlValue] = useState('')

  // ---- Where you were (see readView / writeView) ----
  // The page you're on
  useEffect(() => { writeView({ tab: activeTab }) }, [activeTab])
  useEffect(() => { markLoad('appShown'); logEvent('app on screen') }, [])   // TEMPORARY diagnostics
  // Back after 15+ minutes away (a window that was left running rather than
  // reopened): land on the Gallery, as a fresh open would
  useEffect(() => {
    if (soloItem) return
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastSeen() < AWAY_RESET_MS) return
      if (typingNow() || inFlight() > 0) return
      // Unwind any open page (one opened from another closes back to it)
      for (let i = 0; i < 4; i++) setOpenDetail(prev => (prev?.central && pinnedRef.current) ? prev : null)
      setSearchOpen(false)
      setSettingsOpen(false)
      setPageMenuOpen(false)
      setHeaderOpacity(1)
      setHeaderTranslate(0)
      setActiveTab('star')
      requestAnimationFrame(() => {
        const page = document.querySelector('.page.active:not(.page-exiting)')
        if (page) page.scrollTop = 0
      })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // The open list item / note / link page: put back once on start (if the item
  // is still there), then kept up to date
  const viewRestoredRef = useRef(false)
  useEffect(() => {
    if (viewRestoredRef.current) { writeView({ detail: openDetail ? { type: openDetail.type, id: openDetail.id } : null }); return }
    viewRestoredRef.current = true
    if (soloItem) {
      const key = { todo: 'todos', note: 'notes', link: 'links' }[soloItem.type]
      let found = null
      if (soloItem.type === 'local-note') found = activeNotes.find(n => String(n.id) === soloItem.id)
      else categories.some(c => c.projects.some(p => (found = (p[key] || []).find(x => String(x.id) === soloItem.id))))
      if (found) setOpenDetail({ type: soloItem.type, id: found.id })
      return
    }
    const d = startupView?.detail
    if (!d || openDetail) return
    const exists = d.type === 'local-note'
      ? activeNotes.some(n => n.id === d.id)
      : categories.some(c => c.projects.some(p =>
          (d.type === 'todo' && p.todos.some(t => t.id === d.id)) ||
          (d.type === 'note' && p.notes.some(n => n.id === d.id)) ||
          (d.type === 'link' && p.links.some(l => l.id === d.id))))
    if (exists) setOpenDetail({ type: d.type, id: d.id })
  }, [openDetail]) // eslint-disable-line react-hooks/exhaustive-deps
  // ---- The locked page's row ----
  // Wherever its row shows (Gallery, Easel pages, attachment cards, link
  // tiles), it carries a lock at its right end in place of its usual trailing
  // markers. (Tapping it does nothing — the page is already open, pinned.)
  useEffect(() => {
    if (soloItem) return
    const style = document.createElement('style')
    style.id = 'locked-page-marks'
    document.head.appendChild(style)
    if (pinnedDetail && pinLocked) {
      const id = CSS.escape(String(pinnedDetail.id))
      const type = pinnedDetail.type
      const rowSels = [], cellSels = []
      if (type === 'todo') rowSels.push(`.swipe-row[data-swipe-id="${id}"]:has(.todo-row)`)
      if (type === 'note' || type === 'local-note') {
        rowSels.push(`.swipe-row[data-swipe-id="${id}"]:has(.note-row:not(.link-row))`)
        rowSels.push(`.todo-attach-row-wrap[data-attach-id="${id}"] .todo-swipe-row`)
      }
      if (type === 'link') {
        rowSels.push(`.swipe-row[data-swipe-id="${id}"]:has(.link-row)`)
        cellSels.push(`.link-grid-cell[data-swipe-id="${id}"]`)
      }
      const all = [...rowSels, ...cellSels]
      // A 20px lock drawn at a true 2px (its 24-unit art shown at 20px, so the
      // mask art carries 2.4), in black
      const art = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='11' width='16' height='10' rx='2'/%3E%3Cpath d='M8 11V7a4 4 0 0 1 8 0v4'/%3E%3C/svg%3E\")"
      style.textContent = `
        ${all.join(',\n')} { position: relative; }
        ${all.map(x => x + '::after').join(',\n')} {
          content: ''; position: absolute; right: 26px; top: 50%; width: 20px; height: 20px;
          transform: translateY(-50%); background: #000; pointer-events: none; z-index: 3;
          -webkit-mask: ${art} center / 20px 20px no-repeat; mask: ${art} center / 20px 20px no-repeat;
        }
        :root[data-theme="dark-dots"] :is(${all.join(', ')})::after { background: #FFF; }
        ${cellSels.length ? cellSels.map(x => x + '::after').join(',\n') + ' { top: auto; bottom: 23px; transform: none; }' : ''}
        :is(${all.join(', ')}) :is(.row-schedule-indicator, .todo-attach-indicator, .link-outlink-btn, .attach-row-unattach-btn, .link-tile-edit) { display: none !important; }
        /* Text stops 16px short of the mark (26px in + 20px icon + 16px) */
        ${rowSels.length ? `:is(${rowSels.join(', ')}) :is(.todo-row, .note-row) { padding-right: 62px !important; }` : ''}
        ${cellSels.length ? `:is(${cellSels.join(', ')}) .link-tile-text { padding-right: 46px !important; }` : ''}
      `
    }
    return () => style.remove()
  }, [pinnedDetail, pinLocked])

  // A page in its own window: Close shuts the window at once — no slide-down.
  // Anything not yet saved is saved first (the note's autosave flushes on
  // pagehide), and the window waits only for writes still on their way.
  useEffect(() => {
    if (!soloItem) return
    let closing = false
    const onPress = (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.note-detail-done') : null
      if (!btn || btn.textContent.trim() !== 'Close') return
      e.preventDefault()
      e.stopPropagation()
      if (closing) return
      closing = true
      window.dispatchEvent(new Event('pagehide'))
      const started = Date.now()
      const tryClose = () => {
        if (inFlight() === 0 || Date.now() - started > 3000) window.close()
        else setTimeout(tryClose, 30)
      }
      setTimeout(tryClose, 0)
    }
    document.addEventListener('pointerdown', onPress, true)
    document.addEventListener('mousedown', onPress, true)
    document.addEventListener('click', onPress, true)
    return () => {
      document.removeEventListener('pointerdown', onPress, true)
      document.removeEventListener('mousedown', onPress, true)
      document.removeEventListener('click', onPress, true)
    }
  }, [])
  // …and if the page closes any other way, the window goes with it
  useEffect(() => {
    if (!soloItem || !viewRestoredRef.current || openDetail) return
    const t = setTimeout(() => window.close(), 200)
    return () => clearTimeout(t)
  }, [openDetail])
  // Each page's scroll position: saved as you scroll, put back on start
  useEffect(() => {
    let timer = null
    const onScroll = (e) => {
      const el = e.target
      if (!(el instanceof Element) || !el.classList.contains('page') || !el.classList.contains('active')) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        const v = readView() || {}
        writeView({ scroll: { ...(v.scroll || {}), [activeTabRef.current]: el.scrollTop } })
      }, 200)
    }
    document.addEventListener('scroll', onScroll, true)
    return () => { document.removeEventListener('scroll', onScroll, true); clearTimeout(timer) }
  }, [])
  useLayoutEffect(() => {
    const top = startupView?.scroll?.[activeTab]
    if (!top) return
    // The cards fill in over the first frames; set it until it holds
    let n = 0
    const apply = () => {
      const page = document.querySelector('.page.active:not(.page-exiting)')
      if (page) page.scrollTop = top
      if (++n < 6 && (!page || Math.abs(page.scrollTop - top) > 2)) requestAnimationFrame(apply)
    }
    apply()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [headerOpacity, setHeaderOpacity] = useState(1)
  const [headerTranslate, setHeaderTranslate] = useState(0)
  // ---- "@" canvas picker ----
  // Typing `@` anywhere in the add field opens a canvas tag: the `@` and what's
  // typed after it read as one highlighted token, and a menu lists matching
  // canvases from every page (and the Inbox, for "@inbox"). Return / tapping
  // one commits it — the token leaves the text and that canvas becomes the
  // destination. Backspace while the tag is open just closes it, leaving the
  // `@…` as ordinary text (the next Backspace deletes as usual); deleting the
  // `@` itself closes it too. (Backspace first deletes the tag's own letters;
  // only with just the "@" left does it close the tag.)
  const [ccActive, setCcActive] = useState(false)
  const [ccPick, setCcPick] = useState(null)   // { categoryId, projectId } | null
  const [ccStart, setCcStart] = useState(0)    // index of the tag's "@"
  const [ccEnd, setCcEnd] = useState(0)        // end of the tag (the caret)
  const ccQuery = ccActive ? inputValue.slice(ccStart + 1, ccEnd) : ''

  const ccMatches = useMemo(() => {
    if (!ccActive) return []
    const q = ccQuery.trim().toLowerCase()
    const out = []
    // The Inbox, at the top
    if (inboxIds && (!q || 'inbox'.includes(q))) {
      out.push({ categoryId: inboxIds.categoryId, projectId: inboxIds.projectId, name: 'Inbox', categoryName: '', inbox: true })
    }
    categories.forEach((cat, catIdx) => {
      // An Easel's name matches all of its canvases
      const easelHit = !!q && (cat.name || '').toLowerCase().includes(q)
      ;(cat.projects || []).forEach(proj => {
        if (proj.archived) return
        if (!q || easelHit || (proj.name || '').toLowerCase().includes(q)) {
          out.push({ categoryId: cat.id, projectId: proj.id, name: proj.name, categoryName: cat.name, accentIdx: catIdx })
        }
      })
    })
    return out
  }, [ccActive, ccQuery, categories, inboxIds])

  // Highlighted canvas: whatever the user tapped, else the first match — but
  // with nothing typed after the "@" yet, the first Easel's first canvas (the
  // Inbox is listed above it, but a bare "@" + Return files to a canvas)
  const ccSelected = useMemo(() => {
    if (!ccActive) return null
    if (ccPick) {
      const hit = ccMatches.find(m => m.projectId === ccPick.projectId)
      if (hit) return hit
    }
    if (!ccQuery.trim()) return ccMatches.find(m => !m.inbox) || ccMatches[0] || null
    return ccMatches[0] || null
  }, [ccActive, ccPick, ccMatches, ccQuery])

  const ccAccentOf = (m) => (m?.inbox ? getInboxAccent() : getCategoryAccent(m?.accentIdx ?? 0))
  const ccAccent = ccSelected ? ccAccentOf(ccSelected) : null
  const ccSelectedRef = useRef(null)
  ccSelectedRef.current = ccSelected
  const ccRangeRef = useRef({ start: 0, end: 0 })
  ccRangeRef.current = { start: ccStart, end: ccEnd }

  const ccClose = useCallback(() => { setCcActive(false); setCcPick(null) }, [])

  // Commit the highlighted canvas: it becomes the Save-to destination and the
  // tag leaves the text (the rest of what's typed stays).
  const ccCommit = useCallback((pick) => {
    if (pick) {
      if (!pick.inbox) setSaveToTab(pick.categoryId)
      setSaveToProject({ categoryId: pick.categoryId, projectId: pick.projectId })
    }
    const { start, end } = ccRangeRef.current
    const raw = inputValueRef.current || ''
    let before = raw.slice(0, start), after = raw.slice(end)
    // don't leave two spaces where the tag was
    if (/\s$/.test(before) && (/^\s/.test(after) || !after)) before = before.replace(/\s$/, '')
    const next = before + after
    setCcActive(false)
    setCcPick(null)
    setInputValue(next)
    const input = inputRef.current
    if (!input) return
    if (!next && window.matchMedia?.('(pointer: coarse)').matches && document.activeElement === input) {
      // Phone: the field is empty again, but iOS only re-reads that for
      // auto-capitalisation when a field gains focus — so focus hops to the
      // keyboard keeper and straight back (the keyboard stays up), and the next
      // letter typed is a capital again
      input.value = ''
      keepKeyboardAlive()
      input.focus({ preventScroll: true })
      return
    }
    // the caret goes back to where the tag was
    requestAnimationFrame(() => { try { input.setSelectionRange(before.length, before.length) } catch {} })
  }, [])

  // Runs on every keystroke in the add field.
  const handleAddInputChange = useCallback((raw, caret = raw.length) => {
    const prev = inputValueRef.current || ''
    if (ccActive) {
      // Losing the "@" (or the caret moving back before it) closes the tag.
      // Everything typed after it refines the search, spaces included.
      if (raw[ccStart] !== '@' || caret <= ccStart) ccClose()
      else setCcEnd(caret)
      setInputValue(raw)
      return
    }
    // A freshly typed "@" — anywhere in the text — opens a tag
    if (raw.length === prev.length + 1 && caret > 0 && raw[caret - 1] === '@' &&
        raw.slice(0, caret - 1) + raw.slice(caret) === prev) {
      setCcActive(true)
      setCcPick(null)
      setCcStart(caret - 1)
      setCcEnd(caret)
    }
    setInputValue(raw)
  }, [ccActive, ccStart, ccClose])

  // Add item: the Save to menu opens only from the folder button, and the
  // content type is picked from a small menu off the type button
  const [saveToOpen, setSaveToOpen] = useState(false)
  const [typeMenuOpen, setTypeMenuOpen] = useState(false)
  const [addTitleFocused, setAddTitleFocused] = useState(false)   // the caret is in Add item's title field
  const [saveToProject, setSaveToProject] = useState(null)   // { categoryId, projectId } — the Inbox's ids for the Inbox
  const [saveToTab, setSaveToTab] = useState(null)           // Easel whose canvases show in the Save to card
  // Add item opened asking for the canvas first (an Easel card's plus, or the
  // add pill on an Easel page): Save to opens on that Easel's canvases
  const [pickCanvasMode, setPickCanvasMode] = useState(false)
  // The canvas picked that way on an Easel page, kept (and gone straight to)
  // for as long as you stay on that Easel
  const easelPickRef = useRef(null)                          // { tab, categoryId, projectId }
  // The Easel card whose plus opened Save to (until a canvas is picked): the
  // menu grows straight out of it, and Cancel folds it back in, closing Add item
  const composeCardRef = useRef(null)
  const lastAddedRef = useRef(null)                          // last project saved to (in-memory, until refresh)
  const pageAddedRef = useRef(null)                          // { tab, categoryId, projectId } last canvas added to while on this page
  const pendingComposeRef = useRef(null)                     // { categoryId, projectId } from a project-card "Add" button
  // A list item page's Notes / Links plus opens Add item over the page: what's
  // sent to that canvas as a note / link goes through the page's own onAdd
  // (which attaches it to the item)
  const composeAttachRef = useRef(null)                      // { categoryId, projectId, onAdd }
  const [composeOverDetail, setComposeOverDetail] = useState(false)
  const saveToScrollRef = useRef(null)                       // the Save to list scroller
  const saveToSearchRef = useRef(null)                       // the Save to search field

  // Whenever the Save-to list is shown (or its page / destination changes),
  // centre the chosen canvas so the panel never opens scrolled away from it.
  useEffect(() => {
    if (!inputFocused || !saveToOpen) return
    const id = requestAnimationFrame(() => {
      const scroller = saveToScrollRef.current
      if (!scroller) return
      const sel = scroller.querySelector('.save-to-option.is-current')
      if (!sel) return
      const sRect = scroller.getBoundingClientRect()
      const eRect = sel.getBoundingClientRect()
      scroller.scrollTop += (eRect.top - sRect.top) - (scroller.clientHeight - eRect.height) / 2
      scroller.classList.toggle('scrolled', scroller.scrollTop > 4)
    })
    return () => cancelAnimationFrame(id)
  }, [inputFocused, saveToOpen, saveToTab, saveToProject])
  const scrollSelPendingRef = useRef(false)                  // scroll the Save to list to the selected option on open
  const prevInputFocused = useRef(false)
  const [addAsActiveFlag, setAddAsActiveFlag] = useState(true)
  // Long-press Display in Add item: a date the new item will be displayed on
  const [addScheduleDate, setAddScheduleDate] = useState(null)
  const [addCalOpen, setAddCalOpen] = useState(false)
  const addDisplayPress = useActivatePress({
    onTap: () => {
      if (addScheduleDate) setAddScheduleDate(null)
      else setAddAsActiveFlag(v => !v)
    },
    onLongPress: () => setAddCalOpen(true),
  })

  // Per-category expand/collapse state (persisted). Lifted here so the shared
  // footer can show its text box only when the active category is collapsed.
  const [collapsedMap, setCollapsedMap] = useState({})
  const readCollapsedLS = (catId) => {
    try { return localStorage.getItem(`cat-collapsed-${catId}`) === 'true' } catch { return false }
  }
  const getCollapsed = useCallback((catId) => (
    catId in collapsedMap ? collapsedMap[catId] : readCollapsedLS(catId)
  ), [collapsedMap])

  // Both writers read the current state through this ref rather than from inside
  // a setState updater. The updater has to be PURE: StrictMode runs it twice,
  // and the old version wrote localStorage inside it, so on the first toggle of
  // a category (before the map had a key for it) the second run read back the
  // value the first run had just written and flipped it straight back — the tap
  // re-rendered but the state never changed, and it took a second tap to work.
  const collapsedMapRef = useRef(collapsedMap)
  collapsedMapRef.current = collapsedMap
  const currentCollapsed = (catId) => (
    catId in collapsedMapRef.current ? collapsedMapRef.current[catId] : readCollapsedLS(catId)
  )
  const writeCollapsed = (catId, next) => {
    try { localStorage.setItem(`cat-collapsed-${catId}`, next ? 'true' : 'false') } catch {}
    setCollapsedMap(prev => ({ ...prev, [catId]: next }))
  }

  // Jumping to an item (search result, or a canvas sublabel in the collapsed
  // view) has to put the Easel back in its Expanded state first — the canvas
  // and its rows don't exist in the collapsed one.
  const expandCategory = useCallback((catId) => {
    if (!currentCollapsed(catId)) return
    writeCollapsed(catId, false)
  }, [])

  const toggleCollapsed = useCallback((catId) => {
    writeCollapsed(catId, !currentCollapsed(catId))
  }, [])

  const activeCategoryCollapsed = categoryIds.includes(activeTab) && getCollapsed(activeTab)
  // The footer text box is available on the homescreen and on every category page
  // (items are always added from the footer); only the Menu page has none.
  // Desktop keeps Add item and search on Settings too (mobile Settings is a sheet)
  const footerInputMode = activeTab === 'star' || categoryIds.includes(activeTab) || (activeTab === 'menu' && !isMobileView)

  // The canvas last added to is remembered only for as long as we stay on the
  // same page; changing pages drops it so the top canvas takes over again.
  useEffect(() => { pageAddedRef.current = null; easelPickRef.current = null }, [activeTab])

  // Reset to star tab if active category tab is deleted
  useEffect(() => {
    if (activeTab !== 'star' && activeTab !== 'menu' && !categories.some(c => c.id === activeTab)) {
      setActiveTab('star')
    }
  }, [categories]) // eslint-disable-line

  // The default destination for the "Save to..." card:
  //  - the Gallery → the Inbox
  //  - an Easel's page → that page's first canvas — or, right after adding to
  //    one of this Easel's canvases, that canvas, for as long as you stay on
  //    the page (adding to the Inbox or another Easel goes back to the first)
  //  - a canvas card's add button → that canvas (pendingComposeRef, below)
  // The Save to card's canvas list opens on the page's Easel (or, from the
  // Gallery, the first Easel). Archived projects are never offered.
  const computeSaveDefault = useCallback(() => {
    const onEasel = categoryIds.includes(activeTab)
    const browse = onEasel ? activeTab : (categories.find(c => c.projects.some(p => !p.archived))?.id ?? categories[0]?.id ?? null)
    if (onEasel) {
      const cat = categories.find(c => c.id === activeTab)
      const picked = easelPickRef.current
      if (picked && picked.tab === activeTab && cat?.projects.some(p => p.id === picked.projectId && !p.archived)) {
        return { tab: activeTab, target: { categoryId: activeTab, projectId: picked.projectId } }
      }
      const added = pageAddedRef.current
      if (added && added.tab === activeTab && added.categoryId === activeTab &&
          cat?.projects.some(p => p.id === added.projectId && !p.archived)) {
        return { tab: activeTab, target: { categoryId: activeTab, projectId: added.projectId } }
      }
      const first = cat?.projects.find(p => !p.archived)
      if (first) return { tab: activeTab, target: { categoryId: activeTab, projectId: first.id } }
    }
    return { tab: browse, target: inboxIds }
  }, [categories, activeTab, categoryIds, inboxIds])

  // Apply the default each time the Save to card opens (input focused). A pending
  // compose request (from a project card's "Add" button) wins over the default.
  useEffect(() => {
    if (inputFocused && footerInputMode && !prevInputFocused.current) {
      let askCat = null   // ask for one of this Easel's canvases first
      let displayed = false   // new items are not displayed unless asked…
      if (pendingComposeRef.current) {
        const { categoryId, projectId, onAdd, pickCanvas } = pendingComposeRef.current
        pendingComposeRef.current = null
        composeAttachRef.current = onAdd ? { categoryId, projectId, onAdd } : null
        setSaveToTab(categoryId)
        setSaveToProject({ categoryId, projectId })
        if (pickCanvas) askCat = categoryId
        // …except from an Easel card's plus on the Gallery, where they're Displayed
        if (pickCanvas && activeTab === 'star') displayed = true
      } else {
        composeAttachRef.current = null
        setComposeOverDetail(false)
        // every fresh open starts on the list type — unless it was opened from
        // one of the resting pill's type buttons
        setToolbarType(pendingTypeRef.current || 'list')
        pendingTypeRef.current = null
        const { tab, target } = computeSaveDefault()
        setSaveToTab(tab)
        setSaveToProject(target)
        // On an Easel page, Add item first asks which of its canvases — until
        // one's been picked on this visit
        const picked = easelPickRef.current
        if (categoryIds.includes(activeTab) && !(picked && picked.tab === activeTab)) askCat = activeTab
      }
      // (asking only makes sense with more than one canvas to choose from)
      const liveCanvases = askCat ? (categories.find(c => c.id === askCat)?.projects || []).filter(p => !p.archived).length : 0
      if (liveCanvases > 1) {
        setPickCanvasMode(true)
        setSaveToOpen(true)
      } else {
        setPickCanvasMode(false)
      }
      setAddAsActiveFlag(displayed)
      setAddScheduleDate(null)
      setAddCalOpen(false)
      scrollSelPendingRef.current = true   // scroll the list to the selected canvas
      // The app was closed (or reloaded) mid-draft: bring the draft back
      const draft = readView()?.draft
      if (draft && (draft.text || draft.url) && !inputValueRef.current) {
        setInputValue(draft.text || '')
        setLinkUrlValue(draft.url || '')
        if (draft.type) setToolbarType(draft.type)
        if (draft.saveTo) {
          if (!isInboxId(draft.saveTo.categoryId)) setSaveToTab(draft.saveTo.categoryId)
          setSaveToProject(draft.saveTo)
        }
      }
    }
    prevInputFocused.current = inputFocused
  }, [inputFocused, footerInputMode, computeSaveDefault]) // eslint-disable-line react-hooks/exhaustive-deps

  // The Add item draft, kept while you type (cleared once it's sent or
  // dismissed) so a reload of the app can bring it back
  const inputValueRef = useRef('')
  inputValueRef.current = inputValue
  useEffect(() => {
    if (!inputValue && !linkUrlValue) { writeView({ draft: null }); return }
    if (!inputFocused) return
    writeView({ draft: { text: inputValue, url: linkUrlValue, type: toolbarType, saveTo: saveToProject } })
  }, [inputFocused, inputValue, linkUrlValue, toolbarType, saveToProject])

  // Once the Save to list has rendered with its selection, scroll it so the
  // selected canvas is centered in view (only when the panel just opened).
  useEffect(() => {
    if (!scrollSelPendingRef.current) return
    if (!inputFocused || !footerInputMode) { scrollSelPendingRef.current = false; return }
    scrollSelPendingRef.current = false
    const raf = requestAnimationFrame(() => {
      const scroller = saveToScrollRef.current
      const sel = scroller?.querySelector('.save-to-option.is-current')
      if (!scroller || !sel) return
      const sRect = scroller.getBoundingClientRect()
      const eRect = sel.getBoundingClientRect()
      scroller.scrollTop += (eRect.top - sRect.top) - (scroller.clientHeight - eRect.height) / 2
      scroller.classList.toggle('scrolled', scroller.scrollTop > 4)
    })
    return () => cancelAnimationFrame(raf)
  }, [saveToProject, saveToTab, inputFocused, footerInputMode])

  // Desktop: while the Save-to panel is open the page dims, but the canvas the
  // item is headed for stays at full opacity. Tag its wrapper in the live DOM.
  useEffect(() => {
    const on = inputFocused && footerInputMode
    const sel = on && saveToProject
      ? document.querySelector(`[data-project-id="${saveToProject.projectId}"]`)
      : null
    document.querySelectorAll('.save-target').forEach(el => { if (el !== sel) el.classList.remove('save-target') })
    if (sel) sel.classList.add('save-target')
    return () => { sel?.classList.remove('save-target') }
  }, [inputFocused, footerInputMode, saveToProject, activeTab, categories])

  // Desktop: while adding an item, the canvas it's headed for (when it's on the
  // page in view) switches to Add item's content type and scrolls so its top is
  // level with the top of the Add item box — room is made below the last card
  // when it couldn't otherwise scroll that high (taken away again on close)
  const saveScrollPadRef = useRef(null)   // { el, pad } — the scroller we padded
  useEffect(() => {
    // (the page animates its padding — these changes land at once)
    const setPad = (el, v) => {
      const t = el.style.transition
      el.style.transition = 'none'
      el.style.paddingBottom = v
      el.offsetHeight   // eslint-disable-line no-unused-expressions
      el.style.transition = t
    }
    const restore = () => {
      const r = saveScrollPadRef.current
      if (r) { setPad(r.el, r.pad); r.el.style.paddingTop = r.padTop; r.el.classList.remove('save-fit'); saveScrollPadRef.current = null }
    }
    const on = inputFocused && footerInputMode && saveToProject && !isInboxId(saveToProject.categoryId) && !isPhoneLayout()
    if (!on) { restore(); return }
    requestProjectFocus({ projectId: saveToProject.projectId, categoryId: saveToProject.categoryId, type: toolbarType })
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => { raf2 = requestAnimationFrame(() => {
      const card = [...document.querySelectorAll(`.page [data-project-id="${saveToProject.projectId}"]`)].find(el => el.offsetParent && !el.closest('.exiting'))
      const box = document.querySelector('.footer.add-open')
      if (!card || !box) return
      let scroller = card.parentElement
      while (scroller && scroller !== document.body) {
        const oy = getComputedStyle(scroller).overflowY
        if (oy === 'auto' || oy === 'scroll') break
        scroller = scroller.parentElement
      }
      if (!scroller || scroller === document.body) return
      if (saveScrollPadRef.current && saveScrollPadRef.current.el !== scroller) restore()
      if (!saveScrollPadRef.current) saveScrollPadRef.current = { el: scroller, pad: scroller.style.paddingBottom, padTop: scroller.style.paddingTop }
      // (the Easel's header steps out of the way while its canvas is lined up)
      scroller.classList.add('save-fit')
      // Its own padding, without any we added earlier
      setPad(scroller, saveScrollPadRef.current.pad)
      const basePad = parseFloat(getComputedStyle(scroller).paddingBottom) || 0
      const sRect = scroller.getBoundingClientRect()
      const delta = card.getBoundingClientRect().top - box.getBoundingClientRect().top
      // A canvas already above the box (the first on the page) can't scroll up
      // to it — room is made above the cards instead. It's added with the scroll
      // moved by the same amount (so nothing jumps), and the smooth scroll below
      // then eases the canvas down into place.
      const ref = saveScrollPadRef.current
      if (ref.natTop == null) { ref.natTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0; ref.extraTop = 0 }
      const cardY0 = scroller.scrollTop + delta - ref.extraTop   // the scroll that would line it up, without extra room
      const extraTop = Math.max(0, -cardY0)
      const target = Math.max(0, cardY0) + 0
      if (extraTop !== ref.extraTop) {
        const t = scroller.style.transition
        scroller.style.transition = 'none'
        scroller.style.paddingTop = extraTop ? (ref.natTop + extraTop) + 'px' : ref.padTop
        scroller.offsetHeight   // eslint-disable-line no-unused-expressions
        scroller.style.transition = t
        scroller.scrollTop += extraTop - ref.extraTop
        ref.extraTop = extraTop
      }
      // Where the content ends (in scroll coordinates), and the bottom padding
      // that lets the scroll reach the target
      const contentEnd = Math.max(0, ...[...scroller.children].map(c => c.getBoundingClientRect().bottom - sRect.top + scroller.scrollTop))
      const need = target + scroller.clientHeight - contentEnd
      if (need > basePad) setPad(scroller, need + 'px')
      scroller.scrollTo({ top: target, behavior: 'smooth' })
    }) })
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2) }
  }, [inputFocused, footerInputMode, saveToProject, activeTab, toolbarType, isInboxId])

  // Register the compose handler so a project card's "Add ..." button can open
  // the footer preset to that project + content type (focus synchronously).
  useEffect(() => {
    registerComposeHandler((target) => {
      if (!target) return
      // An Easel card's plus names only the Easel: its first canvas stands in
      // until one is picked from the Save to menu that opens first
      const projectId = target.projectId ?? categoriesRef.current.find(c => c.id === target.categoryId)?.projects.find(p => !p.archived)?.id
      if (projectId == null) return
      pendingComposeRef.current = { categoryId: target.categoryId, projectId, onAdd: target.onAdd, pickCanvas: !!target.pickCanvas }
      setComposeOverDetail(!!target.onAdd)
      setToolbarType(target.type)
      // Add item grows out of the plus that was pressed (and Cancel pours back
      // into it)
      // (out of the whole card the plus sits in, not the button)
      const btn = recentlyPressed()
      const bar = document.querySelector('.add-stack')?.closest('.footer')
      composeCardRef.current = null
      if (target.pickCanvas) {
        // (Save to grows out of the Easel card itself — see the effect below —
        // so Add item, hidden under it, doesn't also morph)
        composeCardRef.current = btn?.closest('.card') || null
      } else if (btn && bar && !bar.classList.contains('add-open')) startAddMorph(btn.closest('.card') || btn, bar)
      inputRef.current?.focus()
    })
  }, [registerComposeHandler])

  // Keep the current selection valid as data changes (e.g. a project is deleted or
  // archived); fall back to the default when it goes stale.
  useEffect(() => {
    const valid = saveToProject && (isInboxId(saveToProject.categoryId) ||
      categories.find(c => c.id === saveToProject.categoryId)?.projects.some(p => p.id === saveToProject.projectId && !p.archived))
    if (!valid) {
      const { tab, target } = computeSaveDefault()
      setSaveToTab(tab)
      setSaveToProject(target)
    }
  }, [categories]) // eslint-disable-line react-hooks/exhaustive-deps

  // Resize the phone to sit exactly above the keyboard on mobile.
  // vv.height = visible area above keyboard; vv.offsetTop = how far iOS scrolled
  // the layout viewport (non-zero when iOS auto-scrolls to reveal the input).
  // Setting height = vv.height + translateY(vv.offsetTop) keeps the phone
  // anchored to the top of the visual viewport with the correct height,
  // regardless of dvh/innerHeight mismatches on iOS Safari.
  useEffect(() => {
    const vv = window.visualViewport
    const phone = document.getElementById('app')
    if (!vv || !phone) return
    const update = () => {
      // While Add item is opening, until the keyboard's own resize arrives, the
      // phone already takes the height it'll have above the keyboard (the last
      // keyboard's height) — so the opening box is never under the keys
      let h = vv.height
      const kb = window.innerHeight - vv.height
      if (kb > 150) KB_PREDICT.save(kb)
      else if (inputFocused && KB_PREDICT.active()) h = window.innerHeight - KB_PREDICT.height()
      phone.style.setProperty('--ivh', h + 'px')
      phone.style.transform = vv.offsetTop > 0 ? `translateY(${vv.offsetTop}px)` : ''
    }
    // Search raises the keyboard too, so it needs the same viewport tracking —
    // otherwise .phone stays full height and the search bar sits under the keys.
    let settle = 0
    if (inputFocused || searchOpen) {
      vv.addEventListener('resize', update)
      vv.addEventListener('scroll', update)
      update()
      // No keyboard after all (a hardware one): back to the real height
      settle = setTimeout(update, KB_PREDICT.WINDOW + 50)
    } else {
      phone.style.removeProperty('--ivh')
      phone.style.transform = ''
    }
    return () => {
      clearTimeout(settle)
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [inputFocused, searchOpen])

  // Delay faded-in by one frame so CSS transition fires correctly
  useEffect(() => {
    if (inputFocused) {
      const raf = requestAnimationFrame(() => setToolbarFadedIn(true))
      return () => cancelAnimationFrame(raf)
    } else {
      setToolbarFadedIn(false)
      toolbarIndicatorMounted.current = false
      setSaveToOpen(false)
      setTypeMenuOpen(false)
    }
  }, [inputFocused])

  const inputRef = useRef(null)
  const linkUrlRef = useRef(null)
  const addRowRef = useRef(null)

  // ---- Easels menu: the control bar's open / close motion (phone) ----
  // Opening, the Easel / Gallery circle becomes the "Add new easel" field: the
  // field (an overlay laid over the bar, see layout.css) grows rightward out of
  // the circle to the bar's full width, while the add pill and search circle
  // slide right and fade out. Closing reverses it: the field shrinks back
  // leftward into the circle and the others slide left and fade back in.
  const easelAnimsRef = useRef([])
  const easelWasOpenRef = useRef(false)
  useLayoutEffect(() => {
    const row = addRowRef.current
    if (!row || !isPhoneLayout()) return
    const wrap = row.querySelector(':scope > .mbar-easel-wrap')
    const gal = row.querySelector(':scope > .mbar-gallery-wrap')
    const others = [...row.querySelectorAll(':scope > .link-input-stack:not(.easel-stack):not(.search-stack), :scope > .mbar-search')]
    // The overlay spans from the circle's left edge to the last control's
    // right; inside it, the field rests over the add pill's slot
    const pill = others.find(el => el.classList.contains('link-input-stack'))
    const search = others.find(el => el.classList.contains('mbar-search'))
    if (wrap && gal) {
      const last = others[others.length - 1] || gal
      const left = gal.offsetLeft
      const right = last.offsetLeft + last.offsetWidth
      wrap.style.setProperty('--ew-left', left + 'px')
      wrap.style.setProperty('--ew-width', Math.max(right - left, gal.offsetWidth) + 'px')
      if (pill) {
        wrap.style.setProperty('--ew-rest-left', (pill.offsetLeft - left) + 'px')
        wrap.style.setProperty('--ew-rest-width', pill.offsetWidth + 'px')
      }
    }
    const ease = 'cubic-bezier(0.4, 0, 0.2, 1)'
    easelAnimsRef.current.forEach(a => a.cancel())
    easelAnimsRef.current = []
    if (pageMenuOpen) {
      easelWasOpenRef.current = true
      // The circle moves and grows into the add pill's place, which fades
      // under it; search slides right and fades
      if (pill) easelAnimsRef.current.push(pill.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' }))
      if (search) easelAnimsRef.current.push(search.animate(
        [{ transform: 'translateX(0)', opacity: 1 }, { transform: 'translateX(56px)', opacity: 0 }],
        { duration: 280, easing: ease, fill: 'forwards' }))
      if (gal) easelAnimsRef.current.push(gal.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' }))
    } else if (easelWasOpenRef.current) {
      easelWasOpenRef.current = false
      if (pill) pill.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], { duration: 300 })
      if (search) search.animate(
        [{ transform: 'translateX(56px)', opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }],
        { duration: 280, easing: ease })
      // The circle comes back as the field finishes moving back into it
      if (gal) gal.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: 300 })
    }
  }, [pageMenuOpen])
  const addTapRef = useRef(null)   // press origin, so a swipe doesn't open the field
  const tabBarRef = useRef(null)
  const indicatorRef = useRef(null)
  const toolbarIndicatorRef = useRef(null)
  const indicatorMounted = useRef(false)
  const prevIndicatorTab = useRef(activeTab)
  const toolbarIndicatorMounted = useRef(false)

  // The pill grows into the full box the moment it's focused, and that reflow can
  // leave iOS with the keyboard up but no live caret. Re-assert focus once the new
  // layout has settled so typing works without needing a second tap.
  useEffect(() => {
    if (!inputFocused || !isMobileView) return
    const el = inputRef.current
    if (!el) return
    const raf = requestAnimationFrame(() => {
      const ae = document.activeElement
      if (ae !== el && ae !== linkUrlRef.current) el.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [inputFocused, isMobileView, toolbarType])
  const pendingAnimRef = useRef(null)
  const pendingProjectAnimRef = useRef(null)

  // Tab transition state
  const TRANSITION_MS = 190
  const [exitingTab, setExitingTab] = useState(null)
  const [transitionDir, setTransitionDir] = useState(null) // 'left' | 'right'
  const [isTransitioning, setIsTransitioning] = useState(false)
  const transitionTimerRef = useRef(null)

  // Finger-tracked drag/swipe carousel state
  const [dragActive, setDragActive] = useState(false)       // current page wears .tab-drag-from
  const [dragIncoming, setDragIncoming] = useState(null)    // { tab } mounted as the .drag-incoming overlay

  const handleTabChange = useCallback((newTab) => {
    if (newTab === activeTab) return
    // Close any open detail when navigating — except a page open beside a
    // pinned one, which stays until its Done (or another page replaces it)
    setOpenDetail(prev => (prev?.central && pinnedRef.current) ? prev : null)
    if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current)
    const tabs = ['star', ...categoryIds, 'menu']
    const currentIdx = tabs.indexOf(activeTab)
    const newIdx = tabs.indexOf(newTab)
    const dir = currentIdx === -1 || newIdx >= currentIdx ? 'left' : 'right'
    setHeaderOpacity(1)
    setHeaderTranslate(0)
    setExitingTab(activeTab)
    setActiveTab(newTab)
    setTransitionDir(dir)
    setIsTransitioning(true)
    transitionTimerRef.current = setTimeout(() => {
      setExitingTab(null)
      setIsTransitioning(false)
      setTransitionDir(null)
    }, TRANSITION_MS)
  }, [activeTab, categoryIds]) // eslint-disable-line


  // Results are split: things you can currently see first, then everything in a
  // checked/archived state (including anything inside an archived canvas).
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return { visible: [], archived: [] }
    const visible = []
    const archived = []
    categories.forEach((cat, catIdx) => {
      (cat.projects || []).forEach(proj => {
        const projArchived = !!proj.archived
        const projGone = projArchived
        const base = {
          categoryId: cat.id,
          projectId: proj.id,
          projectName: proj.name,
          categoryName: cat.name,
          accentIdx: catIdx,
        }
        const push = (row, isArchived) => (isArchived ? archived : visible).push({ ...row, projArchived })
        // The canvas itself
        if ((proj.name || '').toLowerCase().includes(q)) {
          push({ ...base, key: `c-${proj.id}`, itemId: proj.id, type: 'canvas', title: proj.name || '', hidden: projGone }, projGone)
        }
        ;(proj.todos || []).forEach(t => {
          const title = t.text || ''
          if (title.toLowerCase().includes(q)) {
            push({ ...base, key: `t-${proj.id}-${t.id}`, itemId: t.id, type: 'list', title, hidden: !!t.checked }, projGone || !!t.checked)
          }
        })
        ;(proj.notes || []).forEach(n => {
          const title = n.text || ''
          if (title.toLowerCase().includes(q)) {
            push({ ...base, key: `n-${proj.id}-${n.id}`, itemId: n.id, type: 'note', title, hidden: !!n.archived }, projGone || !!n.archived)
          }
        })
        ;(proj.links || []).forEach(l => {
          const title = l.title || l.url || ''
          if (title.toLowerCase().includes(q) || (l.url || '').toLowerCase().includes(q)) {
            push({ ...base, key: `l-${proj.id}-${l.id}`, itemId: l.id, type: 'link', title, hidden: !!l.archived }, projGone || !!l.archived)
          }
        })
      })
    })
    return { visible: visible.slice(0, 100), archived: archived.slice(0, 100) }
  }, [searchQuery, categories])

  // Backstop: if the synchronous focus in the tap handler didn't take, grab it here.
  useEffect(() => {
    if (!searchOpen) return
    const raf = requestAnimationFrame(() => {
      if (document.activeElement !== searchInputRef.current) {
        searchInputRef.current?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [searchOpen])

  // iPhone Duo front screen: the search panel grows out of the rail's Search
  // button at the right edge, and pours back into it (addMorph.js)
  const searchFromRef = useRef(null)
  useLayoutEffect(() => {
    if (!searchOpen || !searchFromRef.current) return
    const card = document.querySelector('.search-panel .save-to-card')
    if (card) morphPanelIn(card, { rect: searchFromRef.current, radius: 24 }, { side: true })
    searchFromRef.current = null
  }, [searchOpen])

  const closeSearch = useCallback(() => {
    if (document.documentElement.classList.contains('duo-rail')) {
      const card = document.querySelector('.search-panel .save-to-card')
      const btn = document.querySelector('.footer .mbar-search')
      if (card && btn) {
        // (the copy that pours back lives in a stand-in for the panel, which
        // its styles hang off, until it has gone)
        const host = document.createElement('div')
        host.className = 'save-to-panel search-panel'
        host.style.cssText = 'position:fixed;inset:0;padding:0;margin:0;background:none;box-shadow:none;border:none;pointer-events:none;z-index:60;display:block;opacity:1;transform:none;'
        document.getElementById('app')?.appendChild(host)
        morphPanelOut(card, { el: btn }, { side: true, host })
        setTimeout(() => host.remove(), 1500)
      }
    }
    setSearchOpen(false)
    setSearchQuery('')
    searchInputRef.current?.blur()
  }, [])

  // Desktop: clicking anywhere outside the search field or its results dismisses
  // search. (Mobile keeps its own affordances — the panel covers the screen and
  // the bar has a close X.)
  useEffect(() => {
    if (!searchOpen) return
    if (isPhoneLayout()) return
    const onDown = (e) => {
      if (e.target.closest('.search-stack') || e.target.closest('.search-panel')) return
      closeSearch()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [searchOpen, closeSearch])

  // opts.onFlashed: called once the row has been scrolled to and flashed.
  // r.itemId may be a function, for a new item whose temporary id is swapped
  // for its real one while we're still looking for its row.
  const openSearchResult = useCallback((r, opts = {}) => {
    // Everything the destination needs to make this item visible: the content tab,
    // an expand if the canvas is collapsed, and whichever hide-toggle is hiding it.
    const isCanvas = r.type === 'canvas'
    const focusReq = {
      projectId: r.projectId,
      categoryId: r.categoryId,
      // A canvas result shouldn't force a particular content tab
      type: isCanvas ? null : r.type,
      expand: true,
      showCompleted: r.type === 'list' && (r.hidden || r.projArchived),
      showArchivedNotes: r.type === 'note' && (r.hidden || r.projArchived),
      showArchivedLinks: r.type === 'link' && (r.hidden || r.projArchived),
      showArchivedCanvases: !!r.projArchived,
    }
    // Fires before navigating and again while hunting — a card that hasn't
    // mounted yet can't hear the first one.
    requestProjectFocus(focusReq)
    closeSearch()
    // Inbox items live in the Inbox card at the top of the Gallery
    const inInbox = isInboxId(r.categoryId)
    if (!inInbox) expandCategory(r.categoryId)
    handleTabChange(inInbox ? 'star' : r.categoryId)
    // Wait for the destination canvas + its content tab to render, scroll the row
    // itself into view, then flash it once the smooth scroll has actually settled.
    const itemIdNow = () => (typeof r.itemId === 'function' ? r.itemId() : r.itemId)
    let tries = 0
    const hunt = setInterval(() => {
      requestProjectFocus(focusReq)
      const scope = document.querySelector(`[data-project-id="${r.projectId}"]`)
        || document.querySelector(`[data-archived-id="${r.projectId}"]`)
      // Canvas results flash the whole card; item results flash their row.
      // A page sorted by content type has no canvas wrappers at all, so fall
      // back to finding the row anywhere on the page (links sit in a grid cell).
      const page = document.querySelector('.page.active:not(.page-exiting)')
      const row = isCanvas
        ? scope?.querySelector('.card')
        : (scope?.querySelector(`.swipe-row[data-swipe-id="${itemIdNow()}"]`)
          || page?.querySelector(`.swipe-row[data-swipe-id="${itemIdNow()}"], .link-grid-cell[data-swipe-id="${itemIdNow()}"]`))
      if (!row) {
        if (++tries > 40) clearInterval(hunt)
        return
      }
      clearInterval(hunt)

      const doFlash = () => {
        // Look the row up again: a new item's row is re-created when its
        // temporary id is swapped for the real one, which can happen between
        // finding it and flashing it (always, when the flash waits on a note)
        const id = itemIdNow()
        const live = (row.isConnected && !isCanvas) ? row
          : isCanvas ? row
          : (document.querySelector(`[data-project-id="${r.projectId}"] .swipe-row[data-swipe-id="${id}"]`)
            || document.querySelector(`.page.active:not(.page-exiting) .swipe-row[data-swipe-id="${id}"], .page.active:not(.page-exiting) .link-grid-cell[data-swipe-id="${id}"]`)
            || row)
        live.classList.remove('search-flash')
        void live.offsetWidth
        live.classList.add('search-flash')
        setTimeout(() => live.classList.remove('search-flash'), 1500)
        opts.onFlashed?.()
      }
      // opts.deferFlash(fn): hand the flash back to be played later instead
      const flash = () => (opts.deferFlash ? opts.deferFlash(doFlash) : doFlash())

      // Revealing the item changes the card's height (expand animation, plus rows
      // that were hidden), so one scroll pass lands against a moving layout.
      // Scroll, let it settle, then correct and only then flash.
      const settleAndScroll = () => {
        scrollRowIntoView(row)
        const page = row.closest('.page')
        let done = false
        const finish = () => {
          if (done) return
          done = true
          page?.removeEventListener('scrollend', finish)
          // Second pass: if the expand shifted it out of view, nudge and flash after.
          const rect = row.getBoundingClientRect()
          const pr = page?.getBoundingClientRect()
          const offscreen = pr && (rect.top < pr.top + 24 || rect.bottom > pr.bottom - 24)
          if (offscreen) {
            scrollRowIntoView(row)
            setTimeout(flash, 450)
          } else {
            flash()
          }
        }
        page?.addEventListener('scrollend', finish, { once: true })
        setTimeout(finish, 700)
      }

      // Give the reveal (expand + re-render) a beat before measuring anything.
      setTimeout(settleAndScroll, 360)
    }, 60)
  }, [closeSearch, handleTabChange, expandCategory, isInboxId])
  openSearchResultRef.current = openSearchResult

  /* Three-dot menus open below their button; if the menu would hang off the
     bottom of the window, flip it above instead. They're rendered inline all
     over the app, so one observer on #app covers every one of them.
     The flip is applied as inline style rather than a class: React owns these
     elements' className and rewrites it on every re-render, which would drop the
     flip mid-close and snap the menu back down. */
  useEffect(() => {
    const app = document.getElementById('app')
    if (!app) return
    const flipped = new WeakSet()
    const timers = new WeakMap()

    const place = (menu) => {
      const r = menu.getBoundingClientRect()
      if (r.bottom <= window.innerHeight - 8) return
      const anchor = menu.parentElement?.getBoundingClientRect()
      if (anchor && anchor.top - r.height - 6 < 8) return   // no room up there either
      flipped.add(menu)
      menu.style.top = 'auto'
      menu.style.bottom = 'calc(100% + 6px)'
      menu.style.transform = 'translateY(8px)'
      requestAnimationFrame(() => { menu.style.transform = 'translateY(0)' })
    }

    const unplace = (menu) => {
      if (!flipped.delete(menu)) return
      menu.style.transform = 'translateY(8px)'   // fade out downward, in place
      clearTimeout(timers.get(menu))
      timers.set(menu, setTimeout(() => {
        menu.style.top = ''
        menu.style.bottom = ''
        menu.style.transform = ''
      }, 240))
    }

    const obs = new MutationObserver(muts => {
      muts.forEach(m => {
        const el = m.target
        if (!el.classList || !el.classList.contains('card-context-menu')) return
        if (el.classList.contains('row-action-menu')) return   // positioned from JS already
        if (el.classList.contains('open')) {
          if (flipped.has(el)) return
          clearTimeout(timers.get(el))
          place(el)
        } else {
          unplace(el)
        }
      })
    })
    obs.observe(app, { attributes: true, attributeFilter: ['class'], subtree: true })
    return () => obs.disconnect()
  }, [])

  // Let the gallery's canvas sublabels reuse this navigation
  useEffect(() => setOpenInCanvas(openSearchResult), [openSearchResult])
  useEffect(() => setOpenEasel((id) => handleTabChange(id)))

  // Refs for swipe-to-change-tab gesture (avoids re-registering listeners on every state change)
  const activeTabRef = useRef(activeTab)
  const tabOrderRef = useRef(['star', ...categoryIds, 'menu'])
  const handleTabChangeRef = useRef(handleTabChange)
  const dragRef = useRef(null)        // live gesture state (shared with the layout effect)
  const dragFrameRef = useRef(null)   // applies a drag frame; set inside the gesture effect
  const slideToTabRef = useRef(null)  // runs the swipe carousel to a tab without a finger; set inside the gesture effect
  useEffect(() => { activeTabRef.current = activeTab }, [activeTab])
  // Swipe carousel: Home → each project. On mobile the old Menu tab is gone —
  // Settings is a sheet now — so swiping past the last project must not land on it.
  useEffect(() => {
    tabOrderRef.current = isMobileView
      ? ['star', ...categoryIds]
      : ['star', ...categoryIds, 'menu']
  }, [categoryIds, isMobileView])
  useEffect(() => { handleTabChangeRef.current = handleTabChange }, [handleTabChange])

  // Phone: a list item / note / link page opened by tapping its row grows out
  // of that row (and shrinks back into it on close) — see morphPageIn
  useEffect(() => {
    const app = document.getElementById('app')
    if (!app) return
    let pressed = { row: null, at: 0 }
    const rowOf = new WeakMap()   // page → the row it opened from
    const onDown = (e) => {
      const row = e.target instanceof Element ? e.target.closest('.todo-row, .note-row') : null
      pressed = { row, at: performance.now() }
    }
    const mobile = () => window.innerWidth < 1000
    const mo = new MutationObserver(muts => {
      muts.forEach(m => {
        const page = m.target
        if (!(page instanceof Element) || !page.classList.contains('note-detail-page')) return
        const wasOpen = /(^|\s)open(\s|$)/.test(m.oldValue || '')
        const isOpen = page.classList.contains('open')
        if (isOpen && !wasOpen) {
          const row = pressed.row
          // (on the iPhone Duo the page slides in from the left instead —
          // styles/duo.css)
          if (document.documentElement.classList.contains('duo')) return
          if (!mobile() || !row || !row.isConnected || performance.now() - pressed.at > 1500 || page.contains(row)) return
          pressed = { row: null, at: 0 }
          if (morphPageIn(page, row)) rowOf.set(page, row)
        } else if (!isOpen && wasOpen) {
          const row = rowOf.get(page)
          rowOf.delete(page)
          if (row && mobile()) morphPageOut(page, row)
        }
      })
    })
    mo.observe(app, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true })
    window.addEventListener('pointerdown', onDown, true)
    return () => { mo.disconnect(); window.removeEventListener('pointerdown', onDown, true) }
  }, [])

  // Drag/swipe between tabs — a finger-tracked carousel. The current page's
  // content follows the finger and fades out while the adjacent page's content
  // slides in and fades in (headers cross-fade in place). Release past half the
  // screen width — or a fast flick — commits to the new page; otherwise it snaps
  // back. Only the cards travel; per-frame updates are written as CSS custom
  // properties straight onto the page elements (no React re-render per frame).
  useEffect(() => {
    // Mobile only, both paths. The handlers bail on width themselves rather than
    // the effect skipping setup, so the listeners survive a resize.
    const app = document.getElementById('app')
    if (!app) return

    const ANIM_MS = 190
    const GUTTER = 16    // constant gap between the two card columns, all through the drag
    const EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)'
    let animating = false   // snap/commit animation in flight

    const fromPage = () => app.querySelector('.page.tab-drag-from') || app.querySelector('.page.active:not(.drag-incoming)')
    const toPage = () => app.querySelector('.page.drag-incoming')

    const setVars = (pg, v) => {
      if (!pg) return
      if (v.x !== undefined) pg.style.setProperty('--tab-x', `${v.x}px`)
      if (v.op !== undefined) pg.style.setProperty('--tab-op', String(v.op))
      if (v.hop !== undefined) pg.style.setProperty('--tab-hdr-op', String(v.hop))
      if (v.trans !== undefined) pg.style.setProperty('--tab-trans', v.trans)
    }
    const clearFromVars = () => {
      const fp = fromPage()
      if (!fp) return
      ;['--tab-x', '--tab-op', '--tab-hdr-op', '--tab-trans'].forEach(p => fp.style.removeProperty(p))
    }

    // One column step = the measured page width + the gutter. Measuring the actual
    // page avoids window.innerWidth drift, and the explicit gutter keeps the columns
    // exactly GUTTER apart for the whole drag (no overlap, no jitter).
    const measureStep = (s) => {
      const fp = fromPage()
      const w = (fp && fp.getBoundingClientRect().width) || window.innerWidth
      s.W = w
      s.step = w + GUTTER
    }

    const frame = (s, dx) => {
      if (!s || !s.engaged) return
      if (s.edge) { setVars(fromPage(), { x: dx, op: 1, hop: 1 }); return }
      const p = Math.min(1, Math.abs(dx) / s.W)
      const base = s.dir === 'next' ? s.step : -s.step
      setVars(fromPage(), { x: dx, op: 1 - p, hop: 1 - p })
      setVars(toPage(), { x: dx + base, op: p, hop: p })
    }
    // Exposed so the layout effect can position the incoming page before it paints.
    dragFrameRef.current = (dx) => frame(dragRef.current, dx)

    // The same carousel, run by a button instead of a finger: the page slides
    // away as though `toTab` sat beside it on the `dir` side ('prev' = to the
    // left). Returns false when it can't run, so the caller falls back.
    slideToTabRef.current = (toTab, dir) => {
      if (window.innerWidth >= 1000 || animating || dragRef.current) return false
      if (toTab === activeTabRef.current) return false
      const s = { programmatic: true, id: -1, engaged: true, edge: false, dir, toTab, dx: 0, v: 0, lastT: performance.now() }
      measureStep(s)
      dragRef.current = s
      animating = true   // holds off finger gestures until it lands
      setDragActive(true)
      setDragIncoming({ tab: toTab })
      let tries = 0
      const go = () => {
        if (dragRef.current !== s) return
        if (!toPage() && tries++ < 30) { setTimeout(go, 16); return }
        frame(s, 0)
        void toPage()?.offsetWidth   // lay the start position down before the slide
        finalize(true)
      }
      setTimeout(go, 16)
      return true
    }

    const engage = (dx) => {
      const s = dragRef.current
      const tabs = tabOrderRef.current
      const idx = tabs.indexOf(activeTabRef.current)
      s.dir = dx < 0 ? 'next' : 'prev'
      const toIdx = s.dir === 'next' ? idx + 1 : idx - 1
      s.engaged = true
      measureStep(s)
      if (idx === -1 || toIdx < 0 || toIdx >= tabs.length) {
        s.edge = true; s.toTab = null
        setDragActive(true)
      } else {
        s.edge = false; s.toTab = tabs[toIdx]
        setDragActive(true)
        setDragIncoming({ tab: s.toTab })
      }
      try { app.setPointerCapture(s.id) } catch { /* ignore */ }
    }

    const finalize = (commit) => {
      const s = dragRef.current
      if (!s) return
      const willCommit = commit && !!s.toTab
      const toTab = s.toTab, dir = s.dir, step = s.step
      const trans = `transform ${ANIM_MS}ms ${EASE}, opacity ${ANIM_MS}ms ${EASE}`
      animating = true
      setVars(fromPage(), { trans })
      setVars(toPage(), { trans })
      if (willCommit) {
        setVars(fromPage(), { x: dir === 'next' ? -step : step, op: 0, hop: 0 })
        setVars(toPage(), { x: 0, op: 1, hop: 1 })
      } else {
        setVars(fromPage(), { x: 0, op: 1, hop: 1 })
        setVars(toPage(), { x: dir === 'next' ? step : -step, op: 0, hop: 0 })
      }
      window.setTimeout(() => {
        if (willCommit) {
          // Old pages unmount (carrying their inline vars); the incoming page keeps
          // its instance and simply becomes active — a seamless handoff.
          setOpenDetail(prev => (prev?.central && pinnedRef.current) ? prev : null)
          setHeaderOpacity(1)
          setHeaderTranslate(0)
          setActiveTab(toTab)
        } else {
          clearFromVars()   // overlay stays offscreen until it unmounts
        }
        setDragActive(false)
        setDragIncoming(null)
        animating = false
      }, ANIM_MS + 20)
      dragRef.current = null
    }

    const onDown = (e) => {
      if (window.innerWidth >= 1000) return   // pointer-drag switching is mobile-only
      // A gesture may start while the previous tab animation is still settling —
      // onMove holds it un-engaged until that lands, so consecutive swipes don't
      // have to wait out the full transition.
      // A gesture still on record when a new press lands has ended without its
      // release reaching us (the element under the finger went away, or a handler
      // swallowed the pointerup). Left in place it would block every swipe after
      // it until the app was restarted — so it's dropped. Only a second finger
      // during a live drag is ignored.
      const prev = dragRef.current
      if (prev) {
        if (prev.wheel) return
        if (prev.engaged && prev.id !== e.pointerId && performance.now() - prev.lastT < 1000) return
        if (prev.engaged) finalize(false)
        dragRef.current = null
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const t = e.target
      // Rows used to own the horizontal gesture (swipe-to-reveal), so they were
      // excluded here. That's gone — a horizontal drag on a row now switches tabs.
      if (t.closest('.note-detail-page')) return
      // A canvas card is being rearranged — it owns the gesture
      if (isCardDragging()) return
      // Allow drags that start anywhere on a page (incl. project-card text boxes)
      // or on the footer's text-box row (the add-row), but not the tab bar.
      if (!t.closest('.page') && !t.closest('.add-row')) return
      dragRef.current = { fromTile: !!t.closest('.link-tile'), startX: e.clientX, startY: e.clientY, id: e.pointerId, engaged: false, edge: false, dir: null, toTab: null, dx: 0, W: window.innerWidth, step: window.innerWidth + GUTTER, lastX: e.clientX, lastT: performance.now(), v: 0 }
    }

    const onMove = (e) => {
      const s = dragRef.current
      if (!s || e.pointerId !== s.id) return
      // Previous commit still animating: keep the gesture alive but re-baseline to
      // the finger's current position, so it engages from here the moment the
      // animation lands instead of jumping by however far you've already moved.
      if (!s.engaged && animating) {
        s.startX = e.clientX
        s.startY = e.clientY
        s.lastX = e.clientX
        s.lastT = performance.now()
        return
      }
      const dx = e.clientX - s.startX
      const dy = e.clientY - s.startY
      if (!s.engaged) {
        // A link tile, canvas card or row has been lifted for a reorder — it owns
        // the gesture, whichever way the finger moves first
        if (isTileDragging() || isCardDragging() || isRowDragging()) { dragRef.current = null; return }
        // Starting on a tile: hold off long enough for the lift to claim it
        if (s.fromTile && Math.abs(dx) < 12) return
        // Hand off to vertical scrolling only when the gesture is clearly vertical:
        // a long drop AND meaningfully steeper than it is wide.
        if (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(dx) * 1.8) { dragRef.current = null; return }
        // Engage on a short horizontal move; a diagonal still counts as a swipe.
        if (Math.abs(dx) < 5 || Math.abs(dx) < Math.abs(dy) * 0.45) return
        engage(dx)
      }
      const now = performance.now()
      const dt = now - s.lastT
      if (dt > 0) s.v = (e.clientX - s.lastX) / dt
      s.lastX = e.clientX; s.lastT = now
      let cdx = s.dir === 'next' ? Math.max(-s.step, Math.min(0, dx)) : Math.min(s.step, Math.max(0, dx))
      if (s.edge) cdx = cdx / 3   // rubber-band when there's no neighbor
      s.dx = cdx
      frame(s, cdx)
    }

    const onUp = (e) => {
      const s = dragRef.current
      if (!s || (e.pointerId !== undefined && e.pointerId !== s.id)) return
      if (!s.engaged) { dragRef.current = null; return }
      if (s.edge) { finalize(false); return }
      const passedHalf = Math.abs(s.dx) > s.W * 0.2
      const flick = Math.abs(s.v) > 0.12 && Math.abs(s.dx) > 6 &&
        ((s.dir === 'next' && s.v < 0) || (s.dir === 'prev' && s.v > 0))
      finalize(passedHalf || flick)
    }

    const onCancel = (e) => {
      const s = dragRef.current
      if (!s || (e.pointerId !== undefined && e.pointerId !== s.id)) return
      if (!s.engaged) { dragRef.current = null; return }
      finalize(false)
    }

    // Two-finger trackpad swipe — same carousel, driven by horizontal wheel deltas.
    // A trackpad gesture has no explicit end, so it commits/cancels on a short idle.
    let wheelEndTimer = null
    const wheelFinish = () => {
      const s = dragRef.current
      if (!s || !s.wheel) return
      if (!s.engaged) { dragRef.current = null; return }
      if (s.edge) { finalize(false); return }
      const passedHalf = Math.abs(s.dx) > s.W * 0.2
      const flick = Math.abs(s.v) > 0.12 && Math.abs(s.dx) > 6 &&
        ((s.dir === 'next' && s.v < 0) || (s.dir === 'prev' && s.v > 0))
      finalize(passedHalf || flick)
    }
    const onWheel = (e) => {
      // Mobile-only gesture. Desktop has the sidebar for switching pages, and a
      // trackpad's horizontal deltas fire during ordinary scrolling. Checked per
      // event rather than at setup so a window resize takes effect immediately.
      if (window.matchMedia('(min-width: 1000px)').matches) return
      if (animating) return
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 0.8) return   // clearly vertical — leave it to scrolling
      if (dragRef.current && !dragRef.current.wheel) return   // a finger drag owns the gesture
      const t = e.target
      // The touch row-swipe owns horizontal drags over a card row
      if (t.closest('.swipe-row')) return
      if (t.closest('.note-detail-page')) return
      // A canvas card is being rearranged — it owns the gesture
      if (isCardDragging()) return
      if (!t.closest('.page') && !t.closest('.add-row')) return
      e.preventDefault()

      let s = dragRef.current
      if (!s) {
        s = { wheel: true, engaged: false, edge: false, dir: null, toTab: null, acc: 0, dx: 0, W: window.innerWidth, step: window.innerWidth + GUTTER, v: 0, lastT: performance.now() }
        dragRef.current = s
      }
      s.acc -= e.deltaX
      const now = performance.now()
      const dt = now - s.lastT
      if (dt > 0) s.v = (-e.deltaX) / dt
      s.lastT = now

      if (!s.engaged) {
        if (Math.abs(s.acc) < 8) { clearTimeout(wheelEndTimer); wheelEndTimer = setTimeout(wheelFinish, 140); return }
        engage(s.acc)
      }
      let cdx = s.dir === 'next' ? Math.max(-s.step, Math.min(0, s.acc)) : Math.min(s.step, Math.max(0, s.acc))
      if (s.edge) cdx = cdx / 3
      s.dx = cdx
      frame(s, cdx)
      clearTimeout(wheelEndTimer)
      wheelEndTimer = setTimeout(wheelFinish, 140)
    }

    app.addEventListener('pointerdown', onDown)
    app.addEventListener('pointermove', onMove)
    // Releases are heard on the window, before anything can stop them
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    app.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      dragFrameRef.current = null
      slideToTabRef.current = null
      clearTimeout(wheelEndTimer)
      app.removeEventListener('pointerdown', onDown)
      app.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      app.removeEventListener('wheel', onWheel)
    }
  }, []) // eslint-disable-line

  // The incoming page mounts a frame or two after the drag engages. Position it
  // (and re-assert the current frame) synchronously before paint, so it never
  // flashes at translateX(0) over the current page mid-drag.
  useLayoutEffect(() => {
    const s = dragRef.current
    if (dragIncoming && s && s.engaged && dragFrameRef.current) dragFrameRef.current(s.dx)
  }, [dragIncoming])

  // Row swipe gestures (pointer drag + trackpad two-finger) were removed in
  // favour of the long-press row action menu — see RowMenu.jsx.

  // Update tab indicator position (and again when the Easels are reordered)
  const easelOrderKey = categories.map(c => c.id).join(',')
  useEffect(() => {
    const updateIndicator = () => {
      const selected = document.querySelector('.text-tab.selected, .icon-tab.selected')
      const indicator = document.getElementById('tabIndicator')
      if (!selected || !indicator) return
      const bar = selected.closest('.tab-bar')
      if (!bar) return
      const bR = bar.getBoundingClientRect()
      const tR = selected.getBoundingClientRect()
      const vertical = !isPhoneLayout()
      const scroller = bar.querySelector('.tabs-scroll')
      // Settings sits outside the scroller and paints its own highlight; moving
      // the indicator down to it stretched the scroll area and jumped the list.
      if (vertical && scroller && !scroller.contains(selected)) return
      const place = () => {
        if (vertical && scroller) {
          // Desktop: vertical stack — the selector box slides top-to-bottom, full
          // width. Positioned within the scroll container so it tracks scrolling.
          const sR = scroller.getBoundingClientRect()
          indicator.style.top = (tR.top - sR.top + scroller.scrollTop) + 'px'
          indicator.style.height = selected.offsetHeight + 'px'
          indicator.style.left = '0px'
          indicator.style.width = '100%'
        } else {
          indicator.style.left = (tR.left - bR.left) + 'px'
          indicator.style.width = selected.offsetWidth + 'px'
          indicator.style.top = ''
          indicator.style.height = ''
        }
      }
      // Gallery and Settings live outside the scroller and paint their own boxes,
      // so the indicator has nothing to travel from/to across that boundary —
      // sliding there just looks like it flies in from nowhere. Snap instead;
      // project-to-project moves keep the slide.
      const cameFromOwnBox = prevIndicatorTab.current === 'star' || prevIndicatorTab.current === 'menu'
      if (!indicatorMounted.current || (vertical && cameFromOwnBox)) {
        indicator.style.transition = 'none'
        place()
        requestAnimationFrame(() => { indicator.style.transition = ''; indicatorMounted.current = true })
      } else {
        place()
      }
      // Desktop: toggle the edge fade when the list overflows, and scroll a
      // partially-hidden selected tab fully into view (clearing the 12px fade).
      // The indicator's top is content-relative, so it stays put after scrolling.
      if (vertical && scroller) {
        const pad = 12
        const sRect = scroller.getBoundingClientRect()
        const tRect = selected.getBoundingClientRect()
        let delta = 0
        if (tRect.top < sRect.top + pad) delta = tRect.top - (sRect.top + pad)
        else if (tRect.bottom > sRect.bottom - pad) delta = tRect.bottom - (sRect.bottom - pad)
        if (delta) scroller.scrollBy({ top: delta, behavior: 'smooth' })
      }
    }
    requestAnimationFrame(updateIndicator)
    prevIndicatorTab.current = activeTab

    // Re-snap on resize (crossing the desktop breakpoint flips the slide axis)
    const onResize = () => { indicatorMounted.current = false; requestAnimationFrame(updateIndicator) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [activeTab, easelOrderKey])

  // Desktop nav edges: fade an edge only when there's content beyond it
  useEffect(() => {
    // Desktop scroller is .tabs-scroll (Gallery sits pinned above it)
    const scroller = document.querySelector('.tabs-scroll') || document.querySelector('.tab-scroll')
    if (!scroller) return
    const update = () => {
      const overflow = scroller.scrollHeight - scroller.clientHeight > 1
      scroller.classList.toggle('fade-top', overflow && scroller.scrollTop > 1)
      scroller.classList.toggle('fade-bottom', overflow && scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight - 1)
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      scroller.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [activeTab, categories.length])

  // Update toolbar indicator
  useEffect(() => {
    const updateToolbarIndicator = () => {
      const initBtn = document.querySelector('.toolbar-icon-btn.selected')
      const ind = document.getElementById('toolbarIndicator')
      const right = document.querySelector('.toolbar-right')
      if (initBtn && ind && right) {
        const rightRect = right.getBoundingClientRect()
        const btnRect = initBtn.getBoundingClientRect()
        // Match the selected button's width (tabs can stretch to fill the row)
        ind.style.width = btnRect.width + 'px'
        if (!toolbarIndicatorMounted.current) {
          ind.style.transition = 'none'
          ind.style.left = (btnRect.left - rightRect.left) + 'px'
          requestAnimationFrame(() => { ind.style.transition = ''; toolbarIndicatorMounted.current = true })
        } else {
          ind.style.left = (btnRect.left - rightRect.left) + 'px'
        }
      }
    }
    requestAnimationFrame(updateToolbarIndicator)
  }, [toolbarType, inputFocused])

  // When switching to link mode while the footer is open, keep the caret in the
  // title field — the same way List and Note do it: only if focus has strayed,
  // and without scrolling (a bare focus() lets iOS scroll the box as the
  // keyboard comes up).
  useEffect(() => {
    if (!inputFocused || toolbarType !== 'link') return
    const raf = requestAnimationFrame(() => {
      const el = inputRef.current
      const ae = document.activeElement
      if (el && ae !== el && ae !== linkUrlRef.current) el.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [toolbarType, inputFocused])

  const handleScroll = useCallback((e) => {
    const scrollY = e.target.scrollTop
    const fadeRange = 48
    const opacity = Math.max(0, 1 - scrollY / fadeRange)
    const translate = (1 - opacity) * -16
    setHeaderOpacity(opacity)
    setHeaderTranslate(translate)
    // Content only fades out at the top once there's something above it
    e.target.classList.toggle('scrolled', scrollY > 1)
  }, [])

  // The header's fade can be left part-way (the date still faintly there
  // over cards scrolled well past it) when iOS's last scroll update of a
  // fling doesn't reach React. So once a scroll comes to rest — and after a
  // finger lifts — it's set again from where the page actually is.
  useEffect(() => {
    let raf = 0, timer = 0
    const sync = () => {
      const pg = document.querySelector('#app > .page.active:not(.page-exiting):not(.drag-incoming):not(.tab-drag-from)')
      if (!pg || document.querySelector('#app > .page.drag-incoming')) return
      handleScroll({ target: pg })
    }
    const soon = () => {
      cancelAnimationFrame(raf); clearTimeout(timer)
      raf = requestAnimationFrame(sync)
      timer = setTimeout(sync, 450)
    }
    const onScrollEnd = (e) => { if (e.target?.classList?.contains('page')) soon() }
    document.addEventListener('scrollend', onScrollEnd, true)
    document.addEventListener('touchend', soon, { passive: true })
    return () => {
      document.removeEventListener('scrollend', onScrollEnd, true)
      document.removeEventListener('touchend', soon)
      cancelAnimationFrame(raf); clearTimeout(timer)
    }
  }, [handleScroll])

  const handleTabsScroll = useCallback(() => {
    const selected = document.querySelector('.text-tab.selected, .icon-tab.selected')
    const indicator = document.getElementById('tabIndicator')
    if (!selected || !indicator) return
    requestAnimationFrame(() => {
      // Desktop: the indicator sits inside .tabs-scroll and scrolls with it
      // natively, so nothing to do here.
      if (!isPhoneLayout()) return
      const bar = document.querySelector('.tab-bar')
      if (!bar) return
      const bR = bar.getBoundingClientRect()
      const tR = selected.getBoundingClientRect()
      indicator.style.transition = 'none'
      indicator.style.left = (tR.left - bR.left) + 'px'
      indicator.style.width = tR.width + 'px'
      requestAnimationFrame(() => { indicator.style.transition = '' })
    })
  }, [])

  // The new row as it's actually on screen. The same item can also be rendered
  // in a page that isn't showing (or a card copy that's hidden), whose box is
  // all zeros — flying there sent the clone off to the top-left corner.
  const visibleRow = (selector) => {
    const all = [...document.querySelectorAll(selector)]
    const onPage = all.filter(el => el.closest('.page.active:not(.page-exiting)'))
    const shown = (list) => list.find(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    // Nothing on screen (it landed somewhere else — the toast covers that): no flight
    return shown(onPage) || shown(all) || null
  }

  // Fly a clone onto a row, re-reading where the row is on every frame — the
  // page can still be scrolling (or the card settling) while it travels, and a
  // destination read once at take-off left it landing short of the row.
  // Positions are measured against the portal the clone lives in.
  const flyCloneTo = (clone, getTarget, duration, onDone) => {
    const portal = clone.parentElement
    const from = clone.getBoundingClientRect()
    const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
    const t0 = performance.now()
    const step = (now) => {
      const t = Math.min(1, (now - t0) / duration)
      const k = ease(t)
      const target = getTarget()
      const to = target ? target.getBoundingClientRect() : from
      const pr = portal.getBoundingClientRect()
      clone.style.transition = 'none'
      clone.style.left = `${from.left + (to.left - from.left) * k - pr.left}px`
      clone.style.top = `${from.top + (to.top - from.top) * k - pr.top}px`
      clone.style.width = `${from.width + (to.width - from.width) * k}px`
      clone.style.height = `${from.height + (to.height - from.height) * k}px`
      if (t < 1) requestAnimationFrame(step)
      else onDone()
    }
    requestAnimationFrame(step)
  }

  // Touchdown: the row's contents appear under the clone, the row's highlight
  // flashes in, and the glass clone fades out as the highlight fades in (the
  // flash reaches full strength at 25% of its 1300ms, ~325ms) — then the
  // highlight fades away, leaving the row in place.
  const landClone = (clone, rowEl) => {
    // A 100ms beat on the spot before the flash begins
    setTimeout(() => {
      const sr = rowEl?.closest('.swipe-row')
      if (sr) {
        sr.classList.remove('search-flash')
        void sr.offsetWidth
        sr.classList.add('search-flash')
        setTimeout(() => sr.classList.remove('search-flash'), 1500)
      }
      clone.style.transition = 'opacity 325ms ease'
      clone.style.opacity = '0'
      setTimeout(() => clone.remove(), 345)
    }, 100)
  }

  // Clone animation: fly new item from input to card
  useEffect(() => {
    const anim = pendingAnimRef.current
    if (!anim) return
    pendingAnimRef.current = null

    const { id, type, text, inputRect, appRect } = anim
    const selector = type === 'list' ? `.todo-row[data-id="${id}"]` : `.note-row[data-note-id="${id}"]`

    requestAnimationFrame(() => {
      const targetEl = visibleRow(selector)
      if (!targetEl) return
      const portal = document.getElementById('animation-portal')
      if (!portal) return

      // The row keeps its space in the card from the start; only its contents
      // stay hidden until the clone lands on it
      const swipeRow = targetEl.closest('.swipe-row')
      const rowWrapper = swipeRow?.parentElement
      if (rowWrapper) rowWrapper.style.opacity = '0'

      const targetRect = targetEl.getBoundingClientRect()

      // Build floating clone
      const clone = document.createElement('div')
      clone.style.cssText = [
        'position:absolute',
        `left:${inputRect.left - appRect.left}px`,
        `top:${inputRect.top - appRect.top}px`,
        `width:${inputRect.width}px`,
        `height:${inputRect.height}px`,
        'background:#FAF9F7',
        'border-radius:4px',
        'box-shadow:0 2px 12px rgba(0,0,0,0.10)',
        'display:flex',
        'align-items:center',
        'padding:0 16px',
        "font-family:'Open Sans',system-ui,sans-serif",
        'font-weight:600',
        'font-size:16px',
        'color:#242424',
        'pointer-events:none',
        'overflow:hidden',
        'white-space:nowrap',
        'text-overflow:ellipsis',
        'box-sizing:border-box',
      ].join(';')
      clone.className = 'add-fly-clone'
      clone.textContent = text
      portal.appendChild(clone)

      // Step 1: scroll to show target (250ms)
      const pageEl = document.getElementById('page-star')
      if (pageEl) {
        const pageRect = pageEl.getBoundingClientRect()
        if (targetRect.bottom > pageRect.bottom - 8) {
          pageEl.scrollTo({ top: pageEl.scrollTop + (targetRect.bottom - pageRect.bottom) + 16, behavior: 'smooth' })
        }
      }

      // Step 2: pause 100ms, animate clone to target
      setTimeout(() => {
        setTimeout(() => {
          flyCloneTo(clone, () => (targetEl.isConnected ? targetEl : visibleRow(selector)), 280, () => {
            if (rowWrapper) rowWrapper.style.opacity = ''
            landClone(clone, targetEl.isConnected ? targetEl : visibleRow(selector))
          })
        }, 100)
      }, 250)
    })
  }, [activeTodos, activeNotes])

  // Fly animation for active project items — fires when footer closes after send
  useEffect(() => {
    if (inputFocused) return
    const anim = pendingProjectAnimRef.current
    if (!anim) return

    const { id, type, text, inputRect, appRect } = anim
    // Follow the item if it trades its temporary id for its real one mid-flight
    const rowSel = () => {
      const cur = anim.holder?.id ?? id
      return type === 'list' ? `.todo-row[data-id="${cur}"]` : `.note-row[data-note-id="${cur}"]`
    }
    const selector = rowSel()

    // The row takes its space in the card straight away, but its contents stay
    // hidden until the clone lands. The row can be re-rendered under a new id
    // partway through, so every frame re-hides whatever element is the row now.
    if (!document.querySelector(selector)) { pendingProjectAnimRef.current = null; if (anim.holder) anim.holder.flying = false; return }
    pendingProjectAnimRef.current = null
    const hidden = new Set()
    let holdRaf = 0
    const holdHidden = () => {
      document.querySelectorAll(rowSel()).forEach(el => {
        const w = el.closest('.swipe-row')?.parentElement
        if (w && !hidden.has(w)) { w.style.opacity = '0'; hidden.add(w) }
      })
      holdRaf = requestAnimationFrame(holdHidden)
    }
    holdHidden()
    const reveal = (fade) => {
      cancelAnimationFrame(holdRaf)
      hidden.forEach(w => {
        if (!fade) { w.style.opacity = ''; return }
        w.style.transition = 'opacity 150ms ease'
        w.style.opacity = '1'
        setTimeout(() => { w.style.transition = ''; w.style.opacity = '' }, 150)
      })
    }

    const portal = document.getElementById('animation-portal')
    const appEl = document.getElementById('app')

    // Wait for footer/panel close transitions (~200ms), then fly
    setTimeout(() => {
      const finalTarget = visibleRow(rowSel())
      if (!finalTarget || !portal || !appEl) { reveal(false); if (anim.holder) anim.holder.flying = false; return }

      const fa = appEl.getBoundingClientRect()

      // Scroll to show target if needed
      const pageEl = document.getElementById('page-star')
      if (pageEl) {
        const targetRect = finalTarget.getBoundingClientRect()
        const pageRect = pageEl.getBoundingClientRect()
        if (targetRect.bottom > pageRect.bottom - 8) {
          pageEl.scrollTo({ top: pageEl.scrollTop + (targetRect.bottom - pageRect.bottom) + 16, behavior: 'smooth' })
        }
      }

      // Create clone at the saved input position
      const clone = document.createElement('div')
      clone.style.cssText = [
        'position:absolute',
        `left:${inputRect.left - appRect.left}px`,
        `top:${inputRect.top - appRect.top}px`,
        `width:${inputRect.width}px`,
        `height:${inputRect.height}px`,
        'background:#FAF9F7',
        'border-radius:4px',
        'box-shadow:0 2px 12px rgba(0,0,0,0.10)',
        'display:flex',
        'align-items:center',
        'padding:0 16px',
        "font-family:'Open Sans',system-ui,sans-serif",
        'font-weight:600',
        'font-size:16px',
        'color:#242424',
        'pointer-events:none',
        'overflow:hidden',
        'white-space:nowrap',
        'text-overflow:ellipsis',
        'box-sizing:border-box',
      ].join(';')
      clone.className = 'add-fly-clone'
      clone.textContent = text
      portal.appendChild(clone)

      // Pause, then fly onto the row, following it if it's still moving
      setTimeout(() => {
        flyCloneTo(clone, () => visibleRow(rowSel()) || (finalTarget.isConnected ? finalTarget : null), 280, () => {
          reveal(false)
          landClone(clone, visibleRow(rowSel()) || finalTarget)
        })
      }, 100)
    }, 260)
  }, [inputFocused]) // eslint-disable-line react-hooks/exhaustive-deps

  // Added somewhere you can't see: a toast above the footer that jumps to it.
  const [addToast, setAddToast] = useState(null)
  const addToastTimer = useRef(null)
  const addToastDelay = useRef(null)
  const addToastHover = useRef(false)
  const addToastPending = useRef(false)   // the 4s is up but the cursor is on it
  const [addToastLeaving, setAddToastLeaving] = useState(false)

  // The exit animation runs to completion once started — hovering can only hold
  // the toast in its resting state, never interrupt either animation.
  const beginToastExit = useCallback(() => {
    addToastPending.current = false
    setAddToastLeaving(true)
    addToastTimer.current = setTimeout(() => { setAddToastLeaving(false); setAddToast(null) }, 200)
  }, [])
  useEffect(() => () => { clearTimeout(addToastTimer.current); clearTimeout(addToastDelay.current) }, [])

  // Drag the toast down to send it away early. Tracked here rather than through
  // the swipe-row helper: this is one element, and a downward drag has to be
  // told apart from the tap that opens the item.
  const toastDragRef = useRef(null)
  const TOAST_DISMISS_PX = 48
  const onToastPointerDown = useCallback((e) => {
    if (addToastLeaving) return
    const el = e.currentTarget
    toastDragRef.current = { id: e.pointerId, y0: e.clientY, x0: e.clientX, dy: 0, dragging: false, el }
  }, [addToastLeaving])

  const onToastPointerMove = useCallback((e) => {
    const d = toastDragRef.current
    if (!d || d.id !== e.pointerId) return
    const dy = e.clientY - d.y0
    const dx = e.clientX - d.x0
    // Only a downward drag counts; a sideways one is left alone.
    if (!d.dragging) {
      if (dy > 6 && dy > Math.abs(dx)) {
        d.dragging = true
        d.el.style.animation = 'none'   // the entry animation would fight the drag
        d.el.style.transition = 'none'
      } else return
    }
    d.dy = Math.max(0, dy)
    // Resist a little past the dismiss point so the throw still feels physical.
    const shown = d.dy > TOAST_DISMISS_PX ? TOAST_DISMISS_PX + (d.dy - TOAST_DISMISS_PX) * 0.4 : d.dy
    d.el.style.transform = `translateY(${shown}px)`
    d.el.style.opacity = String(Math.max(0.25, 1 - d.dy / 220))
  }, [])

  const endToastDrag = useCallback((e) => {
    const d = toastDragRef.current
    if (!d || d.id !== e.pointerId) return null
    toastDragRef.current = null
    if (!d.dragging) return d          // a tap — the caller opens the item
    const el = d.el
    if (d.dy >= TOAST_DISMISS_PX) {
      clearTimeout(addToastTimer.current)
      el.style.transition = 'transform 180ms ease, opacity 180ms ease'
      el.style.transform = 'translateY(140px)'
      el.style.opacity = '0'
      addToastPending.current = false
      addToastTimer.current = setTimeout(() => { setAddToastLeaving(false); setAddToast(null) }, 180)
    } else {
      // Not far enough — spring back and carry on with the normal timeout.
      el.style.transition = 'transform 180ms cubic-bezier(0.2,0.8,0.2,1), opacity 180ms ease'
      el.style.transform = ''
      el.style.opacity = ''
      setTimeout(() => { el.style.transition = '' }, 200)
    }
    return null
  }, [])

  const showAddToast = useCallback((holder, { categoryId, projectId, type, title, verb = 'Added to' }) => {
    const inInbox = isInboxId(categoryId)
    const catIdx = categories.findIndex(c => c.id === categoryId)
    const accent = inInbox ? getInboxAccent() : catIdx >= 0 ? getCategoryAccent(catIdx) : getHomeAccent()
    const canvasName = inInbox ? 'Inbox' : (categories.find(c => c.id === categoryId)
      ?.projects.find(p => p.id === projectId)?.name || '')
    clearTimeout(addToastTimer.current)
    clearTimeout(addToastDelay.current)
    // Half a second after the add view has closed and the page is back
    setAddToastLeaving(false)
    addToastHover.current = false
    addToastPending.current = false
    // Sent from Add item: the box pours straight into the toast, so it comes
    // at once rather than after the add view has closed
    const sendingBox = document.querySelector('.footer.add-open')
    const fx = sendingBox ? startSendToToast(sendingBox) : null
    addToastDelay.current = setTimeout(() => {
      setAddToast({ key: Date.now(), holder, categoryId, projectId, type, title, canvasName, accent, verb })
      addToastTimer.current = setTimeout(() => {
        // Cursor on it when the time is up: hold until it moves away
        if (addToastHover.current) { addToastPending.current = true; return }
        beginToastExit()
      }, 5000)
    }, fx ? 0 : 500)
  }, [categories, beginToastExit, isInboxId])

  // A row you just added gets the same treatment as a search result: scrolled
  // into view and flashed. Only when it lands on the page you're looking at —
  // the canvas you're on, or the gallery for something added as Displayed.
  const flashNewRow = useCallback((holder, { categoryId, projectId, type }) => {
    const onHome = activeTab === 'star'
    const focusReq = onHome ? null : { projectId, categoryId, type, expand: true }
    const findRow = () => (holder.id == null
      ? null
      : document.querySelector(`.page:not(.page-exiting) [data-swipe-id="${holder.id}"]`))
    // Sent from Add item: the box pours into the row itself (the page scrolled
    // to it first) — no flash needed
    const sendingBox = document.querySelector('.footer.add-open')
    if (sendingBox && startSendToRow(sendingBox, findRow, focusReq ? () => requestProjectFocus(focusReq) : null)) {
      // (and not the older flight from the field to the card)
      if (pendingProjectAnimRef.current?.holder === holder) pendingProjectAnimRef.current = null
      holder.flying = false
      return
    }
    const flash = (row) => {
      row.classList.remove('search-flash')
      void row.offsetWidth
      row.classList.add('search-flash')
      setTimeout(() => row.classList.remove('search-flash'), 1500)
    }
    let tries = 0
    const hunt = setInterval(() => {
      if (focusReq) requestProjectFocus(focusReq)
      if (!findRow()) { if (++tries > 40) clearInterval(hunt); return }
      clearInterval(hunt)
      // Let the add animation and any tab switch settle, scroll, then flash —
      // re-finding the row each time, since its temp id is swapped for the real
      // one as soon as the insert comes back.
      setTimeout(() => {
        scrollRowIntoView(findRow())
        setTimeout(() => { const row = findRow(); if (row && !holder.flying) flash(row) }, 500)
      }, 400)
    }, 60)
  }, [activeTab])

  // ---- Moving an item to another canvas (see moveFx.js) ----
  // On an easel page: the row fades out, then its space closes up (the card
  // shrinking with it). Moved within this easel, the page then scrolls to the
  // destination canvas, whose card opens up a space for it, and the item fades
  // in there with an easel-colour flash — about 2s in all. Moved to another
  // easel (or from the Gallery), a "Moved to [canvas]" toast offers the way there.
  useEffect(() => {
    setMoveHandler((req) => {
      const kind = req.type === 'todo' ? 'list' : req.type
      const here = activeTabRef.current
      const sameEasel = here !== 'star' && here === req.toCategoryId
      const toast = () => showAddToast({ id: req.id }, {
        categoryId: req.toCategoryId, projectId: req.toProjectId, type: kind,
        title: req.title || '', verb: 'Moved to',
      })
      const page = document.querySelector('.page.active:not(.page-exiting)')
      const wrapperOf = (el) => el.classList.contains('link-grid-cell') ? el : el.closest('.swipe-row')?.parentElement
      const sources = page
        ? [...page.querySelectorAll(`[data-project-id] .swipe-row[data-swipe-id="${req.id}"], [data-project-id] .link-grid-cell[data-swipe-id="${req.id}"]`)]
            .map(wrapperOf).filter(Boolean)
        : []

      // Hold the item hidden (and with no height) in its new canvas from the
      // moment it lands there, so it never flashes up before its entrance
      let hold = null
      if (sameEasel) {
        hold = document.createElement('style')
        hold.textContent =
          `[data-project-id="${req.toProjectId}"] div:has(> .swipe-row[data-swipe-id="${req.id}"]) { height: 0 !important; overflow: hidden !important; opacity: 0 !important; }` +
          `[data-project-id="${req.toProjectId}"] .link-grid-cell[data-swipe-id="${req.id}"] { opacity: 0 !important; }`
        document.head.appendChild(hold)
      }

      const arrive = () => {
        requestProjectFocus({ projectId: req.toProjectId, categoryId: req.toCategoryId, type: kind, expand: true })
        let tries = 0
        const hunt = setInterval(() => {
          requestProjectFocus({ projectId: req.toProjectId, categoryId: req.toCategoryId, type: kind, expand: true })
          const scope = document.querySelector(`[data-project-id="${req.toProjectId}"]`)
          const row = scope?.querySelector(`.swipe-row[data-swipe-id="${req.id}"], .link-grid-cell[data-swipe-id="${req.id}"]`)
          if (!row) {
            if (++tries > 40) { clearInterval(hunt); hold?.remove() }
            return
          }
          clearInterval(hunt)
          const wrap = wrapperOf(row)
          const isCell = wrap === row
          // Take over from the stylesheet hold with the same values inline
          if (!isCell) { wrap.style.height = '0px'; wrap.style.overflow = 'hidden' }
          wrap.style.opacity = '0'
          hold?.remove()
          // Scroll to the destination canvas…
          scrollRowIntoView(row)
          setTimeout(() => {
            // …its card opens up the space…
            const grow = () => {
              wrap.style.transition = 'opacity 300ms ease'
              wrap.style.opacity = '1'
              // …and the item fades in with the easel-colour flash
              row.classList.remove('search-flash')
              void row.offsetWidth
              row.classList.add('search-flash')
              setTimeout(() => row.classList.remove('search-flash'), 1500)
              setTimeout(() => { ['opacity', 'transition'].forEach(p => wrap.style.removeProperty(p)) }, 320)
            }
            if (isCell) { grow(); return }
            wrap.style.height = 'auto'
            const full = wrap.getBoundingClientRect().height
            wrap.style.height = '0px'
            void wrap.offsetHeight
            wrap.style.transition = 'height 280ms ease'
            wrap.style.height = full + 'px'
            setTimeout(() => {
              ;['height', 'overflow', 'transition'].forEach(p => wrap.style.removeProperty(p))
              grow()
            }, 290)
          }, 480)
        }, 30)
      }

      const finish = () => {
        req.commit()
        if (sameEasel) arrive()
        else toast()
      }

      // Nothing to animate here (the Gallery, or a collapsed easel's content
      // type cards, where the row just changes canvas label): move straight away
      if (!sources.length || here === 'star') { hold?.remove(); req.commit(); if (!sameEasel) toast(); return }

      // Fade out…
      sources.forEach(w => { w.style.transition = 'opacity 200ms ease'; w.style.opacity = '0' })
      setTimeout(() => {
        // …then the space closes up and the card shrinks with it
        sources.forEach(w => {
          if (w.classList.contains('link-grid-cell')) return
          w.style.height = w.getBoundingClientRect().height + 'px'
          w.style.overflow = 'hidden'
        })
        requestAnimationFrame(() => requestAnimationFrame(() => {
          sources.forEach(w => {
            if (w.classList.contains('link-grid-cell')) return
            w.style.transition = 'height 260ms ease'
            w.style.height = '0px'
          })
        }))
        setTimeout(finish, 300)
      }, 200)
    })
    return () => setMoveHandler(null)
  }, [showAddToast])

  // Will the new row actually be on screen where you are? On a project page,
  // only if it lands on that page's easel. On the Gallery, only if it's
  // Displayed AND its easel is set to show there.
  const landsOnThisScreen = (categoryId) => {
    if (activeTab === 'star') {
      if (!addAsActiveFlag) return false
      return categories.find(c => c.id === categoryId)?.sendToHomescreen !== false
    }
    return activeTab === categoryId
  }

  // A new note from Add item opens straight away — body active, keyboard up (held
  // by keepKeyboardAlive) — wherever you are. When you then close it, you land on
  // its easel, scrolled to its canvas on the Notes tab, and its row flashes.
  const newNoteNavRef = useRef(null)   // { holder, categoryId, projectId }
  const goToNewNote = (holder, categoryId, projectId) => {
    const nav = { holder, categoryId, projectId, flash: null, closed: false }
    newNoteNavRef.current = nav
    // Go to the note's easel / canvas / Notes tab now, so it's already there
    // behind the note; its row flash waits until the note closes.
    openSearchResultRef.current?.(
      { type: 'note', categoryId, projectId, itemId: () => holder.id },
      { deferFlash: (fn) => { if (nav.closed) setTimeout(fn, 150); else nav.flash = fn } },
    )
    setTimeout(() => {
      if (holder.id == null) return
      setAutoEditNoteId(holder.id)
      setOpenDetail({ type: 'note', id: holder.id })
    }, 350)
  }

  const addItem = useCallback(() => {
    pressInsideAddRef.current = 0   // sending closes Add item on purpose

    // Opened from a list item page's Notes / Links plus: a note or link still
    // headed for that item's canvas is added through the page (attached to the
    // item). Anything else — a list item, or another canvas — goes in as usual.
    const attach = composeAttachRef.current
    if (attach && footerInputMode && (toolbarType === 'note' || toolbarType === 'link') &&
        saveToProject?.categoryId === attach.categoryId && saveToProject?.projectId === attach.projectId) {
      const isLink = toolbarType === 'link'
      const url = linkUrlValue.trim()
      const text = isLink ? inputValue.trim() : (inputValue.trim() || 'Untitled note')
      if (isLink && !url) return
      attach.onAdd({ type: toolbarType, text, url, active: addAsActiveFlag, schedule: addScheduleDate })
      composeAttachRef.current = null
      if (toolbarType === 'note') keepKeyboardAlive()
      setInputValue('')
      setLinkUrlValue('')
      setToolbarType('list')
      linkUrlRef.current?.blur()
      inputRef.current?.blur()
      setInputFocused(false)
      return
    }

    // The Inbox: the item goes in at the top of the Inbox card on the Gallery
    // (Display / a date are kept, and take effect once it's filed). On the Gallery its row flashes as it lands; anywhere
    // else the toast points to it. A new note opens straight away, from there.
    if (footerInputMode && isInboxTarget(saveToProject)) {
      const { categoryId, projectId } = saveToProject
      const isLink = toolbarType === 'link'
      const url = linkUrlValue.trim()
      const text = isLink ? inputValue.trim() : (inputValue.trim() || (toolbarType === 'note' ? 'Untitled note' : ''))
      if (isLink ? !url : !text) return
      const holder = { id: null }
      holder.id = addInboxItem(toolbarType, text, url, { activated: addAsActiveFlag, scheduledDate: addScheduleDate }, (rid) => { holder.id = rid })
      lastAddedRef.current = { categoryId, projectId }
      pageAddedRef.current = { tab: activeTab, categoryId, projectId }
      if (toolbarType === 'note') {
        const away = activeTab !== 'star'
        if (away) handleTabChange('star')
        keepKeyboardAlive()
        setTimeout(() => {
          if (holder.id == null) return
          setAutoEditNoteId(holder.id)
          setOpenDetail({ type: 'note', id: holder.id })
        }, away ? 450 : 350)
      } else if (activeTab === 'star') {
        flashNewRow(holder, { categoryId, projectId, type: toolbarType })
      } else {
        showAddToast(holder, { categoryId, projectId, type: toolbarType, title: isLink ? (text || url) : text })
      }
      setInputValue('')
      setLinkUrlValue('')
      if (isLink) setToolbarType('list')
      linkUrlRef.current?.blur()
      inputRef.current?.blur()
      setInputFocused(false)
      return
    }
    // Link mode: requires a URL and a destination project
    if (toolbarType === 'link') {
      const url = linkUrlValue.trim()
      if (!url) return
      if (footerInputMode && saveToProject) {
        const { categoryId, projectId } = saveToProject
        const holder = { id: null }
        holder.id = addProjectLink(categoryId, projectId, inputValue.trim(), url, addAsActiveFlag, addScheduleDate, (rid) => { holder.id = rid })
        lastAddedRef.current = { categoryId, projectId }
        pageAddedRef.current = { tab: activeTab, categoryId, projectId }
        const title = inputValue.trim() || url
        if (landsOnThisScreen(categoryId)) {
          flashNewRow(holder, { categoryId, projectId, type: 'link' })
        } else {
          showAddToast(holder, { categoryId, projectId, type: 'link', title })
        }
      }
      setInputValue('')
      setLinkUrlValue('')
      setToolbarType('list')
      linkUrlRef.current?.blur()
      inputRef.current?.blur()
      // Sending ends the compose session — close Save to and the add item
      // active state even if blur alone doesn't dismiss them
      setInputFocused(false)
      return
    }

    // A note can be sent empty: it's created as "Untitled note" and opens to be
    // written. A list item still needs text (and a link its URL, above).
    const text = inputValue.trim() || (toolbarType === 'note' ? 'Untitled note' : '')
    if (!text) return

    // After a new note flies into place, auto-open its editor. The holder tracks
    // the note's id (temp → real) so we open whichever is current.
    const openNoteSoon = (type, holder) => setTimeout(() => { if (holder.id != null) { setAutoEditNoteId(holder.id); setOpenDetail({ type, id: holder.id }) } }, 750)

    // Homescreen or collapsed category: route into the selected project
    if (footerInputMode && saveToProject) {
      const { categoryId, projectId } = saveToProject
      lastAddedRef.current = { categoryId, projectId }
      pageAddedRef.current = { tab: activeTab, categoryId, projectId }

      if (addAsActiveFlag && (toolbarType === 'list' || toolbarType === 'note')) {
        // Capture input position BEFORE blur for the fly animation
        const inputEl = inputRef.current
        const addRowEl = addRowRef.current
        const appEl = document.getElementById('app')
        const inputRect = inputEl?.getBoundingClientRect()
        const addRowRect = addRowEl?.getBoundingClientRect()
        const appRect = appEl?.getBoundingClientRect()
        const animRect = inputRect && addRowRect
          ? { left: addRowRect.left, top: inputRect.top, width: addRowRect.width, height: inputRect.height }
          : inputRect

        let newId
        const holder = { id: null }
        if (toolbarType === 'list') {
          newId = addProjectTodo(categoryId, projectId, text, true, addScheduleDate, (rid) => { holder.id = rid })
        } else {
          newId = addProjectNote(categoryId, projectId, text, true, addScheduleDate, (rid) => { holder.id = rid })
        }
        holder.id = newId

        if (toolbarType === 'note') {
          goToNewNote(holder, categoryId, projectId)   // navigates, highlights, opens
        } else {
          if (animRect && appRect && newId != null) {
            holder.flying = true   // the flight flashes the row as it lands
            pendingProjectAnimRef.current = { id: newId, holder, type: toolbarType, text, inputRect: animRect, appRect }
          }
          if (landsOnThisScreen(categoryId)) {
            flashNewRow(holder, { categoryId, projectId, type: toolbarType })
          } else {
            showAddToast(holder, { categoryId, projectId, type: toolbarType, title: text })
          }
        }
      } else {
        // Inactive: add without animation
        const holder = { id: null }
        if (toolbarType === 'list') {
          holder.id = addProjectTodo(categoryId, projectId, text, addAsActiveFlag, addScheduleDate, (rid) => { holder.id = rid })
        } else if (toolbarType === 'note') {
          holder.id = addProjectNote(categoryId, projectId, text, addAsActiveFlag, addScheduleDate, (rid) => { holder.id = rid })
          goToNewNote(holder, categoryId, projectId)   // navigates, highlights, opens
        }
        // An inactive item never shows on the gallery, so only flash it when
        // you're on its own canvas's page — otherwise the toast points at it.
        if (toolbarType === 'note') {
          // handled by goToNewNote
        } else if (landsOnThisScreen(categoryId)) {
          flashNewRow(holder, { categoryId, projectId, type: toolbarType })
        } else {
          showAddToast(holder, { categoryId, projectId, type: toolbarType, title: text })
        }
      }

      setInputValue('')
      // A note opens into edit mode later, on a timer — keep the keyboard up so
      // focus can transfer to the editor when it does.
      if (toolbarType === 'note') keepKeyboardAlive()
      inputRef.current?.blur()
      setInputFocused(false)
      return
    }

    // Fallback applies only on the homescreen (collapsed category with no
    // projects has nowhere to save, so do nothing there)
    if (activeTab !== 'star') { setInputValue(''); inputRef.current?.blur(); setInputFocused(false); return }

    // Fallback: add to local Active-page lists (no project selected)
    const inputEl = inputRef.current
    const addRowEl = inputEl?.parentElement
    const appEl = document.getElementById('app')
    const inputRect = inputEl?.getBoundingClientRect()
    const addRowRect = addRowEl?.getBoundingClientRect()
    const appRect = appEl?.getBoundingClientRect()
    const animRect = inputRect && addRowRect
      ? { left: addRowRect.left, top: inputRect.top, width: addRowRect.width, height: inputRect.height }
      : inputRect

    // The box pours into the new row (see addMorph.js); the flight from the
    // field is the fallback
    const sendingBox = document.querySelector('.footer.add-open')
    if (toolbarType === 'list') {
      const newId = addActiveTodo(text)
      const fx = sendingBox && startSendToRow(sendingBox, () => document.querySelector(`.page:not(.page-exiting) .todo-row[data-id="${newId}"]`))
      if (!fx && animRect && appRect) pendingAnimRef.current = { id: newId, type: 'list', text, inputRect: animRect, appRect }
    } else if (toolbarType === 'note') {
      const holder = { id: null }
      const newId = addActiveNote(text, (rid) => { holder.id = rid })
      holder.id = newId
      if (animRect && appRect) pendingAnimRef.current = { id: newId, type: 'note', text, inputRect: animRect, appRect }
      openNoteSoon('local-note', holder)
    }
    if (toolbarType === 'note') keepKeyboardAlive()
    setInputValue('')
    setToolbarType('list')
    inputRef.current?.blur()
    setInputFocused(false)
  }, [inputValue, linkUrlValue, activeTab, footerInputMode, toolbarType, saveToProject, addAsActiveFlag, addScheduleDate, categories, flashNewRow, showAddToast, addProjectTodo, addProjectNote, addProjectLink, addActiveTodo, addActiveNote, setOpenDetail, setAutoEditNoteId, openSearchResult, addInboxItem, handleTabChange, isInboxId])

  // A click or tap anywhere inside Add item or its Save to menu never closes
  // them: a press on their own surface (not a text field) keeps the field
  // focused, and a blur that follows a press in there puts focus straight back.
  const pressInsideAddRef = useRef(0)
  useEffect(() => {
    if (!inputFocused) return
    const SEL = '.footer.add-open, .footer .add-row, .input-toolbar, .save-to-panel:not(.search-panel)'
    const onDown = (e) => {
      const t = e.target instanceof Element ? e.target : null
      if (!t || !t.closest(SEL)) return
      pressInsideAddRef.current = Date.now()
      if (e.type === 'mousedown' && !t.closest('input, textarea, [contenteditable="true"]')) e.preventDefault()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('mousedown', onDown, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('mousedown', onDown, true)
    }
  }, [inputFocused])

  // Keep the footer "focused" while focus moves between the title and URL fields
  const handleAddInputBlur = useCallback(() => {
    requestAnimationFrame(() => {
      if (inputFocusedRef.current && Date.now() - pressInsideAddRef.current < 800) {
        const ae0 = document.activeElement
        if (!ae0 || ae0 === document.body) inputRef.current?.focus({ preventScroll: true })
        return
      }
      const ae = document.activeElement
      if (ae && addRowRef.current && addRowRef.current.contains(ae)) return
      // Naming a new canvas moves focus into the Save-to panel — that's still
      // the same compose session, so don't dismiss it.
      if (ae && ae.closest && ae.closest('.save-to-panel')) return
      // Scheduling from a long-press on Display — still the same compose session
      if (document.querySelector('.cal-overlay')) return
      // The whole window lost focus (another app, another tab): leave the
      // draft as it is for when you come back
      if (!document.hasFocus()) return
      // Clicked or tapped away: Add item closes and forgets what was typed,
      // rather than closing with the text still sitting in it
      setInputFocused(false)
      setInputValue('')
      setLinkUrlValue('')
      setToolbarType('list')
      setCcActive(false)
      setCcPick(null)
    })
  }, [])

  const handleKeyDown = useCallback((e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    // In the canvas picker, Return picks the highlighted canvas rather than
    // adding an item.
    if (ccActive) { ccCommit(ccSelectedRef.current); return }
    addItem()
  }, [addItem, ccActive, ccCommit])

  // Change the new item's content type (the type button's menu)
  const chooseType = useCallback((type) => {
    setTypeMenuOpen(false)
    if (type === 'link' && toolbarType !== 'link') {
      // Whatever was typed as a list item / note becomes the URL, and the
      // title field above it is left empty and focused
      const carried = inputValue.trim()
      if (carried) { setLinkUrlValue(carried); setInputValue('') }
      setCcActive(false)
      setCcPick(null)
    }
    setToolbarType(type)
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }, [toolbarType, inputValue])

  // Slide the type tabs' selector box to the chosen type
  const addTabBarRef = useRef(null)
  const addTabIndRef = useRef(null)
  const addTabPlacedRef = useRef(false)
  useLayoutEffect(() => {
    const bar = addTabBarRef.current
    const ind = addTabIndRef.current
    if (!bar || !ind) { addTabPlacedRef.current = false; return }
    const sel = bar.querySelector('.project-tab-btn.selected')
    if (!sel) return
    const place = () => { ind.style.opacity = '1'; ind.style.left = sel.offsetLeft + 'px'; ind.style.width = sel.offsetWidth + 'px' }
    if (!addTabPlacedRef.current) {
      ind.style.transition = 'none'
      place()
      ind.offsetWidth   // eslint-disable-line no-unused-expressions
      ind.style.transition = ''
      addTabPlacedRef.current = true
    } else place()
    const ro = new ResizeObserver(() => {
      const t = ind.style.transition
      ind.style.transition = 'none'
      const s2 = bar.querySelector('.project-tab-btn.selected')
      if (s2) { ind.style.left = s2.offsetLeft + 'px'; ind.style.width = s2.offsetWidth + 'px' }
      ind.offsetWidth   // eslint-disable-line no-unused-expressions
      ind.style.transition = t
    })
    ro.observe(bar)
    return () => ro.disconnect()
  }, [toolbarType, inputFocused, footerInputMode])

  // Folder button: open (or close) the Save to menu over Add item
  const toggleSaveTo = useCallback(() => {
    setTypeMenuOpen(false)
    if (saveToOpen) { setSaveToOpen(false); inputRef.current?.focus({ preventScroll: true }); return }
    // Opens on the list of Easels (an Easel's canvases follow the chosen canvas's)
    if (saveToProject && !isInboxId(saveToProject.categoryId)) setSaveToTab(saveToProject.categoryId)
    // Its search field takes the caret straight away, inside the tap, so a
    // phone keeps its keyboard up for it
    flushSync(() => setSaveToOpen(true))
    saveToSearchRef.current?.focus({ preventScroll: true })
  }, [saveToOpen, saveToProject, isInboxId])
  // Out of an Easel card's plus: the Save to card morphs out of the Easel card
  useLayoutEffect(() => {
    if (!(saveToOpen && pickCanvasMode && inputFocused)) return
    const card = composeCardRef.current
    const menu = document.querySelector('.save-to-panel.as-overlay .save-to-card')
    if (card && card.isConnected && menu) morphPanelIn(menu, { el: card }, { squeeze: 0.1 })
  }, [saveToOpen, pickCanvasMode, inputFocused])
  // Opened asking for a canvas: once the menu is up, its search field takes
  // the caret (the keyboard's already up for Add item's title)
  useEffect(() => {
    if (!(saveToOpen && pickCanvasMode && inputFocused)) return
    const t = setTimeout(() => saveToSearchRef.current?.focus({ preventScroll: true }), 30)
    return () => clearTimeout(t)
  }, [saveToOpen, pickCanvasMode, inputFocused])
  // Once the Save to menu has closed, rebuild the control bar's glass
  const saveToWasOpenRef = useRef(false)
  useEffect(() => {
    const shown = saveToOpen && inputFocused
    if (saveToWasOpenRef.current && !shown) kickBackdrops()
    saveToWasOpenRef.current = shown
  }, [saveToOpen, inputFocused])
  // Closing the Save to menu hands the caret back to Add item's title
  const closeSaveTo = useCallback(() => {
    // Opened from an Easel card (and Add item not reached yet): Cancel closes
    // everything, the menu folding back into the card
    const card = composeCardRef.current
    if (card) {
      composeCardRef.current = null
      const menu = document.querySelector('.save-to-panel.as-overlay .save-to-card')
      if (card.isConnected && menu) morphPanelOut(menu, { el: card }, { squeeze: 0.1, host: document.getElementById('app') })
      setPickCanvasMode(false)
      setSaveToOpen(false)
      setInputFocused(false)
      setInputValue('')
      setLinkUrlValue('')
      setToolbarType('list')
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur()
      return
    }
    setPickCanvasMode(false)
    setSaveToOpen(false)
    inputRef.current?.focus({ preventScroll: true })
  }, [])
  // The Save to search field losing focus: a press inside Add item or the menu
  // keeps Add item open (the menu just takes the caret out of the field);
  // anywhere else closes Add item, as the title field's blur does
  const handleSaveToSearchBlur = useCallback(() => {
    requestAnimationFrame(() => {
      if (!inputFocusedRef.current) return
      if (Date.now() - pressInsideAddRef.current < 800) return
      const ae = document.activeElement
      if (ae && ae !== document.body && ae.closest && ae.closest('.footer .add-row, .input-toolbar, .save-to-panel')) return
      if (document.querySelector('.cal-overlay')) return
      if (!document.hasFocus()) return
      setSaveToOpen(false)
      setInputFocused(false)
      setInputValue('')
      setLinkUrlValue('')
      setToolbarType('list')
      setCcActive(false)
      setCcPick(null)
    })
  }, [])
  // Picking a destination (a canvas, or the Inbox) takes effect at once
  const pickSaveTo = useCallback((dest) => {
    if (!dest) return
    setSaveToProject(dest)
    if (!isInboxId(dest.categoryId)) setSaveToTab(dest.categoryId)
    // On an Easel page, a canvas of that Easel is remembered for the visit
    if (dest.categoryId === activeTab && categoryIds.includes(activeTab)) {
      easelPickRef.current = { tab: activeTab, categoryId: dest.categoryId, projectId: dest.projectId }
    }
    setPickCanvasMode(false)
    composeCardRef.current = null   // (Add item's been reached: Cancel's ordinary again)
    setSaveToOpen(false)
    inputRef.current?.focus({ preventScroll: true })
  }, [isInboxId, activeTab, categoryIds])

  // The Save to menu sits exactly over the Add item box
  const [saveToRect, setSaveToRect] = useState(null)
  useLayoutEffect(() => {
    if (!saveToOpen) return
    const measure = () => {
      // Measured against the menu's own containing box, so it lands on the
      // Add item box whatever that box is positioned within
      const panel = document.querySelector('.save-to-panel.as-overlay')
      const box = document.querySelector('.footer.add-open')
      const base = panel?.offsetParent || document.getElementById('app')
      if (!base || !box) return
      const a = base.getBoundingClientRect()
      // (the box's own size — not as a morph still running on it has it
      // squeezed and stretched)
      const tf = box.style.transform
      box.style.transform = 'none'
      const b = box.getBoundingClientRect()
      box.style.transform = tf
      setSaveToRect({ top: b.top - a.top - base.clientTop, left: b.left - a.left - base.clientLeft, width: b.width, height: b.height })
    }
    measure()
    const vv = window.visualViewport
    window.addEventListener('resize', measure)
    vv?.addEventListener('resize', measure)
    const ro = new ResizeObserver(measure)
    const box = document.querySelector('.footer.add-open')
    if (box) ro.observe(box)
    return () => {
      window.removeEventListener('resize', measure)
      vv?.removeEventListener('resize', measure)
      ro.disconnect()
    }
  }, [saveToOpen])

  // Close the type menu on a press anywhere outside it
  useEffect(() => {
    if (!typeMenuOpen) return
    const onDown = (e) => {
      if (e.target instanceof Element && e.target.closest('.add-type-wrap')) return
      setTypeMenuOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [typeMenuOpen])

  const toggleTodo = useCallback((id) => toggleActiveTodo(id), [toggleActiveTodo])
  const deleteTodo = useCallback((id) => deleteActiveTodo(id), [deleteActiveTodo])
  const deleteNote = useCallback((id) => deleteActiveNote(id), [deleteActiveNote])
  const updateNote = useCallback((id, editorHTML, text) => updateActiveNote(id, editorHTML, text), [updateActiveNote])
  const reorderTodos = useCallback((newOrder) => reorderActiveTodos(newOrder), [reorderActiveTodos])
  const reorderNotes = useCallback((newOrder) => reorderActiveNotes(newOrder), [reorderActiveNotes])

  const hasContent = activeTodos.length > 0 || activeNotes.length > 0

  // Date for the persistent desktop sidebar header (matches the Active page)
  const now = new Date()
  const dayName = now.toLocaleDateString('en-US', { weekday: 'long' })
  const monthDate = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })

  // Decoration colour: on a category page use that category's base colour;
  // on the homescreen use the base colour of the category with the most Lists items.
  const decorationColor = useMemo(() => {
    if (activeTab !== 'star' && activeTab !== 'menu') {
      const selIdx = categories.findIndex(c => c.id === activeTab)
      if (selIdx >= 0) return getCategoryAccent(selIdx).base
    }
    const counts = {}
    categories.filter(cat => cat.sendToHomescreen !== false).forEach(cat => {
      cat.projects.forEach(proj => {
        proj.todos.forEach(t => { if (t.activated) counts[cat.id] = (counts[cat.id] || 0) + 1 })
      })
    })
    let domId = null, domMax = 0
    for (const cid in counts) { if (counts[cid] > domMax) { domMax = counts[cid]; domId = cid } }
    const idx = domId ? categories.findIndex(c => c.id === domId) : -1
    return idx >= 0 ? getCategoryAccent(idx).base : getHomeAccent().base
  }, [categories, activeTab])

  // The Gallery's expanded / collapsed view (kept by the Gallery page), which
  // the sidebar's icons follow
  const { user: authUser } = useAuth() || {}
  const [galleryExpanded, setGalleryExpanded] = useState(() => {
    const m = authUser?.user_metadata?.galleryExpanded
    if (typeof m === 'boolean') return m
    try { return localStorage.getItem('gallery-expanded') === 'true' } catch { return false }
  })
  useEffect(() => {
    const m = authUser?.user_metadata?.galleryExpanded
    if (typeof m === 'boolean') setGalleryExpanded(m)
  }, [authUser?.user_metadata?.galleryExpanded])
  useEffect(() => {
    const on = (e) => setGalleryExpanded(!!e.detail)
    window.addEventListener(GALLERY_EXPANDED_EVENT, on)
    return () => window.removeEventListener(GALLERY_EXPANDED_EVENT, on)
  }, [])

  // Desktop sidebar (Dots themes): one icon per easel with unchecked active
  // list items — the Gallery header's icons, in the same order: the easel
  // pages' order when the Gallery is expanded, most items first when collapsed
  const sidebarDots = useMemo(() => {
    const counts = {}
    categories.filter(cat => cat.sendToHomescreen !== false).forEach(cat => {
      cat.projects.filter(proj => !proj.archived).forEach(proj => {
        proj.todos.forEach(t => { if (t.activated && !t.checked) counts[cat.id] = (counts[cat.id] || 0) + 1 })
      })
    })
    ;(activeTodos || []).forEach(t => { if (t.categoryId) counts[t.categoryId] = (counts[t.categoryId] || 0) + 1 })
    const order = (cid) => { const i = categories.findIndex(c => c.id === cid); return i < 0 ? Infinity : i }
    return Object.entries(counts)
      .sort((a, b) => galleryExpanded ? order(a[0]) - order(b[0]) : b[1] - a[1])
      .map(([cid]) => {
        const idx = categories.findIndex(c => c.id === cid)
        const acc = idx >= 0 ? getCategoryAccent(idx) : getHomeAccent()
        const cat = idx >= 0 ? categories[idx] : null
        return { id: cid, color: acc.dot ?? acc.base, name: cat?.name || '', icon: cat?.icon, accent: acc }
      })
  }, [categories, activeTodos, galleryExpanded])
  const sidebarDotsRef = useFlipRow(sidebarDots.map(d => d.id).join(','))

  const activeAccent = useMemo(() => {
    if (activeTab === 'star' || activeTab === 'menu') return getHomeAccent()
    const idx = categories.findIndex(c => c.id === activeTab)
    if (idx === -1) return getHomeAccent()
    return getCategoryAccent(idx)
  }, [activeTab, categories])

  // The text box always wears the colour of wherever the item will land — so a
  // destination picked in "Save to…" wins over the page you happen to be on.
  const footerAccent = useMemo(() => {
    if (saveToProject && isInboxId(saveToProject.categoryId)) return getInboxAccent()
    if (saveToProject) {
      const catIdx = categories.findIndex(c => c.id === saveToProject.categoryId)
      if (catIdx !== -1) return getCategoryAccent(catIdx)
    }
    return activeAccent
  }, [saveToProject, categories, activeAccent, isInboxId])

  // Footer drop shadow only when the active page actually scrolls
  const pageScrollable = useScrollable(
    () => document.querySelector('#app .page:not(.page-exiting)'),
    [activeTab, categories, activeTodos, activeNotes, inputFocused, footerInputMode]
  )

  // Render the page for a tab. `incoming` renders it as the absolutely-overlaid
  // .drag-incoming page (and drops the duplicate id) during a drag.
  // The key is the tab id regardless of role, so when a drag commits the incoming
  // page keeps the SAME React instance as it becomes active — no remount, so its
  // cards don't replay their intro animation and it never flashes back to the top.
  const renderTabPage = (tabId, { incoming = false } = {}) => {
    const dragClass = incoming
      ? 'drag-incoming tab-drag-to'
      : (dragActive ? 'tab-drag tab-drag-from' : '')
    const animClass = !incoming && isTransitioning
      ? `page-entering page-enter-from-${transitionDir === 'left' ? 'right' : 'left'}`
      : ''
    const pageAnimClass = [dragClass, animClass].filter(Boolean).join(' ')

    if (tabId === 'star') {
      return (
        <ActivePage
          key="star"
          todos={activeTodos}
          notes={activeNotes}
          onToggleTodo={toggleTodo}
          onDeleteTodo={deleteTodo}
          onDeleteNote={deleteNote}
          onUpdateNote={updateNote}
          onReorderTodos={reorderTodos}
          onReorderNotes={reorderNotes}
          onScroll={handleScroll}
          headerOpacity={headerOpacity}
          headerTranslate={headerTranslate}
          pageAnimClass={pageAnimClass}
          isExiting={incoming}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )
    }
    if (categoryIds.includes(tabId)) {
      return (
        <CategoryPage
          key={tabId}
          categoryId={tabId}
          collapsed={getCollapsed(tabId)}
          onToggleCollapsed={() => toggleCollapsed(tabId)}
          onScroll={handleScroll}
          headerOpacity={headerOpacity}
          headerTranslate={headerTranslate}
          pageAnimClass={pageAnimClass}
          isExiting={incoming}
        />
      )
    }
    if (tabId === 'menu') {
      return (
        <MenuPage
          key="menu"
          onSelectTab={handleTabChange}
          pageAnimClass={pageAnimClass}
          isExiting={incoming}
        />
      )
    }
    return (
      <div key={tabId} className={`page active${pageAnimClass ? ` ${pageAnimClass}` : ''}`} id={incoming ? undefined : `page-${tabId}`}>
        <div className="page-header">
          <p className="active-title" style={{ textTransform: 'capitalize' }}>{tabId}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="app-wrap">
      <div
        className={`phone${splitMobile ? ' split-m' : ''}${pinnedDetail ? ' has-pinned' : ''}${dualDetail ? ' dual' : ''}${inputFocused && footerInputMode ? ' save-panel-open' : ''}${inputFocused && footerInputMode && composeOverDetail ? ' compose-over-detail' : ''}${searchOpen ? ' save-panel-open search-panel-open' : ''}${pageMenuOpen ? ' page-menu-open' : ''}${addToast && !addToastLeaving ? ' toast-open' : ''}`}
        id="app"
        style={{
          '--accent-base': activeAccent.base,
          '--accent-dark': activeAccent.dark,
          '--accent-light': activeAccent.light,
          '--accent-base-rgb': activeAccent.baseRgb,
        }}
      >

        {/* Pull-to-refresh spinner (driven by usePullToRefresh) */}
        <div className="pull-spinner" ref={pullSpinnerRef}>
          <svg viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="9" stroke="var(--accent-dark)" strokeOpacity="0.25" strokeWidth="2"/>
            <path d="M21 12a9 9 0 0 0-9-9" stroke="var(--accent-dark)" strokeWidth="2" strokeLinecap="round"/>
          </svg>
        </div>


        {/* Persistent date header — shown in the left sidebar on desktop only */}
        <div className="sidebar-date">
          <p className="active-day-name">{dayName},</p>
          <GalleryDecoration className="active-date-decoration" style={{ color: decorationColor }} />
          <p className="active-month-date">{monthDate}</p>
          {sidebarDots.length > 0 && (
            <div ref={sidebarDotsRef} className="active-dots with-icons">
              {sidebarDots.map(d => (
                <span key={d.id} data-flip-id={d.id} className="active-dot-btn">
                  <EaselBadge name={d.name} icon={d.icon} accent={d.accent} />
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Current page (flex flow) + the incoming carousel column during a drag,
            rendered as one keyed list so React matches pages by key: on commit the
            incoming page keeps its instance as it becomes the active page. */}
        {(dragIncoming
          ? [{ tab: activeTab, incoming: false }, { tab: dragIncoming.tab, incoming: true }]
          : [{ tab: activeTab, incoming: false }]
        ).map(p => renderTabPage(p.tab, { incoming: p.incoming }))}

        {/* Exiting pages — absolutely overlaid, pointer-events:none, play exit animation */}
        {isTransitioning && exitingTab === 'star' && (
          <ActivePage
            key="exit-star"
            todos={activeTodos}
            notes={activeNotes}
            onToggleTodo={toggleTodo}
            onDeleteTodo={deleteTodo}
            onDeleteNote={deleteNote}
            onUpdateNote={updateNote}
            onReorderTodos={reorderTodos}
            onReorderNotes={reorderNotes}
            onScroll={handleScroll}
            headerOpacity={headerOpacity}
            headerTranslate={headerTranslate}
            pageAnimClass={`page-exiting page-exit-to-${transitionDir}`}
            isExiting
          />
        )}
        {isTransitioning && exitingTab !== 'star' && exitingTab !== 'menu' && categoryIds.includes(exitingTab) && (
          <CategoryPage
            key={`exit-${exitingTab}`}
            categoryId={exitingTab}
            collapsed={getCollapsed(exitingTab)}
            onToggleCollapsed={() => toggleCollapsed(exitingTab)}
            onScroll={handleScroll}
            headerOpacity={headerOpacity}
            headerTranslate={headerTranslate}
            pageAnimClass={`page-exiting page-exit-to-${transitionDir}`}
            isExiting
          />
        )}
        {isTransitioning && exitingTab === 'menu' && (
          <MenuPage
            key="exit-menu"
            pageAnimClass={`page-exiting page-exit-to-${transitionDir}`}
            isExiting
          />
        )}

        {/* Save to… menu — opened from Add item's folder button. It lies exactly
            over the Add item box (on a phone, the space above the keyboard),
            in the Move to menu's style: tapping a canvas (or the Inbox, from
            the Easel button's menu) picks it. */}
        {footerInputMode && (
          <div
            className={`save-to-panel as-overlay${inputFocused && saveToOpen ? ' visible' : ''}`}
            style={{
              '--accent-base': footerAccent.base,
              '--accent-dark': footerAccent.dark,
              '--accent-light': footerAccent.light,
              '--accent-base-rgb': footerAccent.baseRgb,
              ...(saveToRect ? { top: saveToRect.top, left: saveToRect.left, width: saveToRect.width, height: saveToRect.height } : {}),
            }}
          >
            <div className="save-to-card move-to-card open">
              <div className="save-to-header">
                <p className="save-to-title">Save to...</p>
                <button
                  className="save-to-cancel"
                  onMouseDown={e => { e.preventDefault(); closeSaveTo() }}
                >Cancel</button>
              </div>
              <DestinationPicker
                categories={categories}
                selected={saveToProject}
                browse={saveToTab}
                onBrowse={setSaveToTab}
                onPick={pickSaveTo}
                onPickInbox={() => pickSaveTo(inboxIds)}
                scrollRef={saveToScrollRef}
                addCanvasActive={inputFocused && saveToOpen}
                onAddCanvasDone={() => inputRef.current?.focus({ preventScroll: true })}
                open={inputFocused && saveToOpen}
                /* Opens on the destination Easel's canvases — on the list of
                   Easels only from the Gallery page, or with the Inbox chosen */
                startLevel={pickCanvasMode ? 'canvases' : (activeTab === 'star' || !saveToProject || isInboxId(saveToProject.categoryId) ? 'easels' : 'canvases')}
                searchRef={saveToSearchRef}
                onSearchBlur={handleSaveToSearchBlur}
                onEscape={closeSaveTo}
              />
            </div>
          </div>
        )}

        {/* Search results — same panel chrome as "Save to…" */}
        {searchOpen && (
          <div className="save-to-panel search-panel visible">
            <div className="save-to-card">
              <div className="save-to-header">
                <p className="save-to-title">Search results</p>
                <button
                  className="save-to-cancel"
                  onMouseDown={e => { e.preventDefault(); closeSearch() }}
                >Done</button>
              </div>
              <div
                className="save-to-scroll"
                onScroll={e => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 4)}
              >
                {(() => {
                  const renderRow = (r, showDivider) => (
                    <div key={r.key}>
                      {showDivider && <div className="save-to-divider"/>}
                      <button
                        className="search-result-row"
                        /* The row's accent, for themes that colour the match text */
                        style={{ '--hit-rgb': getCategoryAccent(r.accentIdx).baseRgb }}
                        onMouseDown={e => { e.preventDefault(); openSearchResult(r) }}
                      >
                        <span className="search-result-icon" style={{ color: getCategoryAccent(r.accentIdx).base }}>
                          {r.type === 'list' && (
                            <svg width="18" height="18" viewBox="0 0 22 22" fill="none">
                              <circle cx="5" cy="7" r="1.5" fill="currentColor"/>
                              <line x1="9" y1="7" x2="19" y2="7" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
                              <circle cx="5" cy="12" r="1.5" fill="currentColor"/>
                              <line x1="9" y1="12" x2="19" y2="12" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
                              <circle cx="5" cy="17" r="1.5" fill="currentColor"/>
                              <line x1="9" y1="17" x2="14" y2="17" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
                            </svg>
                          )}
                          {r.type === 'note' && (
                            <svg width="18" height="18" viewBox="0 0 20 22" fill="none">
                              <path d="M3 3h9l5 5v12a1 1 0 01-1 1H3a1 1 0 01-1-1V4a1 1 0 011-1z" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" fill="none"/>
                              <path d="M12 3v5h5" stroke="currentColor" strokeWidth="1" strokeLinejoin="round"/>
                              <line x1="5" y1="13" x2="15" y2="13" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
                              <line x1="5" y1="16.5" x2="12" y2="16.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
                            </svg>
                          )}
                          {r.type === 'canvas' && (
                          <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                            <rect x="3.5" y="2.5" width="13" height="9.5" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" fill="currentColor" fillOpacity="0.16"/>
                            <line x1="10" y1="12" x2="10" y2="17.5" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round"/>
                            <line x1="6" y1="12" x2="3.5" y2="17.5" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round"/>
                            <line x1="14" y1="12" x2="16.5" y2="17.5" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round"/>
                          </svg>
                        )}
                        {r.type === 'link' && (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                              <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
                              <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
                            </svg>
                          )}
                        </span>
                        <span className="search-result-text">
                          <span className="search-result-title">
                            {highlightMatch(r.title, searchQuery, `rgba(${getCategoryAccent(r.accentIdx).baseRgb}, 0.2)`)}
                          </span>
                          <span className="search-result-meta">
                            {r.type === 'canvas' ? r.categoryName : `${r.categoryName} · ${r.projectName}`}
                          </span>
                        </span>
                      </button>
                    </div>
                  )

                  const { visible, archived } = searchResults
                  if (visible.length === 0 && archived.length === 0) {
                    return <p className="save-to-empty search-empty">{searchQuery.trim() ? 'No matches' : ''}</p>
                  }
                  return (
                    <>
                      {visible.map((r, i) => renderRow(r, i > 0))}
                      {archived.length > 0 && (
                        <div className="search-archived-group">
                          <div className="search-archived-label">Archived</div>
                          {archived.map((r, i) => renderRow(r, i > 0))}
                        </div>
                      )}
                    </>
                  )
                })()}
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          className={`footer${footerInputMode ? '' : ' category-mode'}${inputFocused ? ' keyboard-open' : ''}${inputFocused && footerInputMode && !searchOpen && !pageMenuOpen ? ' add-open' : ''}${saveToOpen && inputFocused ? ' saveto-open' : ''}${toolbarType === 'link' ? ' add-link' : ''}${searchOpen ? ' search-open' : ''}${pageMenuOpen ? ' easel-open' : ''}${pageScrollable ? ' has-scroll' : ''}`}
          style={{
            '--accent-base': activeAccent.base,
            '--accent-dark': activeAccent.dark,
            '--accent-light': activeAccent.light,
            '--accent-base-rgb': activeAccent.baseRgb,
          }}
        >

          {addToast && (
            <button
              key={addToast.key}
              className={`add-toast${addToastLeaving ? ' leaving' : ''}`}
              onPointerEnter={() => { addToastHover.current = true }}
              onPointerLeave={() => {
                addToastHover.current = false
                if (addToastPending.current) beginToastExit()
              }}
              onPointerMove={onToastPointerMove}
              onPointerCancel={endToastDrag}
              style={{
                '--accent-base': addToast.accent.base,
                '--accent-dark': addToast.accent.dark,
                '--accent-light': addToast.accent.light,
                '--accent-base-rgb': addToast.accent.baseRgb,
              }}
              /* Press to arm, release to go — so sliding off cancels it */
              onPointerDown={e => { e.preventDefault(); e.stopPropagation(); onToastPointerDown(e) }}
              onPointerUp={e => {
                e.preventDefault()
                e.stopPropagation()
                // A downward drag dismisses instead of opening.
                if (!endToastDrag(e)) return
                const t = addToast
                if (!t) return
                clearTimeout(addToastTimer.current)
                clearTimeout(addToastDelay.current)
                setAddToastLeaving(false)
                setAddToast(null)
                openSearchResult({
                  type: t.type,
                  projectId: t.projectId,
                  categoryId: t.categoryId,
                  itemId: t.holder.id,
                })
              }}
            >
              <span className="add-toast-icon"><ToastTypeIcon type={addToast.type}/></span>
              <span className="add-toast-text">
                <span className="add-toast-canvas">{addToast.verb || 'Added to'} {addToast.canvasName}</span>
                <span className="add-toast-title">{addToast.title}</span>
              </span>
              <svg className="add-toast-arrow" width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M5 12h13M12.5 6l6 6-6 6" stroke="var(--accent-dark)" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          )}

          {/* Only the text box follows the Save-to destination; the nav beneath it
              keeps the page's own accent. */}
          <div
            className={`add-row${isInboxTarget(saveToProject) ? ' inbox-dest' : ''}`}
            ref={addRowRef}
            style={{
              '--accent-base': footerAccent.base,
              '--accent-dark': footerAccent.dark,
              '--accent-light': footerAccent.light,
              '--accent-base-rgb': footerAccent.baseRgb,
            }}
          >
            {/* Mobile floating action bar — leading circle (hidden on desktop).
                Home page: gallery icon → jumps to the first project page.
                Project page: easel icon → jumps back home.
                Long-press opens the full page list. */}
            {/* Swallows every tap while the page menu is open. Sits above the rest
                of the control bar but below the menu itself, so the only live
                targets are the menu's own rows. */}
            {pageMenuOpen && (
              <div
                className="mbar-menu-scrim"
                onPointerDown={e => { e.preventDefault(); e.stopPropagation(); setPageMenuOpen(false); closeAddEasel() }}
                onClick={e => { e.preventDefault(); e.stopPropagation() }}
              />
            )}

            <div className="mbar-gallery-wrap" ref={pageMenuWrapRef}>
              <button
                className={`mbar-circle mbar-gallery${activeTab === 'star' ? ' on-gallery' : ''}${galleryPulse ? ` pulse-active pulse-${galleryPulse}` : ''}`}
                style={pulseVars}
                aria-label={activeTab === 'star' ? 'Projects' : 'Gallery'}
                onMouseDown={e => e.preventDefault()}
                // No press-and-hold on the iPhone Duo's front-screen rail: at the
                // screen edge iOS holds touches back while it checks for a system
                // gesture, so a quick tap arrived looking like a hold and opened
                // the Easels menu (tapping on the Gallery still opens it)
                onPointerDown={() => { if (!pageMenuOpen && !document.documentElement.classList.contains('duo-rail')) startPageMenuPress() }}
                onPointerUp={cancelPageMenuPress}
                onPointerLeave={cancelPageMenuPress}
                onPointerCancel={cancelPageMenuPress}
                onContextMenu={e => e.preventDefault()}
                onClick={() => {
                  // A completed long-press already opened the menu — swallow the
                  // click it produces on release. This has to come before the
                  // dismiss branch below, or releasing the press closes the menu
                  // the press just opened.
                  if (pageMenuFiredRef.current) { pageMenuFiredRef.current = false; return }
                  // The button sits above the scrim, so a later tap dismisses too
                  if (pageMenuOpen) { setPageMenuOpen(false); closeAddEasel(); return }
                  // On the gallery page a tap opens the project list; on a project
                  // page it returns to the gallery (long-press opens the list).
                  if (activeTab === 'star') setPageMenuOpen(true)
                  // Back to the gallery as a swipe would go, the gallery
                  // sliding in from the left
                  else if (!slideToTabRef.current?.('star', 'prev')) handleTabChange('star')
                }}
              >
                {activeTab === 'star' ? (
                  /* On the gallery page: easel, in black */
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <rect x="3.5" y="2.5" width="13" height="9.5" stroke="#242424" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    <line x1="10" y1="12" x2="10" y2="17.5" stroke="#242424" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="6" y1="12" x2="3.5" y2="17.5" stroke="#242424" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="14" y1="12" x2="16.5" y2="17.5" stroke="#242424" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <polyline points="3,6.8 10,2.6 17,6.8" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
                    <line x1="5" y1="7.6" x2="5" y2="14" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="8.33" y1="7.6" x2="8.33" y2="14" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="11.67" y1="7.6" x2="11.67" y2="14" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="15" y1="7.6" x2="15" y2="14" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="3.5" y1="14" x2="16.5" y2="14" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    <line x1="3" y1="17" x2="17" y2="17" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                  </svg>
                )}
              </button>

            </div>

            {/* Add-new-easel field. While the Easels menu is open it takes over
                the control bar the way search does — the leading circle folds
                away and this expands in its place. Always mounted (parked when
                closed) so the tap that opens it can focus the input
                synchronously; iOS only raises the keyboard for a focus inside a
                gesture. The Easels menu hangs off this wrapper, which sits where
                the circle used to, so its offsets are unchanged. */}
            <div className={`mbar-easel-wrap${pageMenuOpen ? ' open' : ''}`}>
              <div
                className={`link-input-stack easel-stack${pageMenuOpen ? ' open' : ''}${addEaselOpen ? ' active' : ''}`}
                /* The confirm button's stroke + glow key off --cb-* / --accent-*;
                   use the colour this new easel is about to be given. */
                style={(() => {
                  const a = getCategoryAccent(categories.length)
                  return {
                    '--cb-base': a.base, '--cb-dark': a.dark, '--cb-light': a.light, '--cb-base-rgb': a.baseRgb,
                    '--accent-base': a.base, '--accent-dark': a.dark, '--accent-light': a.light, '--accent-base-rgb': a.baseRgb,
                  }
                })()}
                onMouseDown={e => {
                  if (!pageMenuOpen || addEaselOpen) return
                  if (e.target.closest('button')) return
                  e.preventDefault()
                  flushSync(() => { setAddEaselOpen(true); setAddEaselName('') })
                  addEaselRef.current?.focus()
                }}
              >
                {!addEaselOpen && (
                  <span className="mbar-placeholder easel-placeholder" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                      <line x1="10" y1="3.5" x2="10" y2="16.5" stroke="#B5B4B2" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                      <line x1="3.5" y1="10" x2="16.5" y2="10" stroke="#B5B4B2" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    </svg>
                    <span className="mbar-placeholder-label easel-placeholder-label">Add new easel</span>
                  </span>
                )}
                <input
                  ref={addEaselRef}
                  className="add-input easel-input"
                  placeholder={addEaselOpen ? 'Name easel' : ''}
                  value={addEaselName}
                  onChange={e => setAddEaselName(e.target.value)}
                  onBlur={() => requestAnimationFrame(() => {
                    // Tapped away with nothing typed: the field goes back to rest
                    if (document.activeElement !== addEaselRef.current && !addEaselRef.current?.value.trim()) closeAddEasel()
                  })}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); submitAddEasel() }
                    if (e.key === 'Escape') { e.preventDefault(); closeAddEasel() }
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="words"
                  spellCheck="false"
                  enterKeyHint="done"
                />
                {addEaselOpen && (
                  <button
                    className="save-to-new-btn easel-cancel-btn"
                    aria-label="Cancel"
                    /* pointerdown, not mousedown: on touch the synthesized mouse
                       event arrives after the button has already unmounted, and
                       the tap then lands on whatever is underneath. Cancelling
                       only puts the field back to rest — the Easels menu stays
                       open. */
                    onPointerDown={e => {
                      e.preventDefault()
                      e.stopPropagation()
                      addEaselRef.current?.blur()
                      closeAddEasel()
                    }}
                    onClick={e => { e.preventDefault(); e.stopPropagation() }}
                  >
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <path d="M6 6 L14 14 M14 6 L6 14" stroke="#959493" strokeWidth="1" strokeLinecap="round"/>
                    </svg>
                  </button>
                )}
                {addEaselOpen && !!addEaselName.trim() && (
                  <button
                    className="save-to-new-send easel-send-btn"
                    aria-label="Create easel"
                    onPointerDown={e => {
                      e.preventDefault()
                      e.stopPropagation()
                      addEaselRef.current?.blur()
                      submitAddEasel()
                    }}
                    onClick={e => { e.preventDefault(); e.stopPropagation() }}
                  >
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <path d="M4 10.5 L8.5 15 L16 5.5" style={{ stroke: 'var(--cb-dark, #43535E)' }} strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </button>
                )}
              </div>

              <div className={`card-context-menu mbar-page-menu${pageMenuOpen ? ' open' : ''}`}>
                <div className="mbar-page-menu-header">
                  <p className="mbar-page-menu-title">Easels</p>
                  <button
                    className="save-to-cancel mbar-page-menu-close"
                    onMouseDown={e => { e.preventDefault(); setPageMenuOpen(false); closeAddEasel() }}
                  >Close</button>
                </div>

                <div className="mbar-page-menu-list" ref={easelListRef}>
                  {categories.map((cat, idx) => {
                    const acc = getCategoryAccent(idx)
                    return (
                      <div key={cat.id}>
                        <button
                          className="card-context-item"
                          data-cat-id={cat.id}
                          onMouseDown={e => e.preventDefault()}
                          onPointerDown={e => {
                            onEaselDrag(e, cat.id)
                            easelTap.current = { x: e.clientX, y: e.clientY, at: Date.now(), moved: false }
                            const onMove = (e2) => {
                              const t = easelTap.current
                              if (Math.abs(e2.clientX - t.x) > 8 || Math.abs(e2.clientY - t.y) > 8) t.moved = true
                            }
                            const onUp = () => {
                              document.removeEventListener('pointermove', onMove)
                              document.removeEventListener('pointerup', onUp)
                              const t = easelTap.current
                              if (!t.moved && Date.now() - t.at < 250) {
                                setPageMenuOpen(false)
                                closeAddEasel()
                                handleTabChange(cat.id)
                              }
                            }
                            document.addEventListener('pointermove', onMove)
                            document.addEventListener('pointerup', onUp)
                          }}
                        >
                          {/* The Easel's own icon, picked from its name — or the easel glyph */}
                          {easelIconKey(cat.name, cat.icon) ? (
                            <EaselBadge name={cat.name} icon={cat.icon} accent={acc} style={{ marginRight: 2 }}/>
                          ) : (
                          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" style={{ stroke: acc.dark, marginRight: 2 }}>
                            <rect x="3.5" y="2.5" width="13" height="9.5" fill={acc.base} fillOpacity="0.16" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                            <line x1="10" y1="12" x2="10" y2="17.5" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                            <line x1="6" y1="12" x2="3.5" y2="17.5" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                            <line x1="14" y1="12" x2="16.5" y2="17.5" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                          </svg>
                          )}
                          <span className="mbar-page-menu-label" style={{ color: acc.dark }}>{cat.name}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* Search field. Always mounted (parked offscreen when closed) so the
                Search button can focus it synchronously inside the tap — iOS only
                raises the keyboard for a focus() that happens in a user gesture. */}
            <div className={`link-input-stack search-stack${searchOpen ? ' open' : ''}`}>
                <span className="search-stack-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <circle cx="8.75" cy="8.75" r="5.25" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                    <line x1="12.6" y1="12.6" x2="16.75" y2="16.75" stroke="#242424" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                  </svg>
                </span>
                <input
                  ref={searchInputRef}
                  className="add-input search-input"
                  placeholder="Search"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Escape') closeSearch() }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck="false"
                  enterKeyHint="search"
                />
                <button
                  className="search-close-btn"
                  aria-label="Close search"
                  onMouseDown={e => { e.preventDefault(); closeSearch() }}
                >
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <line x1="5" y1="5" x2="15" y2="15" stroke="#242424" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    <line x1="15" y1="5" x2="5" y2="15" stroke="#242424" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                  </svg>
                </button>
            </div>

            <div
              className={`link-input-stack add-stack${searchOpen ? ' add-hidden' : ''}`}
              onPointerDown={e => {
                // Open on release, not on press. The field itself is
                // pointer-events:none while closed (see CSS), so a press can't
                // focus it — we just record the origin so a drag (tab swipe)
                // doesn't count as a tap.
                if (toolbarType === 'link') return
                if (e.target.closest('.send-btn')) return
                // Presses on the open box's own controls (Cancel, the type
                // button, the tag menu…) are never a tap on the pill. Cancel
                // closes the box on press, so its release lands on the resting
                // pill now under the cursor — counting it reopened Add item.
                if (e.target.closest('.add-head, .cc-menu, .add-link-url-wrap, button')) { addTapRef.current = null; return }
                addTapRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
              }}
              onPointerUp={e => {
                if (toolbarType === 'link') return
                if (e.target.closest('.send-btn')) return
                const t = addTapRef.current
                addTapRef.current = null
                if (!t || t.id !== e.pointerId) return
                // Moved too far — that was a swipe, not a tap
                if (Math.abs(e.clientX - t.x) > 10 || Math.abs(e.clientY - t.y) > 10) return
                if (!inputFocused) startAddMorph(e.currentTarget)
                inputRef.current?.focus({ preventScroll: true })
              }}
              onPointerCancel={() => { addTapRef.current = null }}
            >
              {/* Centred "+ Add an item" overlay for the mobile pill (hidden on desktop
                  and while focused). Sits over the real input so the plus and the label
                  centre together as one group. */}
              {ccActive && ccAccent && (
                /* An input can only fill its whole box, so the highlight lives
                   on this mirror of the text; the real input is transparent. */
                <span className="cc-overlay" aria-hidden="true">
                  <span
                    className="cc-overlay-text"
                    style={{ color: theme === 'dark-dots' ? '#E6E6E6' : theme === 'light-dots' ? '#292929' : '#242424' }}
                  >
                    {inputValue.slice(0, ccStart)}
                    <span
                      className="cc-overlay-hit"
                      style={{ background: `rgba(${ccAccent.baseRgb}, 0.2)`, boxShadow: `0 0 0 3px rgba(${ccAccent.baseRgb}, 0.2)`, color: ccAccent.base }}
                    >{inputValue.slice(ccStart, ccEnd)}</span>
                    {inputValue.slice(ccEnd)}
                  </span>
                </span>
              )}
              {dotsTheme ? (
                /* Dots themes: the resting Add item pill is three content-type
                   buttons, evenly spaced; tapping one opens Add item on that type.
                   The focus happens inside the tap so iOS raises the keyboard. */
                <span className="mbar-placeholder mbar-type-picks">
                  {[['list', FeatherListIcon, 'Add a list item'], ['note', FeatherFileIcon, 'Add a note'], ['link', FeatherLinkIcon, 'Add a link']].map(([type, Icon, label]) => (
                    <button
                      key={type}
                      type="button"
                      className="mbar-type-pick"
                      aria-label={label}
                      onPointerDown={e => { e.stopPropagation(); e.preventDefault(); typePickDownRef.current = type }}
                      onPointerUp={e => {
                        e.stopPropagation()
                        // Only a press that began on this button counts. Clicking
                        // Send closes Add item and the resting pill reappears under
                        // the cursor — its release would otherwise land on the
                        // link button and reopen Add item on Link.
                        const began = typePickDownRef.current === type
                        typePickDownRef.current = null
                        if (!began) return
                        pendingTypeRef.current = type
                        startAddMorph(e.currentTarget.closest('.add-stack'))
                        flushSync(() => setToolbarType(type))
                        inputRef.current?.focus({ preventScroll: true })
                      }}
                      onClick={e => e.stopPropagation()}
                    >
                      <Icon size={20} color="#7A7A7A" />
                    </button>
                  ))}
                </span>
              ) : (
              <span className="mbar-placeholder" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none">
                  <line x1="10" y1="3.5" x2="10" y2="16.5" stroke="#B5B4B2" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                  <line x1="3.5" y1="10" x2="16.5" y2="10" stroke="#B5B4B2" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                </svg>
                <span className="mbar-placeholder-label">Add item</span>
              </span>
              )}
              {/* The content type button (with its menu) and Cancel, laid
                  over the top of the field */}
              {inputFocused && footerInputMode && (
                <div className="add-head">
                  <div className="add-type-wrap">
                    <button
                      type="button"
                      className={`add-type-btn${typeMenuOpen ? ' open' : ''}`}
                      aria-label="Content type"
                      onMouseDown={e => { e.preventDefault(); setTypeMenuOpen(v => !v) }}
                    >
                      {(() => { const Icon = toolbarType === 'note' ? FeatherFileIcon : toolbarType === 'link' ? FeatherLinkIcon : FeatherListIcon; return <Icon size={20} color="currentColor" strokeWidth={2}/> })()}
                      <span className="add-type-label">{toolbarType === 'note' ? 'Note' : toolbarType === 'link' ? 'Link' : 'List'}</span>
                    </button>
                    <div className={`card-context-menu add-type-menu${typeMenuOpen ? ' open' : ''}`}>
                      {[['list', FeatherListIcon, 'List item'], ['note', FeatherFileIcon, 'Note'], ['link', FeatherLinkIcon, 'Link']].map(([type, Icon, label]) => (
                        <button
                          key={type}
                          type="button"
                          className={`card-context-item${toolbarType === type ? ' selected' : ''}`}
                          onMouseDown={e => { e.preventDefault(); chooseType(type) }}
                        >
                          <Icon size={20} color="currentColor" strokeWidth={dotsTheme ? 2 : 1}/>
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="add-head-cancel"
                    onMouseDown={e => {
                      e.preventDefault()
                      // The box shrinks back into the pill as it closes
                      startAddMorphClose(e.currentTarget.closest('.footer'))
                      // Cancel discards the draft — the bar returns to its resting state empty
                      setInputValue('')
                      setLinkUrlValue('')
                      setCcActive(false)
                      setCcPick(null)
                      inputRef.current?.blur()
                      linkUrlRef.current?.blur()
                      setInputFocused(false)
                    }}
                  >Cancel</button>
                </div>
              )}
              <textarea
                ref={inputRef}
                rows={1}
                className={`add-input add-title-input${inputFocused && toolbarType !== 'link' ? ' focused' : ''}${toolbarType === 'note' || toolbarType === 'link' ? ' untitled-note' : ''}${ccActive ? ' cc-token' : ''}`}
                style={ccActive && ccAccent
                  ? { color: 'transparent', caretColor: ccAccent.dark }
                  : undefined}
                placeholder={toolbarType === 'link' && inputFocused ? (addTitleFocused ? '' : 'Title your link') : (toolbarType === 'note' && inputFocused ? 'Untitled note' : (dotsTheme && !inputFocused ? '' : (isMobileView ? 'Add an item' : 'Scribble something down...')))}
                value={inputValue}
                onChange={e => handleAddInputChange(e.target.value, e.target.selectionStart)}
                onFocus={() => { setInputFocused(true); setAddTitleFocused(true) }}
                onBlur={(e) => { setAddTitleFocused(false); handleAddInputBlur(e) }}
                onKeyDown={e => {
                  // An open tag: Backspace deletes what's typed after the "@" as
                  // usual; with only the "@" left it closes the tag instead
                  // (the "@" stays as text — the next Backspace deletes it)
                  if (ccActive && e.key === 'Backspace' && ccEnd <= ccStart + 1) { e.preventDefault(); ccClose(); return }
                  if (ccActive && e.key === 'Backspace') return
                  // The tag search's Return picks the highlighted canvas, whatever the type
                  if (ccActive) { handleKeyDown(e); return }
                  if (toolbarType === 'link') { if (e.key === 'Enter') { e.preventDefault(); linkUrlRef.current?.focus() } } else handleKeyDown(e)
                }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="sentences"
                spellCheck="false"
                /* In the canvas picker the return key selects rather than sends */
                enterKeyHint={toolbarType === 'link' ? 'next' : (ccActive ? 'done' : 'send')}
              />
              <div className={`add-link-url-wrap${toolbarType === 'link' && inputFocused ? ' open' : ''}`}>
                <div className="add-input-divider"/>
                <input
                  ref={linkUrlRef}
                  className="add-input link-url-input"
                  placeholder="Add link"
                  value={linkUrlValue}
                  onChange={e => setLinkUrlValue(e.target.value)}
                  onFocus={() => setInputFocused(true)}
                  onBlur={handleAddInputBlur}
                  onKeyDown={handleKeyDown}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck="false"
                  enterKeyHint="send"
                  inputMode="url"
                  tabIndex={toolbarType === 'link' && inputFocused ? 0 : -1}
                />
                {!!linkUrlValue && (
                  <button
                    className="add-link-clear"
                    aria-label="Clear link"
                    tabIndex={toolbarType === 'link' && inputFocused ? 0 : -1}
                    onMouseDown={e => { e.preventDefault(); setLinkUrlValue(''); linkUrlRef.current?.focus() }}
                  >
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                      <path d="M6 6 L14 14 M14 6 L6 14" stroke="#959493" strokeWidth="1" strokeLinecap="round"/>
                    </svg>
                  </button>
                )}
                {!linkUrlValue && (
                  <button
                    className="paste-btn"
                    tabIndex={toolbarType === 'link' && inputFocused ? 0 : -1}
                    aria-label="Paste"
                    /* The press keeps focus where it is; the read itself happens on
                       the click — Safari only lets a page read the clipboard
                       inside a click / tap, not a (touch-synthesised) mousedown */
                    onMouseDown={e => e.preventDefault()}
                    onClick={e => {
                      e.preventDefault()
                      pasteInto(setLinkUrlValue, linkUrlRef)
                    }}
                  >
                    <span className="paste-btn-label">Paste</span>
                    {/* Clipboard icon — shown instead of the label where the
                        theme makes Paste a round button */}
                    <svg className="paste-btn-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#242424" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" vectorEffect="non-scaling-stroke"/>
                      <rect x="8" y="2" width="8" height="4" rx="1" ry="1" vectorEffect="non-scaling-stroke"/>
                    </svg>
                  </button>
                )}
              </div>
              <button
                className={`send-btn${inputFocused || inputValue.trim() || (toolbarType === 'link' && linkUrlValue.trim()) ? ' visible' : ''}`}
                onMouseDown={e => { e.preventDefault(); addItem() }}
              >
                <svg width="24" height="24" viewBox="0 0 20 20" fill="none">
                  <path d="M10 16 L10 4" style={{ stroke: 'var(--accent-dark)' }} strokeWidth="1" strokeLinecap="round"/>
                  <path d="M4 9 L10 3 L16 9" style={{ stroke: 'var(--accent-dark)' }} strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>

              {/* Tag search ("@…"): matching canvases, and every canvas of a
                  matching Easel — tap one to send the item there */}
              {inputFocused && footerInputMode && ccActive && (
                <div className="card-context-menu cc-menu open">
                  {ccMatches.length === 0 ? (
                    <div className="cc-menu-empty">No canvases</div>
                  ) : ccMatches.map(m => {
                    const acc = ccAccentOf(m)
                    return (
                      <button
                        key={`${m.categoryId}-${m.projectId}`}
                        type="button"
                        className={`card-context-item cc-menu-item${ccSelected?.projectId === m.projectId ? ' active' : ''}${m.inbox ? ' cc-inbox' : ''}`}
                        style={{ '--cb-base': acc.base, '--cb-dark': acc.dark, '--cb-base-rgb': acc.baseRgb }}
                        onMouseDown={e => { e.preventDefault(); ccCommit(m) }}
                      >
                        {m.inbox && <InboxIcon className="cc-inbox-icon" size={18} color="currentColor" strokeWidth={dotsTheme ? 2 : 1}/>}
                        <span className="cc-option-text">
                          <span className="cc-option-name">{m.name}</span>
                          {!!m.categoryName && <span className="cc-option-page">{m.categoryName}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Mobile floating action bar — trailing Search circle (hidden on desktop) */}
            <button
              className="mbar-circle mbar-search"
              aria-label="Search"
              onMouseDown={e => e.preventDefault()}
              onClick={e => {
                // (on the Duo's rail: where the panel grows from)
                if (document.documentElement.classList.contains('duo-rail')) searchFromRef.current = e.currentTarget.getBoundingClientRect()
                // Focus first, still inside the gesture, then re-style into place
                searchInputRef.current?.focus({ preventScroll: true })
                setSearchOpen(true)
              }}
            >
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                <circle cx="8.75" cy="8.75" r="5.25" stroke="#242424" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                <line x1="12.6" y1="12.6" x2="16.75" y2="16.75" stroke="#242424" strokeWidth="1" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </svg>
            </button>
          </div>

          <div className="tab-area">
            {/* Input toolbar */}
            <div
              className={`input-toolbar${inputFocused ? ' visible' : ''}${toolbarFadedIn ? ' faded-in' : ''}${isInboxTarget(saveToProject) ? ' inbox-dest' : ''}`}
              style={{
                '--accent-base': footerAccent.base,
                '--accent-dark': footerAccent.dark,
                '--accent-light': footerAccent.light,
                '--accent-base-rgb': footerAccent.baseRgb,
              }}
            >
              <div className="toolbar-left">
                <button
                  className={`toolbar-source-btn${addAsActiveFlag || addScheduleDate ? '' : ' inactive'}${addScheduleDate ? ' scheduled' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onPointerDown={addDisplayPress.onPointerDown}
                  onContextMenu={e => e.preventDefault()}
                >
                  {addScheduleDate ? <CalendarIcon size={20}/> : <svg width="16" height="16" viewBox="0 0 20 20" strokeWidth="1" strokeLinejoin="round" strokeLinecap="round" style={{ fill: addAsActiveFlag ? 'rgba(var(--accent-base-rgb),0.3)' : 'none', stroke: addAsActiveFlag ? 'var(--accent-base)' : '#242424' }}>
                    <polyline points="3,6.8 10,2.6 17,6.8" vectorEffect="non-scaling-stroke"/>
                    <line x1="5" y1="7.6" x2="5" y2="14" vectorEffect="non-scaling-stroke"/>
                    <line x1="8.33" y1="7.6" x2="8.33" y2="14" vectorEffect="non-scaling-stroke"/>
                    <line x1="11.67" y1="7.6" x2="11.67" y2="14" vectorEffect="non-scaling-stroke"/>
                    <line x1="15" y1="7.6" x2="15" y2="14" vectorEffect="non-scaling-stroke"/>
                    <line x1="3.5" y1="14" x2="16.5" y2="14" vectorEffect="non-scaling-stroke"/>
                    <line x1="3" y1="17" x2="17" y2="17" vectorEffect="non-scaling-stroke"/>
                  </svg>}
                  <span className={`toolbar-source-label${addAsActiveFlag || addScheduleDate ? '' : ' inactive'}`}>{addScheduleDate ? formatSchedule(addScheduleDate) : (addAsActiveFlag ? 'Displayed' : 'Display')}</span>
                </button>
                {addCalOpen && (
                  <CalendarPopup
                    initialDate={addScheduleDate}
                    accent={footerAccent}
                    onSelect={(d) => { setAddScheduleDate(d); if (d) setAddAsActiveFlag(false) }}
                    onClose={() => { setAddCalOpen(false); requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) (toolbarType === 'link' ? linkUrlRef : inputRef).current?.focus() }) }}
                  />
                )}
              </div>
              <div className="toolbar-divider"></div>
              {/* Destination canvas — the same folder button as a list / note /
                  link page's footer; opens the Save to menu over Add item */}
              <button
                type="button"
                className={`toolbar-folder-btn${saveToOpen ? ' open' : ''}`}
                onMouseDown={e => { e.preventDefault(); toggleSaveTo() }}
              >
                {/* The destination Easel's icon, outlined in its colour as in the
                    Easels menu — or the Inbox's tray */}
                {isInboxTarget(saveToProject) ? (
                  <InboxIcon size={18} color={footerAccent.dark} strokeWidth={2}/>
                ) : (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                  <rect x="3.5" y="2.5" width="13" height="9.5" fill={footerAccent.base} fillOpacity="0.16" style={{ stroke: footerAccent.dark }} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                  <line x1="10" y1="12" x2="10" y2="17.5" style={{ stroke: footerAccent.dark }} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                  <line x1="6" y1="12" x2="3.5" y2="17.5" style={{ stroke: footerAccent.dark }} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                  <line x1="14" y1="12" x2="16.5" y2="17.5" style={{ stroke: footerAccent.dark }} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                </svg>
                )}
                <span className="toolbar-folder-label">{(() => {
                  if (isInboxTarget(saveToProject)) return 'Inbox'
                  const cat = categories.find(c => c.id === saveToProject?.categoryId)
                  return cat?.projects.find(p => p.id === saveToProject?.projectId)?.name || 'Choose canvas'
                })()}</span>
              </button>
            </div>

            <TabBar activeTab={activeTab} onSelectTab={handleTabChange} inputFocused={inputFocused} onTabsScroll={handleTabsScroll} pulse={galleryPulse} pulseVars={pulseVars} />
          </div>


        </div>

        <PinnedDetailHost />
        <CentralMainDetailHost />

        {orphanNote && createPortal(
          <NoteDetailPage
            note={orphanNote.note}
            onClose={() => setOpenDetail(null)}
            onSave={(noteId, html, text) => updateProjectNote(orphanNote.cat.id, orphanNote.proj.id, noteId, html, text)}
            activated={!!orphanNote.note.activated}
            onToggleActive={() => toggleProjectNoteActivated(orphanNote.cat.id, orphanNote.proj.id, orphanNote.note.id)}
            onSchedule={(date) => setProjectNoteScheduled(orphanNote.cat.id, orphanNote.proj.id, orphanNote.note.id, date)}
            onClearSchedule={() => setProjectNoteScheduled(orphanNote.cat.id, orphanNote.proj.id, orphanNote.note.id, null)}
            projectName={orphanNote.proj.name}
            categoryId={orphanNote.cat.id}
            projectId={orphanNote.proj.id}
            archived={!!(orphanNote.note.archived || orphanNote.proj.archived)}
          />,
          document.getElementById('app')
        )}

        {/* Settings sheet — slides up over the homepage. Mobile only (CSS hides it
            above 1000px, where Settings stays a normal nav tab). */}
        {settingsMounted && (
          <div className={`settings-sheet${settingsIn ? ' open' : ''}`}>
            <MenuPage onSelectTab={handleTabChange} onClose={() => setSettingsOpen(false)} />
          </div>
        )}

        {/* Parked, focusable input that holds the keyboard open while a new
            note's editor is still opening. Never receives typed input. */}
        <input
          className="kb-keeper"
          ref={registerKeyboardKeeper}
          tabIndex={-1}
          aria-hidden="true"
          readOnly
        />

        {/* Below the control (z-index 2): the activated row flies under it */}
        {/* Drag the detail panel's left edge to resize it (desktop; the width
            lives on :root so every panel opened this session inherits it). */}
        <div
          className="detail-resize-handle"
          onPointerDown={e => {
            if (e.button !== 0) return
            e.preventDefault()
            if (startDualResize(e, 'a')) return
            const panel = document.querySelector('.note-detail-page')
            const startW = panel ? panel.getBoundingClientRect().width : 500
            const startX = e.clientX
            const onMove = (e2) => {
              const w = Math.max(400, Math.min(Math.max(750, window.innerWidth - 340 - 400), startW - (e2.clientX - startX)))
              document.documentElement.style.setProperty('--detail-w-set', w + 'px')   // CSS holds it to the cards' 384px minimum
            }
            const onUp = () => {
              document.removeEventListener('pointermove', onMove)
              document.removeEventListener('pointerup', onUp)
              document.body.classList.remove('resizing-detail')
            }
            document.body.classList.add('resizing-detail')
            document.addEventListener('pointermove', onMove)
            document.addEventListener('pointerup', onUp)
          }}
        />
        {/* Three columns (a page open beside a locked one): the gutter between
            the two pages resizes too */}
        <div
          className="detail-resize-handle dual-b"
          onPointerDown={e => {
            if (e.button !== 0) return
            e.preventDefault()
            startDualResize(e, 'b')
          }}
        />

        <div id="animation-portal-under"></div>
        <div id="animation-portal"></div>
        <ArchiveAttachmentsModal />
        <DeleteConfirmModal />
        <MoveAttachmentsModal />
      </div>
    </div>
  )
}

// Bring a row into view by scrolling the PAGE only.
//
// element.scrollIntoView() scrolls every scrollable ancestor — and a box with
// `overflow: hidden` still counts, so it will happily scroll a card's own body.
// That's what leaves a card sitting with its header scrolled out of sight.
function scrollRowIntoView(row) {
  if (!row) return
  const page = row.closest('.page')
  if (!page) return
  // Undo any inner box that a previous scrollIntoView (or a focus) nudged
  for (let el = row.parentElement; el && el !== page; el = el.parentElement) {
    if (el.scrollTop) el.scrollTop = 0
    if (el.scrollLeft) el.scrollLeft = 0
  }
  const pr = page.getBoundingClientRect()
  const rr = row.getBoundingClientRect()
  const top = page.scrollTop + (rr.top - pr.top) - (page.clientHeight - rr.height) / 2
  page.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}

// Content-type glyph for the add toast — the same shapes as the footer toolbar.
function ToastTypeIcon({ type, size = 16 }) {
  if (type === 'note') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 22" fill="none">
        <path d="M3 3h9l5 5v12a1 1 0 01-1 1H3a1 1 0 01-1-1V4a1 1 0 011-1z" stroke="currentColor" strokeWidth="1" fill="none"/>
        <path d="M12 3v5h5" stroke="currentColor" strokeWidth="1" fill="none"/>
        <line x1="5" y1="13" x2="15" y2="13" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
        <line x1="5" y1="16.5" x2="12" y2="16.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
      </svg>
    )
  }
  if (type === 'link') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none">
      <circle cx="5" cy="7" r="1.5" fill="currentColor"/>
      <line x1="9" y1="7" x2="19" y2="7" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
      <circle cx="5" cy="12" r="1.5" fill="currentColor"/>
      <line x1="9" y1="12" x2="19" y2="12" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
      <circle cx="5" cy="17" r="1.5" fill="currentColor"/>
      <line x1="9" y1="17" x2="14" y2="17" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
    </svg>
  )
}

function AuthGate() {
  const { user } = useAuth()
  if (user === undefined) return null // still loading session
  if (!user) return <AuthScreen />
  return (
    <AppProvider>
      <AppInner />
    </AppProvider>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  )
}
