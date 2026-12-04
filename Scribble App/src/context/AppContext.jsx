import { markLoad } from '../loadReport.js'   // TEMPORARY diagnostics
import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { announceNoteIdSwap } from '../noteIdSwap.js'
import { supabase, functionsUrl, functionsKey } from '../supabaseClient'
import { useAuth } from './AuthContext'
import { fireGalleryPulse } from '../galleryPulse.js'
import { isRecurring, nextRecurrence } from '../components/ScheduleBits.jsx'
import { readCache, readCacheSync, writeCache } from '../localCache.js'
import { send as outboxSend, flush, pendingCount } from '../outbox.js'

// Two { type, id } page refs point at the same page (a note on the Gallery is
// 'local-note' or 'note' depending on where it was opened from)
const NOTE_TYPES = ['note', 'local-note']
export const sameDetail = (a, b) => !!a && !!b && String(a.id) === String(b.id) &&
  (a.type === b.type || (NOTE_TYPES.includes(a.type) && NOTE_TYPES.includes(b.type)))

// Every write bumps this, so a full reload that was already in flight when
// something was added or changed knows its answer may be missing that change
let mutationSeq = 0
// Other windows of the app (a page opened in its own window, or the main one)
// hear about writes made here and reload, so both stay in step
const syncChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('easels-sync') : null
let syncTimer = null
const announceWrite = () => {
  if (!syncChannel) return
  clearTimeout(syncTimer)
  // Long enough for the write to have landed before the other window reads
  syncTimer = setTimeout(() => { try { syncChannel.postMessage('changed') } catch {} }, 1200)
}
const send = (...args) => { mutationSeq++; announceWrite(); return outboxSend(...args) }
// Items added in this session that the database hasn't answered for yet carry a
// temporary id (Date.now()); real ids are far smaller numbers or strings
const isTempId = (id) => typeof id === 'number' && id > 1e12

// The Inbox: where Add item sends things by default. It's stored as an Easel
// (category) holding one canvas (project), both with fixed per-user ids, so
// every existing add / move / edit / delete path works on its items unchanged.
// It never shows as an Easel: it's left out of the categories the app sees,
// and its items surface only in the Inbox card at the top of the Gallery.
export const isInboxId = (id) => typeof id === 'string' && id.startsWith('inbox-')
// Newest first: an Inbox item's sort order is minus the second it arrived
const inboxStamp = () => -Math.floor(Date.now() / 1000)

export const AppContext = createContext(null)

const DEFAULT_CATEGORIES = [
  { id: 'personal', name: 'Personal', sort_order: 0 },
  { id: 'planning', name: 'Planning', sort_order: 1 },
]
const DEFAULT_PROJECT = { id: 'proj-scheduling', category_id: 'personal', name: 'Scheduling', sort_order: 0 }

// Fire-and-forget, but a write that failed because the network was gone is
// queued and replayed on reconnect (see outbox.js) rather than lost.
const db = (builder) => { send(builder) }

// Normalize a linked-id column into a clean array of string ids.
// Handles: a real array, a Postgres array literal string "{a,b}", a JSON string "[a,b]", "{}", or null.
function normalizeIds(v) {
  if (Array.isArray(v)) return v.map(x => String(x))
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s || s === '{}' || s === '[]') return []
    const inner = (s.startsWith('{') || s.startsWith('[')) ? s.slice(1, -1) : s
    return inner.split(',').map(x => x.replace(/^["']|["']$/g, '').trim()).filter(Boolean)
  }
  return []
}
// Same, with a label on any error the server does report (e.g. missing column /
// stale schema cache).
const dbw = (builder, label) => { send(builder, label) }

export function AppProvider({ children }) {
  const { user } = useAuth()
  // Paint from the last snapshot on the very first render (see localCache.js)
  const [initialSnap] = useState(() => (user ? readCacheSync(`state-${user.id}`) : null))
  const [categories, setCategories] = useState(() => initialSnap?.categories || [])
  const [activeTodos, setActiveTodos] = useState(() => initialSnap?.activeTodos || [])
  const [activeNotes, setActiveNotes] = useState(() => initialSnap?.activeNotes || [])
  const [loading, setLoading] = useState(() => !initialSnap)
  if (initialSnap) markLoad('canvasesFromPhone')   // TEMPORARY diagnostics
  // Single source of truth for which detail page is open, so only one row is
  // highlighted at a time across all cards. Shape: { type, id } | null
  const [openDetail, setOpenDetailRaw] = useState(null)
  // Desktop: one page can be locked open as the right-hand panel; any other page
  // then opens beside it (to its left) instead of replacing it. Unlocked, the
  // pinned page gets its Done button back and stays until it's closed.
  // Shape: { type, id } | null — rendered by App (PinnedDetailHost).
  const [pinnedDetail, setPinnedDetail] = useState(null)
  const [pinLocked, setPinLocked] = useState(false)
  const pinRef = useRef({ pinned: null, locked: false })
  pinRef.current = { pinned: pinnedDetail, locked: pinLocked }
  // Every "open this page" goes through here. The pinned page is already open,
  // so asking for it again does nothing; and an unlocked pinned page on its own
  // is just "the" open page, so the next one replaces it.
  // A page opened beside a pinned one is flagged `central`: App renders it
  // (not the card its row is in), so switching easels doesn't close it.
  const setOpenDetail = useCallback((v) => {
    setOpenDetailRaw(prev => {
      let next = typeof v === 'function' ? v(prev) : v
      // A page opened from inside another (a note's attachment) closes back to
      // the page it was opened from
      if (!next && prev?.back) next = prev.back
      const { pinned, locked } = pinRef.current
      if (next && pinned) {
        if (sameDetail(next, pinned)) return prev
        if (!locked && !prev) queueMicrotask(() => { setPinnedDetail(null); setPinLocked(false) })
        else if (next !== prev) next = { ...next, central: true }
      }
      return next
    })
  }, [])
  // Lock the open page: it becomes the pinned (right-hand) panel
  const lockDetail = useCallback((page) => {
    setPinnedDetail({ type: page.type, id: page.id })
    setPinLocked(true)
    setOpenDetailRaw(prev => sameDetail(prev, page) ? null : prev)
  }, [])
  const unpinDetail = useCallback(() => { setPinnedDetail(null); setPinLocked(false) }, [])
  // Id of a freshly-created note that should auto-enter edit mode when its page opens.
  const [autoEditNoteId, setAutoEditNoteId] = useState(null)
  // A new note's temporary id was just replaced by its real one: keep the open
  // note (and the "open it in edit mode" request) pointing at it
  // A brand-new note has a temporary id until the database answers with its real
  // one. Anything typed in that window can't be saved to the database yet (the
  // row isn't there to update), so it's held here and written as soon as the
  // real id arrives — otherwise the first words typed in a new note were lost.
  const tempNoteIdsRef = useRef(new Set())
  const pendingNoteSaveRef = useRef(new Map())   // tempId → { editorHTML, text }
  const flushPendingNoteSave = useCallback((tempId, realId) => {
    tempNoteIdsRef.current.delete(tempId)
    const pending = pendingNoteSaveRef.current.get(tempId)
    if (!pending) return
    pendingNoteSaveRef.current.delete(tempId)
    db(supabase.from('notes').update({ editor_html: pending.editorHTML, ...(pending.text ? { text: pending.text } : {}) }).eq('id', realId))
  }, [])
  const followNoteIdSwap = useCallback((tempId, realId) => {
    setOpenDetailRaw(prev => (prev && prev.id === tempId) ? { ...prev, id: realId } : prev)
    setPinnedDetail(prev => (prev && prev.id === tempId) ? { ...prev, id: realId } : prev)
    setAutoEditNoteId(prev => prev === tempId ? realId : prev)
    announceNoteIdSwap(tempId, realId)
  }, [])

  // Refs so toggle/delete callbacks can read current state without stale closures
  const activeTodosRef = useRef([])
  const activeNotesRef = useRef([])
  const categoriesRef = useRef([])
  useEffect(() => { activeTodosRef.current = activeTodos }, [activeTodos])
  useEffect(() => { activeNotesRef.current = activeNotes }, [activeNotes])
  useEffect(() => { categoriesRef.current = categories }, [categories])

  // The last loaded state, kept locally so a fresh open paints from it while
  // Supabase is still answering. Fresh data always wins if it lands first.
  const freshLoadedRef = useRef(false)
  const reloadAgainRef = useRef(null)
  // Another window wrote something: load again (shortly, and once per burst)
  const loadAllRef = useRef(null)
  useEffect(() => {
    if (!syncChannel) return
    let t = null
    const onMsg = () => { clearTimeout(t); t = setTimeout(() => loadAllRef.current?.(), 300) }
    syncChannel.addEventListener('message', onMsg)
    return () => { syncChannel.removeEventListener('message', onMsg); clearTimeout(t) }
  }, [])
  const cacheKey = user ? `state-${user.id}` : null

  useEffect(() => {
    if (!user) return
    let cancelled = false
    if (!initialSnap) readCache(`state-${user.id}`).then(cached => {
      if (cancelled || freshLoadedRef.current || !cached) return
      setCategories(cached.categories || [])
      setActiveTodos(cached.activeTodos || [])
      setActiveNotes(cached.activeNotes || [])
      setLoading(false)
    })
    // Anything written while offline goes up BEFORE the first read, or the read
    // would come back without it and wipe it from local state.
    const start = async () => {
      if (pendingCount()) await flush()
      if (!cancelled) loadAll()
    }
    start()
    // A later flush (reconnect, tab focus) needs a re-read for the same reason
    const onFlushed = () => loadAll()
    window.addEventListener('scribble:outbox-flushed', onFlushed)
    return () => {
      cancelled = true
      window.removeEventListener('scribble:outbox-flushed', onFlushed)
    }
  }, [user?.id]) // eslint-disable-line

  // A new day starts at local midnight: re-read so anything scheduled for today
  // (daily recurring items included) comes back without a manual refresh — both
  // while the app sits open across midnight and when it's reopened the next day.
  useEffect(() => {
    if (!user?.id) return
    const dayKey = () => new Date().toDateString()
    let loadedDay = dayKey()
    let timer = null
    const rollOver = () => {
      if (dayKey() === loadedDay) return
      loadedDay = dayKey()
      loadAll()
    }
    const armMidnight = () => {
      const next = new Date()
      next.setHours(24, 0, 5, 0)   // 5s past the coming midnight
      timer = setTimeout(() => { rollOver(); armMidnight() }, next - Date.now())
    }
    armMidnight()
    const onVisible = () => { if (document.visibilityState === 'visible') rollOver() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [user?.id]) // eslint-disable-line

  // Re-save shortly after anything settles, so an edit made and then closed on
  // straight away is still there next time.
  useEffect(() => {
    if (!cacheKey || loading) return
    const t = setTimeout(() => {
      writeCache(cacheKey, { categories, activeTodos, activeNotes, savedAt: Date.now() })
    }, 500)
    return () => clearTimeout(t)
  }, [cacheKey, loading, categories, activeTodos, activeNotes])

  loadAllRef.current = () => loadAll()
  async function loadAll() {
    setLoading(true)
    const seqAtStart = mutationSeq

    // Everything in one round trip (categories used to be fetched on its own first)
    const results = await Promise.all([
      supabase.from('categories').select('*').order('sort_order'),
      supabase.from('projects').select('*').order('sort_order'),
      supabase.from('todos').select('*').not('project_id', 'is', null).order('sort_order'),
      supabase.from('notes').select('*').not('project_id', 'is', null).order('sort_order'),
      supabase.from('links').select('*').order('sort_order'),
      supabase.from('todos').select('*').is('project_id', null).order('sort_order'),
      supabase.from('notes').select('*').is('project_id', null).order('sort_order'),
    ])
    // Couldn't reach the server (offline, flaky), even partly: keep what's on
    // screen (the cached snapshot) rather than treating "no answer" as "empty"
    if (results.some(r => r.error || !r.data)) { setLoading(false); return }
    let [{ data: cats }, { data: projs }, { data: todos }, { data: notes }, { data: links }, { data: aTodos }, { data: aNotes }] = results

    if (cats.length === 0) {
      await supabase.from('categories').insert(
        DEFAULT_CATEGORIES.map(c => ({ ...c, user_id: user.id }))
      )
      await supabase.from('projects').insert({ ...DEFAULT_PROJECT, user_id: user.id })
      cats = DEFAULT_CATEGORIES
      ;({ data: projs } = await supabase.from('projects').select('*').order('sort_order'))
    }

    const builtCats = (cats || []).map(cat => ({
      id: cat.id,
      name: cat.name,
      sendToHomescreen: cat.send_to_homescreen !== false,
      // Only meaningful when sendToHomescreen is false: whether the Easel shows
      // its own active items in a pinned Gallery canvas.
      showGalleryCanvas: cat.show_gallery_canvas !== false,
      // The icon picked in Settings (a Feather icon name); none → picked from the name
      icon: cat.icon || null,
      archived: cat.archived === true,
      projects: (projs || [])
        .filter(p => p.category_id === cat.id)
        .map(proj => ({
          id: proj.id,
          name: proj.name,
          archived: proj.archived === true,
          pinned: proj.pinned === true,
          pinOrder: proj.pin_order ?? null,
          todos: (todos || []).filter(t => t.project_id === proj.id).map(t => ({
            id: t.id, text: t.text, comment: t.comment ?? null, checked: t.checked, activated: t.activated, scheduledDate: t.scheduled_date,
            sortOrder: t.sort_order ?? null, createdAt: t.created_at ?? null,
            recurrence: t.recurrence ?? null, recurAnchor: t.recur_anchor ?? null,
            homeSortOrder: t.home_sort_order ?? null, catSortOrder: t.cat_sort_order ?? null,
            linkedNoteIds: normalizeIds(t.linked_note_ids), linkedLinkIds: normalizeIds(t.linked_link_ids)
          })),
          notes: (notes || []).filter(n => n.project_id === proj.id).map(n => ({
            id: n.id, text: n.text, activated: n.activated, scheduledDate: n.scheduled_date, sortOrder: n.sort_order ?? null, createdAt: n.created_at ?? null, homeSortOrder: n.home_sort_order ?? null, catSortOrder: n.cat_sort_order ?? null, editorHTML: n.editor_html, archived: n.archived === true
          })),
          links: (links || []).filter(l => l.project_id === proj.id).map(l => ({
            id: l.id, url: l.url, title: l.title, activated: l.activated, scheduledDate: l.scheduled_date, sortOrder: l.sort_order ?? null, createdAt: l.created_at ?? null, homeSortOrder: l.home_sort_order ?? null, catSortOrder: l.cat_sort_order ?? null, archived: l.archived === true,
            imageUrl: l.image_url ?? null, imageFetchedAt: l.image_fetched_at ?? null, siteName: l.site_name ?? null,
            imageIsIcon: l.image_is_icon === true, imageBg: l.image_bg ?? null,
            imageCornerDark: l.image_corner_dark === true,
            faviconUrl: l.favicon_url ?? null
          })),
        }))
    }))

    // Client-side fallback for scheduled activation: flip any item whose
    // scheduled date is today or past. Mirrors the server-side daily job so
    // items never appear stuck "scheduled" once the app is opened.
    const pad2 = (n) => String(n).padStart(2, '0')
    const now = new Date()
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    const dueTodoIds = [], dueNoteIds = [], dueLinkIds = []
    const isDue = (s) => s && s <= todayStr
    // An item that comes due slots in at the TOP of its homescreen card. Home
    // order is ascending and manual reordering writes 0…n, so a negative value
    // sorts above everything; using -epoch means each day's batch also lands
    // above the batches before it. (Mirrors activate_due_scheduled() in SQL.)
    const dueOrder = -Math.floor(Date.now() / 1000)
    const due = (item) => ({ ...item, activated: true, scheduledDate: null, homeSortOrder: dueOrder })
    builtCats.forEach(cat => cat.projects.forEach(proj => {
      proj.todos = proj.todos.map(t => { if (isDue(t.scheduledDate)) { dueTodoIds.push(t.id); return due(t) } return t })
      proj.notes = proj.notes.map(n => { if (isDue(n.scheduledDate)) { dueNoteIds.push(n.id); return due(n) } return n })
      proj.links = proj.links.map(l => { if (isDue(l.scheduledDate)) { dueLinkIds.push(l.id); return due(l) } return l })
    }))
    // (checked before this load's own writes below, which bump the counter too)
    const seqBeforeOwn = mutationSeq
    const dueUpdate = { activated: true, scheduled_date: null, home_sort_order: dueOrder }
    if (dueTodoIds.length) db(supabase.from('todos').update(dueUpdate).in('id', dueTodoIds))
    if (dueNoteIds.length) db(supabase.from('notes').update(dueUpdate).in('id', dueNoteIds))
    if (dueLinkIds.length) db(supabase.from('links').update(dueUpdate).in('id', dueLinkIds))

    const freshTodos = (aTodos || []).map(t => ({ id: t.id, text: t.text, checked: t.checked, activated: t.activated, source: 'Active' }))
    const freshNotes = (aNotes || []).map(n => ({ id: n.id, text: n.text, activated: n.activated, editorHTML: n.editor_html, source: 'Active', accent: false }))
    if (seqBeforeOwn === seqAtStart) {
      setCategories(builtCats)
      setActiveTodos(freshTodos)
      setActiveNotes(freshNotes)
    } else {
      // Something was added or changed while this load was out (you opened the
      // app and went straight to adding an item): its answer predates that, so
      // keep anything still waiting on its real id rather than wiping it from
      // the screen, and load again once the write has had time to land.
      setCategories(prev => [...builtCats, ...prev.filter(c => isInboxId(c.id) && !builtCats.some(b => b.id === c.id))].map(cat => {
        const old = prev.find(c => c.id === cat.id)
        if (!old) return cat
        return { ...cat, projects: cat.projects.map(proj => {
          const op = old.projects.find(p => p.id === proj.id)
          if (!op) return proj
          const keep = (fresh, mine, top) => {
            const extra = (mine || []).filter(x => isTempId(x.id) && !fresh.some(f => f.id === x.id))
            return top ? [...extra, ...fresh] : [...fresh, ...extra]
          }
          return { ...proj, todos: keep(proj.todos, op.todos), notes: keep(proj.notes, op.notes, true), links: keep(proj.links, op.links) }
        }) }
      }))
      setActiveTodos(prev => [...freshTodos, ...prev.filter(x => isTempId(x.id) && !freshTodos.some(f => f.id === x.id))])
      setActiveNotes(prev => [...freshNotes, ...prev.filter(x => isTempId(x.id) && !freshNotes.some(f => f.id === x.id))])
      clearTimeout(reloadAgainRef.current)
      reloadAgainRef.current = setTimeout(() => loadAll(), 1500)
    }
    freshLoadedRef.current = true
    markLoad('dataLoaded')   // TEMPORARY diagnostics
    setLoading(false)

    // Midnight reset: once per calendar day, deactivate any todos that are
    // both checked (completed) and activated (showing on homescreen).
    const today = new Date().toLocaleDateString()
    const lastReset = localStorage.getItem('scribble_last_midnight_reset')
    if (lastReset !== today) {
      const { error } = await supabase
        .from('todos')
        .update({ activated: false })
        .eq('checked', true)
        .eq('activated', true)
      if (!error) {
        localStorage.setItem('scribble_last_midnight_reset', today)
        setActiveTodos(prev => prev.map(t =>
          t.checked && t.activated ? { ...t, activated: false } : t
        ))
        setCategories(prev => prev.map(cat => ({
          ...cat,
          projects: cat.projects.map(proj => ({
            ...proj,
            todos: proj.todos.map(t =>
              t.checked && t.activated ? { ...t, activated: false } : t
            ),
          })),
        })))
      }
    }
  }

  // ---- Internal helper ----
  const updateProject = useCallback((categoryId, projectId, updater) => {
    setCategories(prev => prev.map(cat =>
      cat.id !== categoryId ? cat : {
        ...cat,
        projects: cat.projects.map(proj =>
          proj.id !== projectId ? proj : updater(proj)
        )
      }
    ))
  }, [])

  // ---- Active todos ----
  const addActiveTodo = useCallback((text) => {
    const tempId = Date.now()
    setActiveTodos(prev => [...prev, { id: tempId, text, checked: false, activated: false, source: 'Active' }])
    send(supabase.from('todos')
      .insert({ user_id: user.id, project_id: null, text, checked: false, activated: false, sort_order: 0 })
      .select().single(), 'insert todos').then(({ data }) => {
        if (data) setActiveTodos(prev => prev.map(t => t.id === tempId ? { ...t, id: data.id } : t))
      })
    return tempId
  }, [user])

  const toggleActiveTodo = useCallback((id) => {
    const item = activeTodosRef.current.find(t => t.id === id)
    if (!item) return
    const newChecked = !item.checked
    setActiveTodos(prev => {
      const t = prev.find(x => x.id === id)
      if (!t) return prev
      const toggled = { ...t, checked: newChecked }
      const rest = prev.filter(x => x.id !== id)
      return [...rest.filter(x => !x.checked), toggled, ...rest.filter(x => x.checked)]
    })
    db(supabase.from('todos').update({ checked: newChecked }).eq('id', id))
  }, [])

  const deleteActiveTodo = useCallback((id) => {
    setActiveTodos(prev => prev.filter(t => t.id !== id))
    db(supabase.from('todos').delete().eq('id', id))
  }, [])

  const reorderActiveTodos = useCallback((newOrder) => {
    setActiveTodos(newOrder)
    newOrder.forEach((t, i) => db(supabase.from('todos').update({ sort_order: i }).eq('id', t.id)))
  }, [])

  // ---- Active notes ----
  const addActiveNote = useCallback((text, onCreated) => {
    const tempId = Date.now()
    setActiveNotes(prev => [...prev, { id: tempId, text, activated: false, editorHTML: null, source: 'Active', accent: false }])
    send(supabase.from('notes')
      .insert({ user_id: user.id, project_id: null, text, activated: false, editor_html: null, sort_order: 0 })
      .select().single(), 'insert notes').then(({ data }) => {
        if (data) { setActiveNotes(prev => prev.map(n => n.id === tempId ? { ...n, id: data.id } : n)); followNoteIdSwap(tempId, data.id) }
        if (data && onCreated) onCreated(data.id)
      })
    return tempId
  }, [user])

  const deleteActiveNote = useCallback((id) => {
    setActiveNotes(prev => prev.filter(n => n.id !== id))
    db(supabase.from('notes').delete().eq('id', id))
  }, [])

  const updateActiveNote = useCallback((id, editorHTML, text) => {
    setActiveNotes(prev => prev.map(n => n.id === id ? { ...n, editorHTML, text: text || n.text } : n))
    db(supabase.from('notes').update({ editor_html: editorHTML, ...(text ? { text } : {}) }).eq('id', id))
  }, [])

  const reorderActiveNotes = useCallback((newOrder) => {
    setActiveNotes(newOrder)
    newOrder.forEach((n, i) => db(supabase.from('notes').update({ sort_order: i }).eq('id', n.id)))
  }, [])

  // ---- Projects ----
  const addProject = useCallback((categoryId, name) => {
    const id = `proj-${Date.now()}`
    // New canvases go to the top. Existing canvases carry 0..n, so a negative
    // sort order sits above all of them, and each new one above the last.
    const sortOrder = -Math.floor(Date.now() / 1000)
    setCategories(prev => prev.map(cat =>
      cat.id !== categoryId ? cat : {
        ...cat,
        projects: [{ id, name, todos: [], notes: [], links: [] }, ...cat.projects]
      }
    ))
    db(supabase.from('projects').insert({ id, user_id: user.id, category_id: categoryId, name, sort_order: sortOrder }))
    return id
  }, [user])

  // ---- Project todos ----
  const addProjectTodo = useCallback((categoryId, projectId, text, activated = false, scheduledDate = null, onCreated) => {
    if (scheduledDate) activated = false
    const tempId = Date.now()
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    const sortOrder = proj?.todos.length || 0
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      todos: [...proj.todos, { id: tempId, text, checked: false, activated, scheduledDate, linkedNoteIds: [], linkedLinkIds: [] }]
    }))
    send(supabase.from('todos')
      .insert({ user_id: user.id, project_id: projectId, text, checked: false, activated, scheduled_date: scheduledDate, sort_order: sortOrder })
      .select().single(), 'insert todos').then(({ data }) => {
        if (data) updateProject(categoryId, projectId, proj => ({
          ...proj,
          todos: proj.todos.map(t => t.id === tempId ? { ...t, id: data.id } : t)
        }))
        if (data && onCreated) onCreated(data.id)
      })
    return tempId
  }, [user, updateProject])

  const addProjectNote = useCallback((categoryId, projectId, text, activated = false, scheduledDate = null, onCreated) => {
    if (scheduledDate) activated = false
    const tempId = Date.now()
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    // New notes go to the top of the canvas's Notes tab: it takes the first
    // place and every existing note moves down one
    const sortOrder = 0
    ;(proj?.notes || []).forEach((n, k) => {
      if (!tempNoteIdsRef.current.has(n.id)) db(supabase.from('notes').update({ sort_order: k + 1 }).eq('id', n.id))
    })
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      notes: [{ id: tempId, text, activated, scheduledDate, editorHTML: null }, ...proj.notes]
    }))
    tempNoteIdsRef.current.add(tempId)
    send(supabase.from('notes')
      .insert({ user_id: user.id, project_id: projectId, text, activated, scheduled_date: scheduledDate, editor_html: null, sort_order: sortOrder })
      .select().single(), 'insert notes').then(({ data }) => {
        if (data) updateProject(categoryId, projectId, proj => ({
          ...proj,
          notes: proj.notes.map(n => n.id === tempId ? { ...n, id: data.id } : n)
        }))
        if (data) { flushPendingNoteSave(tempId, data.id); followNoteIdSwap(tempId, data.id) }
        if (data && onCreated) onCreated(data.id)
      })
    return tempId
  }, [user, updateProject])

  const addProjectLink = useCallback((categoryId, projectId, title, url, activated = false, scheduledDate = null, onCreated) => {
    if (scheduledDate) activated = false
    const tempId = Date.now()
    const finalTitle = (title && title.trim()) || url
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    const sortOrder = proj?.links.length || 0
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      links: [...proj.links, { id: tempId, url, title: finalTitle, activated, scheduledDate }]
    }))
    send(supabase.from('links')
      .insert({ user_id: user.id, project_id: projectId, url, title: finalTitle, activated, scheduled_date: scheduledDate, sort_order: sortOrder })
      .select().single(), 'insert links').then(({ data }) => {
        if (data) updateProject(categoryId, projectId, proj => ({
          ...proj,
          links: proj.links.map(l => l.id === tempId ? { ...l, id: data.id } : l)
        }))
        if (data && onCreated) onCreated(data.id)
      })
    return tempId
  }, [user, updateProject])

  const toggleProjectTodo = useCallback((categoryId, projectId, todoId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    const proj = cat?.projects.find(p => p.id === projectId)
    const todo = proj?.todos.find(t => t.id === todoId)
    if (!todo) return
    // A recurring item is never "completed": checking it rolls the series on to
    // the next occurrence and drops it back among the unchecked items, showing
    // the new date. Unchecking one (it can't be checked) is unaffected.
    if (!todo.checked && isRecurring(todo.recurrence)) {
      const next = nextRecurrence(todo.recurAnchor || todo.scheduledDate, todo.recurrence)
      updateProject(categoryId, projectId, proj => {
        const t = proj.todos.find(x => x.id === todoId)
        if (!t) return proj
        const rolled = { ...t, checked: false, activated: false, scheduledDate: next, recurAnchor: next }
        const rest = proj.todos.filter(x => x.id !== todoId)
        return { ...proj, todos: [...rest.filter(x => !x.checked), rolled, ...rest.filter(x => x.checked)] }
      })
      db(supabase.from('todos').update({
        checked: false, activated: false, scheduled_date: next, recur_anchor: next,
      }).eq('id', todoId))
      return
    }
    const newChecked = !todo.checked
    // Reorder so a checked item lands at the top of the checked group and an
    // unchecked item lands at the bottom of the unchecked group (mirrors
    // toggleActiveTodo). The card displays filter by checked + stable activation
    // grouping, so this carries through everywhere the todo is shown.
    updateProject(categoryId, projectId, proj => {
      const t = proj.todos.find(x => x.id === todoId)
      if (!t) return proj
      const toggled = { ...t, checked: newChecked }
      const rest = proj.todos.filter(x => x.id !== todoId)
      return { ...proj, todos: [...rest.filter(x => !x.checked), toggled, ...rest.filter(x => x.checked)] }
    })
    db(supabase.from('todos').update({ checked: newChecked }).eq('id', todoId))
  }, [updateProject])

  const updateProjectNote = useCallback((categoryId, projectId, noteId, editorHTML, text) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      notes: proj.notes.map(n => n.id !== noteId ? n : { ...n, editorHTML, text: text || n.text })
    }))
    if (tempNoteIdsRef.current.has(noteId)) { pendingNoteSaveRef.current.set(noteId, { editorHTML, text }); return }
    db(supabase.from('notes').update({ editor_html: editorHTML, ...(text ? { text } : {}) }).eq('id', noteId))
  }, [updateProject])

  // ---- Todo title + attachments ----
  const updateProjectTodoText = useCallback((categoryId, projectId, todoId, text) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, text })
    }))
    db(supabase.from('todos').update({ text }).eq('id', todoId))
  }, [updateProject])

  const updateProjectTodoComment = useCallback((categoryId, projectId, todoId, comment) => {
    const value = comment && comment.trim() ? comment : null
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, comment: value })
    }))
    db(supabase.from('todos').update({ comment: value }).eq('id', todoId))
  }, [updateProject])

  const attachNoteToTodo = useCallback((categoryId, projectId, todoId, noteId) => {
    const todo = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)?.todos.find(t => t.id === todoId)
    if (!todo) return
    const current = todo.linkedNoteIds || []
    // Stored ids are strings — compare and store as strings so detach can match
    const id = String(noteId)
    if (current.includes(id)) return
    const newIds = [...current, id]
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedNoteIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_note_ids: newIds }).eq('id', todoId), 'attachNote')
  }, [updateProject])

  const detachNoteFromTodo = useCallback((categoryId, projectId, todoId, noteId) => {
    const todo = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)?.todos.find(t => t.id === todoId)
    if (!todo) return
    const newIds = (todo.linkedNoteIds || []).filter(id => String(id) !== String(noteId))
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedNoteIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_note_ids: newIds }).eq('id', todoId), 'detachNote')
  }, [updateProject])

  const attachLinkToTodo = useCallback((categoryId, projectId, todoId, linkId) => {
    const todo = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)?.todos.find(t => t.id === todoId)
    if (!todo) return
    const current = todo.linkedLinkIds || []
    const id = String(linkId)
    if (current.includes(id)) return
    const newIds = [...current, id]
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedLinkIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_link_ids: newIds }).eq('id', todoId), 'attachLink')
  }, [updateProject])

  const detachLinkFromTodo = useCallback((categoryId, projectId, todoId, linkId) => {
    const todo = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)?.todos.find(t => t.id === todoId)
    if (!todo) return
    const newIds = (todo.linkedLinkIds || []).filter(id => String(id) !== String(linkId))
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedLinkIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_link_ids: newIds }).eq('id', todoId), 'detachLink')
  }, [updateProject])

  // Reorder a todo's attached notes / links (sets the linked id arrays' order)
  const reorderTodoNotes = useCallback((categoryId, projectId, todoId, newIds) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedNoteIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_note_ids: newIds }).eq('id', todoId), 'reorderTodoNotes')
  }, [updateProject])

  const reorderTodoLinks = useCallback((categoryId, projectId, todoId, newIds) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedLinkIds: newIds })
    }))
    dbw(supabase.from('todos').update({ linked_link_ids: newIds }).eq('id', todoId), 'reorderTodoLinks')
  }, [updateProject])

  // Create a new note in the project AND attach it to the todo
  const addTodoNote = useCallback((categoryId, projectId, todoId, text, activated = false, onCreated, scheduledDate = null) => {
    if (scheduledDate) activated = false
    const tempId = Date.now()
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    // New notes go to the top of the canvas's Notes tab: it takes the first
    // place and every existing note moves down one
    const sortOrder = 0
    ;(proj?.notes || []).forEach((n, k) => {
      if (!tempNoteIdsRef.current.has(n.id)) db(supabase.from('notes').update({ sort_order: k + 1 }).eq('id', n.id))
    })
    const current = proj?.todos.find(t => t.id === todoId)?.linkedNoteIds || []
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      notes: [{ id: tempId, text, activated, scheduledDate, editorHTML: null }, ...proj.notes],
      todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedNoteIds: [...current, tempId] })
    }))
    tempNoteIdsRef.current.add(tempId)
    send(supabase.from('notes')
      .insert({ user_id: user.id, project_id: projectId, text, activated, scheduled_date: scheduledDate, editor_html: null, sort_order: sortOrder })
      .select().single(), 'insert notes').then(({ data }) => {
        if (!data) return
        const realIds = [...current, data.id]
        updateProject(categoryId, projectId, proj => ({
          ...proj,
          notes: proj.notes.map(n => n.id === tempId ? { ...n, id: data.id } : n),
          todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedNoteIds: (t.linkedNoteIds || []).map(x => x === tempId ? data.id : x) })
        }))
        flushPendingNoteSave(tempId, data.id)
        followNoteIdSwap(tempId, data.id)
        dbw(supabase.from('todos').update({ linked_note_ids: realIds }).eq('id', todoId), 'addTodoNote')
        if (onCreated) onCreated(data.id)
      })
    return tempId
  }, [user, updateProject])

  // Create a new link in the project AND attach it to the todo
  const addTodoLink = useCallback((categoryId, projectId, todoId, title, url, activated = false, scheduledDate = null) => {
    if (scheduledDate) activated = false
    const tempId = Date.now()
    const finalTitle = (title && title.trim()) || url
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    const sortOrder = proj?.links.length || 0
    const current = proj?.todos.find(t => t.id === todoId)?.linkedLinkIds || []
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      links: [...proj.links, { id: tempId, url, title: finalTitle, activated, scheduledDate }],
      todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedLinkIds: [...current, tempId] })
    }))
    send(supabase.from('links')
      .insert({ user_id: user.id, project_id: projectId, url, title: finalTitle, activated, scheduled_date: scheduledDate, sort_order: sortOrder })
      .select().single(), 'insert links').then(({ data }) => {
        if (!data) return
        const realIds = [...current, data.id]
        updateProject(categoryId, projectId, proj => ({
          ...proj,
          links: proj.links.map(l => l.id === tempId ? { ...l, id: data.id } : l),
          todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, linkedLinkIds: (t.linkedLinkIds || []).map(x => x === tempId ? data.id : x) })
        }))
        dbw(supabase.from('todos').update({ linked_link_ids: realIds }).eq('id', todoId), 'addTodoLink')
      })
    return tempId
  }, [user, updateProject])

  // ---- Move a todo / note to a different project ----
  // Move a list item to another project. opts.moveAttachments: when true, the
  // item's attached notes/links travel with it (keeping them attached); when
  // false, the attachments stay in the original project and are detached from the
  // moved item, so it doesn't reference items that aren't in its new project.
  const moveProjectTodo = useCallback((fromCat, fromProj, toCat, toProj, todoId, opts = {}) => {
    if (fromCat === toCat && fromProj === toProj) return
    const { moveAttachments = false } = opts
    const src = categoriesRef.current.find(c => c.id === fromCat)?.projects.find(p => p.id === fromProj)
    const todo = src?.todos.find(t => t.id === todoId)
    if (!todo) return
    const noteIds = moveAttachments ? (todo.linkedNoteIds || []) : []
    const linkIds = moveAttachments ? (todo.linkedLinkIds || []) : []
    const movedNotes = noteIds.map(id => src.notes.find(n => String(n.id) === String(id))).filter(Boolean)
    const movedLinks = linkIds.map(id => src.links.find(l => String(l.id) === String(id))).filter(Boolean)
    const movedNoteIdSet = new Set(movedNotes.map(n => n.id))
    const movedLinkIdSet = new Set(movedLinks.map(l => l.id))
    const movedTodo = moveAttachments ? { ...todo } : { ...todo, linkedNoteIds: [], linkedLinkIds: [] }
    const sortOrder = isInboxId(toProj) ? inboxStamp() : (categoriesRef.current.find(c => c.id === toCat)?.projects.find(p => p.id === toProj)?.todos.length || 0)
    if (isInboxId(toProj)) movedTodo.sortOrder = sortOrder
    setCategories(prev => prev.map(cat => {
      let projects = cat.projects
      if (cat.id === fromCat) projects = projects.map(p => p.id !== fromProj ? p : {
        ...p,
        todos: p.todos.filter(t => t.id !== todoId),
        notes: movedNoteIdSet.size ? p.notes.filter(n => !movedNoteIdSet.has(n.id)) : p.notes,
        links: movedLinkIdSet.size ? p.links.filter(l => !movedLinkIdSet.has(l.id)) : p.links,
      })
      if (cat.id === toCat) projects = projects.map(p => p.id !== toProj ? p : {
        ...p,
        todos: [...p.todos, movedTodo],
        notes: movedNotes.length ? [...p.notes, ...movedNotes] : p.notes,
        links: movedLinks.length ? [...p.links, ...movedLinks] : p.links,
      })
      return projects === cat.projects ? cat : { ...cat, projects }
    }))
    db(supabase.from('todos').update(moveAttachments
      ? { project_id: toProj, sort_order: sortOrder }
      : { project_id: toProj, sort_order: sortOrder, linked_note_ids: [], linked_link_ids: [] }
    ).eq('id', todoId))
    movedNotes.forEach(n => db(supabase.from('notes').update({ project_id: toProj }).eq('id', n.id)))
    movedLinks.forEach(l => db(supabase.from('links').update({ project_id: toProj }).eq('id', l.id)))
  }, [])

  const moveProjectNote = useCallback((fromCat, fromProj, toCat, toProj, noteId) => {
    if (fromCat === toCat && fromProj === toProj) return
    const note = categoriesRef.current.find(c => c.id === fromCat)?.projects.find(p => p.id === fromProj)?.notes.find(n => n.id === noteId)
    if (!note) return
    const sortOrder = isInboxId(toProj) ? inboxStamp() : (categoriesRef.current.find(c => c.id === toCat)?.projects.find(p => p.id === toProj)?.notes.length || 0)
    const moved = isInboxId(toProj) ? { ...note, sortOrder } : note
    setCategories(prev => prev.map(cat => {
      let projects = cat.projects
      if (cat.id === fromCat) projects = projects.map(p => p.id === fromProj ? { ...p, notes: p.notes.filter(n => n.id !== noteId) } : p)
      if (cat.id === toCat) projects = projects.map(p => p.id === toProj ? { ...p, notes: [...p.notes, moved] } : p)
      return projects === cat.projects ? cat : { ...cat, projects }
    }))
    db(supabase.from('notes').update({ project_id: toProj, sort_order: sortOrder }).eq('id', noteId))
  }, [])

  const moveProjectLink = useCallback((fromCat, fromProj, toCat, toProj, linkId) => {
    if (fromCat === toCat && fromProj === toProj) return
    const link = categoriesRef.current.find(c => c.id === fromCat)?.projects.find(p => p.id === fromProj)?.links.find(l => l.id === linkId)
    if (!link) return
    const sortOrder = isInboxId(toProj) ? inboxStamp() : (categoriesRef.current.find(c => c.id === toCat)?.projects.find(p => p.id === toProj)?.links.length || 0)
    const moved = isInboxId(toProj) ? { ...link, sortOrder } : link
    setCategories(prev => prev.map(cat => {
      let projects = cat.projects
      if (cat.id === fromCat) projects = projects.map(p => p.id === fromProj ? { ...p, links: p.links.filter(l => l.id !== linkId) } : p)
      if (cat.id === toCat) projects = projects.map(p => p.id === toProj ? { ...p, links: [...p.links, moved] } : p)
      return projects === cat.projects ? cat : { ...cat, projects }
    }))
    db(supabase.from('links').update({ project_id: toProj, sort_order: sortOrder }).eq('id', linkId))
  }, [])

  const toggleProjectTodoActivated = useCallback((categoryId, projectId, todoId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    const proj = cat?.projects.find(p => p.id === projectId)
    const todo = proj?.todos.find(t => t.id === todoId)
    if (!todo) return
    const newActivated = !todo.activated
    if (newActivated) fireGalleryPulse(categoryId, todoId)
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, activated: newActivated })
    }))
    db(supabase.from('todos').update({ activated: newActivated }).eq('id', todoId))
  }, [updateProject])

  const toggleProjectNoteActivated = useCallback((categoryId, projectId, noteId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    const proj = cat?.projects.find(p => p.id === projectId)
    const note = proj?.notes.find(n => n.id === noteId)
    if (!note) return
    const newActivated = !note.activated
    if (newActivated) fireGalleryPulse(categoryId, noteId)
    updateProject(categoryId, projectId, proj => ({
      ...proj, notes: proj.notes.map(n => n.id !== noteId ? n : { ...n, activated: newActivated })
    }))
    db(supabase.from('notes').update({ activated: newActivated }).eq('id', noteId))
  }, [updateProject])

  // ---- Archive / retrieve a project note ----
  // Archiving clears the note from its zones: it stops showing on the homescreen
  // (activated → false) and is hidden from the project note list unless "Show Archived".
  const archiveProjectNote = useCallback((categoryId, projectId, noteId) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, notes: proj.notes.map(n => n.id !== noteId ? n : { ...n, archived: true, activated: false })
    }))
    dbw(supabase.from('notes').update({ archived: true, activated: false }).eq('id', noteId), 'archiveNote')
  }, [updateProject])

  const unarchiveProjectNote = useCallback((categoryId, projectId, noteId) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, notes: proj.notes.map(n => n.id !== noteId ? n : { ...n, archived: false })
    }))
    dbw(supabase.from('notes').update({ archived: false }).eq('id', noteId), 'unarchiveNote')
  }, [updateProject])

  // Archive several notes in one project at once (used when completing a todo
  // whose attached notes should be archived alongside it).
  const archiveProjectNotes = useCallback((categoryId, projectId, noteIds) => {
    const ids = (noteIds || []).filter(Boolean)
    if (!ids.length) return
    const idSet = new Set(ids.map(String))
    updateProject(categoryId, projectId, proj => ({
      ...proj, notes: proj.notes.map(n => idSet.has(String(n.id)) ? { ...n, archived: true, activated: false } : n)
    }))
    dbw(supabase.from('notes').update({ archived: true, activated: false }).in('id', ids), 'archiveNotesBatch')
  }, [updateProject])

  // ---- Archive / retrieve a project link ----
  const archiveProjectLink = useCallback((categoryId, projectId, linkId) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, links: proj.links.map(l => l.id !== linkId ? l : { ...l, archived: true, activated: false })
    }))
    dbw(supabase.from('links').update({ archived: true, activated: false }).eq('id', linkId), 'archiveLink')
  }, [updateProject])

  const unarchiveProjectLink = useCallback((categoryId, projectId, linkId) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, links: proj.links.map(l => l.id !== linkId ? l : { ...l, archived: false })
    }))
    dbw(supabase.from('links').update({ archived: false }).eq('id', linkId), 'unarchiveLink')
  }, [updateProject])

  // Modal prompt: "archive this completed todo's attached notes?" The check
  // handlers call promptArchiveAttachments; a single global modal resolves it.
  const [archivePrompt, setArchivePrompt] = useState(null)
  const archivePromptRef = useRef(null)
  useEffect(() => { archivePromptRef.current = archivePrompt }, [archivePrompt])
  const promptArchiveAttachments = useCallback((categoryId, projectId, noteIds) => {
    const ids = (noteIds || []).filter(Boolean)
    if (!ids.length) return
    setArchivePrompt({ categoryId, projectId, noteIds: ids })
  }, [])
  const resolveArchivePrompt = useCallback((confirm) => {
    const p = archivePromptRef.current
    if (p && confirm) archiveProjectNotes(p.categoryId, p.projectId, p.noteIds)
    setArchivePrompt(null)
  }, [archiveProjectNotes])

  // Modal prompt: "Are you sure you want to delete?" for notes, links, project
  // cards and categories. The caller passes a callback that does the actual
  // (animated) delete; it runs only if the user confirms — after the modal has
  // closed, so the page is back before the delete animation plays.
  const [deletePrompt, setDeletePrompt] = useState(null)
  const deletePromptRef = useRef(null)
  useEffect(() => { deletePromptRef.current = deletePrompt }, [deletePrompt])
  // opts: { title, confirmLabel } — lets callers reuse the modal for other
  // destructive actions (e.g. clearing completed items).
  const promptDelete = useCallback((onConfirm, opts = {}) => {
    setDeletePrompt({ onConfirm, ...opts })
  }, [])
  const resolveDeletePrompt = useCallback((confirm) => {
    const p = deletePromptRef.current
    setDeletePrompt(null)
    if (p && confirm && typeof p.onConfirm === 'function') {
      requestAnimationFrame(() => p.onConfirm())
    }
  }, [])

  // Modal prompt: when a list item with attachments moves to another project, ask
  // whether the attachments should move along. The caller passes a resolver that
  // receives true (move them) or false (leave them in the original project).
  const [moveAttachPrompt, setMoveAttachPrompt] = useState(null)
  const moveAttachPromptRef = useRef(null)
  useEffect(() => { moveAttachPromptRef.current = moveAttachPrompt }, [moveAttachPrompt])
  const promptMoveAttachments = useCallback((info, onResolve) => {
    setMoveAttachPrompt({ ...info, onResolve })
  }, [])
  const resolveMoveAttachPrompt = useCallback((confirm) => {
    const p = moveAttachPromptRef.current
    setMoveAttachPrompt(null)
    if (p && typeof p.onResolve === 'function') p.onResolve(confirm)
  }, [])

  // Footer compose request: a project card's "Add ..." button asks the footer to
  // open, preset to that project + content type. App registers the handler so the
  // focus happens synchronously inside the click (needed for the mobile keyboard).
  const composeHandlerRef = useRef(null)
  const registerComposeHandler = useCallback((fn) => { composeHandlerRef.current = fn }, [])
  const requestCompose = useCallback((target) => { composeHandlerRef.current?.(target) }, [])

  const updateProjectLink = useCallback((categoryId, projectId, linkId, title, url) => {
    const finalUrl = (url || '').trim()
    const finalTitle = (title && title.trim()) || finalUrl
    updateProject(categoryId, projectId, proj => ({
      ...proj, links: proj.links.map(l => l.id !== linkId ? l : { ...l, title: finalTitle, url: finalUrl })
    }))
    db(supabase.from('links').update({ title: finalTitle, url: finalUrl }).eq('id', linkId))
  }, [updateProject])

  const toggleProjectLinkActivated = useCallback((categoryId, projectId, linkId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    const proj = cat?.projects.find(p => p.id === projectId)
    const link = proj?.links.find(l => l.id === linkId)
    if (!link) return
    const newActivated = !link.activated
    if (newActivated) fireGalleryPulse(categoryId, linkId)
    updateProject(categoryId, projectId, proj => ({
      ...proj, links: proj.links.map(l => l.id !== linkId ? l : { ...l, activated: newActivated })
    }))
    db(supabase.from('links').update({ activated: newActivated }).eq('id', linkId))
  }, [updateProject])

  // ---- Scheduled activation: set a date (or pass null to clear) ----
  // `recurrence` is optional: omit it to leave the item's repeat setting alone,
  // pass 'never'/'weekly'/'monthly'/'yearly' to set it. Clearing the schedule
  // (dateStr = null) also ends the series.
  const setProjectTodoScheduled = useCallback((categoryId, projectId, todoId, dateStr, recurrence) => {
    const setsRecur = recurrence !== undefined || !dateStr
    const recur = !dateStr ? null : (isRecurring(recurrence) ? recurrence : null)
    const patch = { scheduledDate: dateStr, ...(dateStr ? { activated: false } : {}) }
    if (setsRecur) { patch.recurrence = recur; patch.recurAnchor = recur ? dateStr : null }
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.map(t => t.id !== todoId ? t : { ...t, ...patch })
    }))
    dbw(supabase.from('todos').update({
      scheduled_date: dateStr,
      ...(dateStr ? { activated: false } : {}),
      ...(setsRecur ? { recurrence: recur, recur_anchor: recur ? dateStr : null } : {}),
    }).eq('id', todoId), 'scheduleTodo')
  }, [updateProject])

  const setProjectNoteScheduled = useCallback((categoryId, projectId, noteId, dateStr) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, notes: proj.notes.map(n => n.id !== noteId ? n : { ...n, scheduledDate: dateStr, activated: dateStr ? false : n.activated })
    }))
    dbw(supabase.from('notes').update({ scheduled_date: dateStr, ...(dateStr ? { activated: false } : {}) }).eq('id', noteId), 'scheduleNote')
  }, [updateProject])

  const setProjectLinkScheduled = useCallback((categoryId, projectId, linkId, dateStr) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, links: proj.links.map(l => l.id !== linkId ? l : { ...l, scheduledDate: dateStr, activated: dateStr ? false : l.activated })
    }))
    dbw(supabase.from('links').update({ scheduled_date: dateStr, ...(dateStr ? { activated: false } : {}) }).eq('id', linkId), 'scheduleLink')
  }, [updateProject])

  const deleteProjectTodo = useCallback((categoryId, projectId, todoId) => {
    updateProject(categoryId, projectId, proj => ({
      ...proj, todos: proj.todos.filter(t => t.id !== todoId)
    }))
    db(supabase.from('todos').delete().eq('id', todoId))
  }, [updateProject])

  const deleteProjectNote = useCallback((categoryId, projectId, noteId) => {
    const sid = String(noteId)
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    const affected = (proj?.todos || []).filter(t => (t.linkedNoteIds || []).map(String).includes(sid))
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      notes: proj.notes.filter(n => n.id !== noteId),
      todos: proj.todos.map(t => (t.linkedNoteIds || []).map(String).includes(sid)
        ? { ...t, linkedNoteIds: (t.linkedNoteIds || []).filter(id => String(id) !== sid) }
        : t)
    }))
    db(supabase.from('notes').delete().eq('id', noteId))
    affected.forEach(t => {
      const newIds = (t.linkedNoteIds || []).filter(id => String(id) !== sid)
      dbw(supabase.from('todos').update({ linked_note_ids: newIds }).eq('id', t.id), 'deleteNote-detach')
    })
  }, [updateProject])

  const deleteProjectLink = useCallback((categoryId, projectId, linkId) => {
    const sid = String(linkId)
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    const affected = (proj?.todos || []).filter(t => (t.linkedLinkIds || []).map(String).includes(sid))
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      links: proj.links.filter(l => l.id !== linkId),
      todos: proj.todos.map(t => (t.linkedLinkIds || []).map(String).includes(sid)
        ? { ...t, linkedLinkIds: (t.linkedLinkIds || []).filter(id => String(id) !== sid) }
        : t)
    }))
    db(supabase.from('links').delete().eq('id', linkId))
    affected.forEach(t => {
      const newIds = (t.linkedLinkIds || []).filter(id => String(id) !== sid)
      dbw(supabase.from('todos').update({ linked_link_ids: newIds }).eq('id', t.id), 'deleteLink-detach')
    })
  }, [updateProject])

  const reorderProjectTodos = useCallback((categoryId, projectId, newOrder) => {
    updateProject(categoryId, projectId, proj => ({ ...proj, todos: newOrder }))
    newOrder.forEach((t, i) => db(supabase.from('todos').update({ sort_order: i }).eq('id', t.id)))
  }, [updateProject])

  const reorderProjectNotes = useCallback((categoryId, projectId, newOrder) => {
    updateProject(categoryId, projectId, proj => ({ ...proj, notes: newOrder }))
    newOrder.forEach((n, i) => db(supabase.from('notes').update({ sort_order: i }).eq('id', n.id)))
  }, [updateProject])

  const reorderProjectLinks = useCallback((categoryId, projectId, newOrder) => {
    updateProject(categoryId, projectId, proj => ({ ...proj, links: newOrder }))
    newOrder.forEach((l, i) => db(supabase.from('links').update({ sort_order: i }).eq('id', l.id)))
  }, [updateProject])

  // ---- Cross-project home-screen ordering ----
  // newOrder is the full reordered list of activated items shown in a home card
  // (across every category/project). We stamp each item's home_sort_order by its
  // index so the intermixed order survives reload. Local state is updated in place
  // so the aggregated home cards (sorted by homeSortOrder) re-flow immediately.
  const reorderHomeTodos = useCallback((newOrder) => {
    const orderMap = new Map(newOrder.map((t, i) => [t.id, i]))
    setCategories(prev => prev.map(cat => ({
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        todos: proj.todos.map(t => orderMap.has(t.id) ? { ...t, homeSortOrder: orderMap.get(t.id) } : t)
      }))
    })))
    newOrder.forEach((t, i) => db(supabase.from('todos').update({ home_sort_order: i }).eq('id', t.id)))
  }, [])

  const reorderHomeNotes = useCallback((newOrder) => {
    const orderMap = new Map(newOrder.map((n, i) => [n.id, i]))
    setCategories(prev => prev.map(cat => ({
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        notes: proj.notes.map(n => orderMap.has(n.id) ? { ...n, homeSortOrder: orderMap.get(n.id) } : n)
      }))
    })))
    newOrder.forEach((n, i) => db(supabase.from('notes').update({ home_sort_order: i }).eq('id', n.id)))
  }, [])

  const reorderHomeLinks = useCallback((newOrder) => {
    const orderMap = new Map(newOrder.map((l, i) => [l.id, i]))
    setCategories(prev => prev.map(cat => ({
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        links: proj.links.map(l => orderMap.has(l.id) ? { ...l, homeSortOrder: orderMap.get(l.id) } : l)
      }))
    })))
    newOrder.forEach((l, i) => db(supabase.from('links').update({ home_sort_order: i }).eq('id', l.id)))
  }, [])

  // ---- Collapsed-category ordering (cat_sort_order) ----
  // newOrder is the full reordered aggregate of a category's items (across projects).
  // We stamp each item's cat_sort_order by index so the intermixed order survives reload
  // and a drag can freely mix items from different projects within its activation group.
  const reorderCategoryTodos = useCallback((categoryId, newOrder) => {
    const orderMap = new Map(newOrder.map((t, i) => [String(t.id), i]))
    setCategories(prev => prev.map(cat => cat.id !== categoryId ? cat : {
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        todos: proj.todos.map(t => orderMap.has(String(t.id)) ? { ...t, catSortOrder: orderMap.get(String(t.id)) } : t)
      }))
    }))
    newOrder.forEach((t, i) => db(supabase.from('todos').update({ cat_sort_order: i }).eq('id', t.id)))
  }, [])

  const reorderCategoryNotes = useCallback((categoryId, newOrder) => {
    const orderMap = new Map(newOrder.map((n, i) => [String(n.id), i]))
    setCategories(prev => prev.map(cat => cat.id !== categoryId ? cat : {
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        notes: proj.notes.map(n => orderMap.has(String(n.id)) ? { ...n, catSortOrder: orderMap.get(String(n.id)) } : n)
      }))
    }))
    newOrder.forEach((n, i) => db(supabase.from('notes').update({ cat_sort_order: i }).eq('id', n.id)))
  }, [])

  const reorderCategoryLinks = useCallback((categoryId, newOrder) => {
    const orderMap = new Map(newOrder.map((l, i) => [String(l.id), i]))
    setCategories(prev => prev.map(cat => cat.id !== categoryId ? cat : {
      ...cat,
      projects: cat.projects.map(proj => ({
        ...proj,
        links: proj.links.map(l => orderMap.has(String(l.id)) ? { ...l, catSortOrder: orderMap.get(String(l.id)) } : l)
      }))
    }))
    newOrder.forEach((l, i) => db(supabase.from('links').update({ cat_sort_order: i }).eq('id', l.id)))
  }, [])

  const reorderProjects = useCallback((categoryId, newOrder) => {
    setCategories(prev => prev.map(cat =>
      cat.id !== categoryId ? cat : { ...cat, projects: newOrder }
    ))
    newOrder.forEach((p, i) => db(supabase.from('projects').update({ sort_order: i }).eq('id', p.id)))
  }, [])

  // ---- Pinned canvases ----
  // A pinned canvas is mirrored at the top of the Gallery page. pin_order keeps
  // the pinned section in the order the user arranged it there.
  const toggleProjectPinned = useCallback((categoryId, projectId) => {
    const proj = categoriesRef.current.find(c => c.id === categoryId)?.projects.find(p => p.id === projectId)
    if (!proj) return
    const next = !proj.pinned
    // A newly pinned canvas goes to the top of the pinned section
    const minOrder = categoriesRef.current.reduce((min, c) => c.projects.reduce(
      (m, p) => (p.pinned && p.pinOrder != null && p.pinOrder < m ? p.pinOrder : m), min), 0)
    const pinOrder = next ? minOrder - 1 : null
    setCategories(prev => prev.map(c => c.id !== categoryId ? c : {
      ...c, projects: c.projects.map(p => p.id !== projectId ? p : { ...p, pinned: next, pinOrder })
    }))
    dbw(supabase.from('projects').update({ pinned: next, pin_order: pinOrder }).eq('id', projectId), 'togglePin')
  }, [])

  // newOrder: the pinned projects as { categoryId, projectId }, in their new order
  const reorderPinnedProjects = useCallback((newOrder) => {
    const rank = new Map(newOrder.map((p, i) => [String(p.projectId), i]))
    setCategories(prev => prev.map(c => ({
      ...c,
      projects: c.projects.map(p => (rank.has(String(p.id)) ? { ...p, pinOrder: rank.get(String(p.id)) } : p)),
    })))
    newOrder.forEach((p, i) => db(supabase.from('projects').update({ pin_order: i }).eq('id', p.projectId)))
  }, [])

  // ---- Inbox ----
  const inboxIds = useMemo(() => (user ? { categoryId: `inbox-${user.id}`, projectId: `inbox-${user.id}` } : null), [user])
  // Make sure the Inbox's Easel and canvas exist — locally straight away, and
  // in the database the first time it's used. The writes go one after another
  // (the canvas needs its Easel, an item needs its canvas): fired together, the
  // canvas could land before its Easel and be refused, and every item after it
  // with it. Returns a promise that settles once they're in.
  const inboxReadyRef = useRef(null)
  const ensureInbox = useCallback(() => {
    if (!inboxIds) return Promise.resolve()
    const { categoryId, projectId } = inboxIds
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    const hasProj = !!cat?.projects.some(p => p.id === projectId)
    if (!hasProj) {
      const proj = { id: projectId, name: 'Inbox', archived: false, pinned: false, pinOrder: null, todos: [], notes: [], links: [] }
      setCategories(prev => {
        const c = prev.find(x => x.id === categoryId)
        if (!c) return [...prev, { id: categoryId, name: 'Inbox', sendToHomescreen: false, showGalleryCanvas: false, archived: false, projects: [proj] }]
        if (c.projects.some(p => p.id === projectId)) return prev
        return prev.map(x => x.id === categoryId ? { ...x, projects: [...x.projects, proj] } : x)
      })
      categoriesRef.current = cat
        ? categoriesRef.current.map(x => x.id === categoryId ? { ...x, projects: [...x.projects, proj] } : x)
        : [...categoriesRef.current, { id: categoryId, name: 'Inbox', projects: [proj] }]
    }
    // Already in the database (it came back from a load), or already on its way
    if (inboxReadyRef.current) return inboxReadyRef.current
    if (hasProj && freshLoadedRef.current) { inboxReadyRef.current = Promise.resolve(); return inboxReadyRef.current }
    // (Rows that are already there come back as duplicates — harmless.)
    inboxReadyRef.current = (async () => {
      await send(supabase.from('categories').insert({ id: categoryId, user_id: user.id, name: 'Inbox', sort_order: -1, send_to_homescreen: false }), 'insert inbox easel')
      await send(supabase.from('projects').insert({ id: projectId, user_id: user.id, category_id: categoryId, name: 'Inbox', sort_order: 0 }), 'insert inbox canvas')
    })()
    return inboxReadyRef.current
  }, [inboxIds, user])

  // Add a list item / note / link to the Inbox: it goes in at the top
  // (activated / scheduledDate are kept for when it's filed into a canvas)
  const addInboxItem = useCallback((type, text, url, opts = {}, onCreated) => {
    if (!inboxIds) return null
    const scheduledDate = opts.scheduledDate || null
    const activated = !!opts.activated && !scheduledDate
    const { categoryId, projectId } = inboxIds
    const tempId = Date.now()
    const sortOrder = inboxStamp()
    const table = type === 'list' ? 'todos' : type === 'note' ? 'notes' : 'links'
    const key = table
    let item, row
    if (type === 'list') {
      item = { id: tempId, text, checked: false, activated, scheduledDate, sortOrder, linkedNoteIds: [], linkedLinkIds: [] }
      row = { user_id: user.id, project_id: projectId, text, checked: false, activated, scheduled_date: scheduledDate, sort_order: sortOrder }
    } else if (type === 'note') {
      item = { id: tempId, text, activated, scheduledDate, sortOrder, editorHTML: null }
      row = { user_id: user.id, project_id: projectId, text, activated, scheduled_date: scheduledDate, editor_html: null, sort_order: sortOrder }
      tempNoteIdsRef.current.add(tempId)
    } else {
      const finalTitle = (text && text.trim()) || url
      item = { id: tempId, url, title: finalTitle, activated, scheduledDate, sortOrder }
      row = { user_id: user.id, project_id: projectId, url, title: finalTitle, activated, scheduled_date: scheduledDate, sort_order: sortOrder }
    }
    const ready = ensureInbox()
    updateProject(categoryId, projectId, proj => ({ ...proj, [key]: [item, ...proj[key]] }))
    ready.then(() => send(supabase.from(table).insert(row).select().single(), `insert ${table}`)).then(({ data }) => {
      if (data) updateProject(categoryId, projectId, proj => ({
        ...proj,
        [key]: proj[key].map(x => x.id === tempId ? { ...x, id: data.id, createdAt: data.created_at ?? null } : x),
      }))
      if (data && type === 'note') { flushPendingNoteSave(tempId, data.id); followNoteIdSwap(tempId, data.id) }
      if (data && onCreated) onCreated(data.id)
    })
    return tempId
  }, [inboxIds, ensureInbox, user, updateProject, flushPendingNoteSave, followNoteIdSwap])

  // Moving something into the Inbox: make sure it's there first
  // (the move's database write has to wait until the Inbox's canvas is there)
  const moveIntoInbox = useCallback((fn) => (fromCat, fromProj, toCat, toProj, ...rest) => {
    if (!isInboxId(toCat)) return fn(fromCat, fromProj, toCat, toProj, ...rest)
    const ready = ensureInbox()
    ready.then(() => fn(fromCat, fromProj, toCat, toProj, ...rest))
  }, [ensureInbox])

  // ---- Categories ----
  const addCategory = useCallback((name) => {
    const id = `cat-${Date.now()}`
    const sortOrder = categoriesRef.current.length
    setCategories(prev => [...prev, { id, name, sendToHomescreen: true, showGalleryCanvas: true, projects: [] }])
    db(supabase.from('categories').insert({ id, user_id: user.id, name, sort_order: sortOrder }))
    return id
  }, [user])

  const renameCategory = useCallback((id, newName) => {
    setCategories(prev => prev.map(cat => cat.id !== id ? cat : { ...cat, name: newName }))
    db(supabase.from('categories').update({ name: newName }).eq('id', id))
  }, [])

  const toggleCategoryHomescreen = useCallback((id) => {
    const cat = categoriesRef.current.find(c => c.id === id)
    if (!cat) return
    const newVal = !(cat.sendToHomescreen !== false)
    setCategories(prev => prev.map(c => c.id !== id ? c : { ...c, sendToHomescreen: newVal }))
    dbw(supabase.from('categories').update({ send_to_homescreen: newVal }).eq('id', id), 'toggleHomescreen')
  }, [])

  // Show / hide the Easel's own Gallery canvas (only reachable while the Easel
  // is hidden from the Gallery).
  const toggleCategoryGalleryCanvas = useCallback((id) => {
    const cat = categoriesRef.current.find(c => c.id === id)
    if (!cat) return
    const newVal = !(cat.showGalleryCanvas !== false)
    setCategories(prev => prev.map(c => c.id !== id ? c : { ...c, showGalleryCanvas: newVal }))
    dbw(supabase.from('categories').update({ show_gallery_canvas: newVal }).eq('id', id), 'toggleGalleryCanvas')
  }, [])

  // The Easel's icon, picked in Settings (null goes back to the one its name picks)
  const setCategoryIcon = useCallback((id, icon) => {
    setCategories(prev => prev.map(c => c.id !== id ? c : { ...c, icon: icon || null }))
    dbw(supabase.from('categories').update({ icon: icon || null }).eq('id', id), 'setCategoryIcon')
  }, [])

  const deleteCategory = useCallback(async (id) => {
    const cat = categoriesRef.current.find(c => c.id === id)
    setCategories(prev => prev.filter(c => c.id !== id))
    if (cat) {
      for (const proj of cat.projects) {
        await supabase.from('todos').delete().eq('project_id', proj.id)
        await supabase.from('notes').delete().eq('project_id', proj.id)
        await supabase.from('links').delete().eq('project_id', proj.id)
        await supabase.from('projects').delete().eq('id', proj.id)
      }
    }
    await supabase.from('categories').delete().eq('id', id)
  }, [])

  // Archiving an easel hides it everywhere except the Settings Tabs card.
  const archiveCategory = useCallback((id) => {
    setCategories(prev => prev.map(c => c.id !== id ? c : { ...c, archived: true }))
    db(supabase.from('categories').update({ archived: true }).eq('id', id))
  }, [])

  const unarchiveCategory = useCallback((id) => {
    setCategories(prev => prev.map(c => c.id !== id ? c : { ...c, archived: false }))
    db(supabase.from('categories').update({ archived: false }).eq('id', id))
  }, [])

  // Resolve a link's own preview image (og:image) via the edge function, once.
  // image_fetched_at is stamped either way so pages without one aren't retried
  // on every load.
  const linkImageInFlight = useRef(new Set())
  // Links looked up before the site's own favicon was recorded get one more look
  const LINK_RECHECK_BEFORE = '2026-11-06T12:00:00.000Z'
  const ensureLinkImage = useCallback(async (categoryId, projectId, link) => {
    // Links looked up before share links were walked through to the real page
    // (and the destination's favicon recorded) get one more look
    const recheck = link && !link.faviconUrl && link.imageFetchedAt && link.imageFetchedAt < LINK_RECHECK_BEFORE
    if (!link || (link.imageFetchedAt && !recheck) || linkImageInFlight.current.has(link.id)) return
    linkImageInFlight.current.add(link.id)
    let image = null
    let siteName = null
    let isIcon = false            // the image is the site's logo, not a page photo
    let imageBg = null            // colour to sit behind that logo
    let cornerDark = false        // is the badge's patch of the image dark?
    let faviconUrl = null         // the destination site's own small icon
    let answered = false          // did the function actually respond?
    try {
      const res = await fetch(
        `${functionsUrl}/link-preview?url=${encodeURIComponent(link.url)}`,
        { headers: { apikey: functionsKey } },
      )
      if (res.ok) {
        const data = await res.json()
        answered = true
        if (data && typeof data.image === 'string') image = data.image
        if (data && typeof data.siteName === 'string') siteName = data.siteName
        if (data && data.isIcon === true) isIcon = true
        if (data && typeof data.imageBg === 'string') imageBg = data.imageBg
        if (data && data.cornerDark === true) cornerDark = true
        if (data && typeof data.favicon === 'string') faviconUrl = data.favicon
      } else {
        console.warn('[link-preview] HTTP', res.status)
      }
    } catch (err) {
      console.warn('[link-preview] request failed', err)
    }

    // Only mark it checked when we got a real answer. Stamping on failure would
    // permanently write off links looked at before the function was deployed.
    if (!answered) {
      linkImageInFlight.current.delete(link.id)
      return
    }

    const stamp = new Date().toISOString()
    updateProject(categoryId, projectId, proj => ({
      ...proj,
      links: proj.links.map(l => l.id !== link.id ? l : { ...l, imageUrl: image, siteName, imageFetchedAt: stamp, imageIsIcon: isIcon, imageBg, imageCornerDark: cornerDark, faviconUrl }),
    }))
    db(supabase.from('links').update({
      image_url: image, site_name: siteName, image_fetched_at: stamp,
      image_is_icon: isIcon, image_bg: imageBg, image_corner_dark: cornerDark,
    }).eq('id', link.id))
    // Its own write, so a database without the column yet doesn't lose the rest
    if (faviconUrl) db(supabase.from('links').update({ favicon_url: faviconUrl }).eq('id', link.id))
  }, [])

  const reorderCategories = useCallback((newOrder) => {
    // The Inbox isn't among the Easels being reordered — keep it
    setCategories(prev => [...newOrder, ...prev.filter(c => isInboxId(c.id) && !newOrder.some(n => n.id === c.id))])
    newOrder.forEach((cat, i) => db(supabase.from('categories').update({ sort_order: i }).eq('id', cat.id)))
  }, [])

  const renameProject = useCallback((categoryId, projectId, newName) => {
    setCategories(prev => prev.map(cat =>
      cat.id !== categoryId ? cat : {
        ...cat,
        projects: cat.projects.map(proj =>
          proj.id !== projectId ? proj : { ...proj, name: newName }
        )
      }
    ))
    db(supabase.from('projects').update({ name: newName }).eq('id', projectId))
  }, [])

  // Move a canvas to another category page. Mirrors renameProject: local state
  // first, then persist the new category_id (and a sort_order at the end of the
  // destination list).
  const moveProject = useCallback((fromCategoryId, projectId, toCategoryId) => {
    if (fromCategoryId === toCategoryId) return
    const from = categoriesRef.current.find(c => c.id === fromCategoryId)
    const proj = from?.projects.find(p => p.id === projectId)
    if (!proj) return
    const sortOrder = categoriesRef.current.find(c => c.id === toCategoryId)?.projects.length || 0
    setCategories(prev => prev.map(cat => {
      if (cat.id === fromCategoryId) return { ...cat, projects: cat.projects.filter(p => p.id !== projectId) }
      if (cat.id === toCategoryId) return { ...cat, projects: [...cat.projects, proj] }
      return cat
    }))
    db(supabase.from('projects').update({ category_id: toCategoryId, sort_order: sortOrder }).eq('id', projectId))
  }, [])

  // Archive a project (canvas): flag it archived and move it to the bottom of the
  // category's project array so it sits beneath the active stack. Read-only is
  // handled in the UI; its items are also hidden from the homescreen/collapsed cards.
  const archiveProject = useCallback((categoryId, projectId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    if (!cat) return
    const proj = cat.projects.find(p => p.id === projectId)
    if (!proj) return
    const rest = cat.projects.filter(p => p.id !== projectId)
    const newProjects = [...rest, { ...proj, archived: true }]
    setCategories(prev => prev.map(c => c.id !== categoryId ? c : { ...c, projects: newProjects }))
    dbw(supabase.from('projects').update({ archived: true }).eq('id', projectId), 'archiveProject')
    newProjects.forEach((p, i) => db(supabase.from('projects').update({ sort_order: i }).eq('id', p.id)))
  }, [])

  // Unarchive: clear the flag and place it at the bottom of the ACTIVE stack
  // (after the last non-archived project, before any archived ones).
  const unarchiveProject = useCallback((categoryId, projectId) => {
    const cat = categoriesRef.current.find(c => c.id === categoryId)
    if (!cat) return
    const proj = cat.projects.find(p => p.id === projectId)
    if (!proj) return
    const rest = cat.projects.filter(p => p.id !== projectId)
    let lastActiveIdx = -1
    rest.forEach((p, i) => { if (!p.archived) lastActiveIdx = i })
    const newProjects = [...rest.slice(0, lastActiveIdx + 1), { ...proj, archived: false }, ...rest.slice(lastActiveIdx + 1)]
    setCategories(prev => prev.map(c => c.id !== categoryId ? c : { ...c, projects: newProjects }))
    dbw(supabase.from('projects').update({ archived: false }).eq('id', projectId), 'unarchiveProject')
    newProjects.forEach((p, i) => db(supabase.from('projects').update({ sort_order: i }).eq('id', p.id)))
  }, [])

  const deleteProject = useCallback(async (categoryId, projectId) => {
    setCategories(prev => prev.map(cat =>
      cat.id !== categoryId ? cat : {
        ...cat,
        projects: cat.projects.filter(proj => proj.id !== projectId)
      }
    ))
    await supabase.from('todos').delete().eq('project_id', projectId)
    await supabase.from('notes').delete().eq('project_id', projectId)
    await supabase.from('links').delete().eq('project_id', projectId)
    await supabase.from('projects').delete().eq('id', projectId)
  }, [])

  // Active only — archived easels are hidden from every list in the app, and
  // the Inbox is never one of the Easels.
  const visibleCategories = useMemo(() => categories.filter(c => !c.archived && !isInboxId(c.id)), [categories])
  const inbox = useMemo(() => {
    const cat = inboxIds && categories.find(c => c.id === inboxIds.categoryId)
    return cat?.projects.find(p => p.id === inboxIds.projectId) || null
  }, [categories, inboxIds])
  const moveTodoAny = useMemo(() => moveIntoInbox(moveProjectTodo), [moveIntoInbox, moveProjectTodo])
  const moveNoteAny = useMemo(() => moveIntoInbox(moveProjectNote), [moveIntoInbox, moveProjectNote])
  const moveLinkAny = useMemo(() => moveIntoInbox(moveProjectLink), [moveIntoInbox, moveProjectLink])

  return (
    <AppContext.Provider value={{
      // Active only — archived easels are hidden from every list in the app.
      categories: visibleCategories,
      allCategories: categories.filter(c => !isInboxId(c.id)),
      archivedCategories: categories.filter(c => c.archived && !isInboxId(c.id)),
      // The Inbox canvas (null until something has been put in it) and its ids
      inbox,
      inboxIds,
      isInboxId,
      addInboxItem,
      archiveCategory,
      unarchiveCategory,
      activeTodos,
      activeNotes,
      loading,
      openDetail,
      setOpenDetail,
      pinnedDetail,
      pinLocked,
      setPinLocked,
      lockDetail,
      unpinDetail,
      autoEditNoteId,
      setAutoEditNoteId,
      refresh: loadAll,
      addCategory,
      renameCategory,
      deleteCategory,
      reorderCategories,
      toggleCategoryHomescreen,
      toggleCategoryGalleryCanvas,
      setCategoryIcon,
      addProject,
      addActiveTodo,
      addActiveNote,
      toggleActiveTodo,
      deleteActiveTodo,
      deleteActiveNote,
      updateActiveNote,
      reorderActiveTodos,
      reorderActiveNotes,
      addProjectTodo,
      addProjectNote,
      addProjectLink,
      toggleProjectTodo,
      updateProjectNote,
      updateProjectTodoText,
      updateProjectTodoComment,
      attachNoteToTodo,
      detachNoteFromTodo,
      attachLinkToTodo,
      detachLinkFromTodo,
      addTodoNote,
      addTodoLink,
      reorderTodoNotes,
      reorderTodoLinks,
      ensureLinkImage,
      moveProject,
      moveProjectTodo: moveTodoAny,
      moveProjectNote: moveNoteAny,
      moveProjectLink: moveLinkAny,
      toggleProjectTodoActivated,
      toggleProjectNoteActivated,
      archiveProjectNote,
      unarchiveProjectNote,
      archiveProjectNotes,
      archiveProjectLink,
      unarchiveProjectLink,
      archivePrompt,
      promptArchiveAttachments,
      resolveArchivePrompt,
      deletePrompt,
      promptDelete,
      resolveDeletePrompt,
      moveAttachPrompt,
      promptMoveAttachments,
      resolveMoveAttachPrompt,
      registerComposeHandler,
      requestCompose,
      toggleProjectLinkActivated,
      updateProjectLink,
      setProjectTodoScheduled,
      setProjectNoteScheduled,
      setProjectLinkScheduled,
      deleteProjectTodo,
      deleteProjectNote,
      deleteProjectLink,
      reorderProjectTodos,
      reorderProjectNotes,
      reorderProjectLinks,
      reorderHomeTodos,
      reorderHomeNotes,
      reorderHomeLinks,
      reorderCategoryTodos,
      reorderCategoryNotes,
      reorderCategoryLinks,
      reorderProjects,
      toggleProjectPinned,
      reorderPinnedProjects,
      renameProject,
      archiveProject,
      unarchiveProject,
      deleteProject,
    }}>
      {children}
    </AppContext.Provider>
  )
}

export function useAppContext() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useAppContext must be used within AppProvider')
  return ctx
}
