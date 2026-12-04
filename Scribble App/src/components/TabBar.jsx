import { useRef, useLayoutEffect } from 'react'
import { EaselNameIcon, easelIconKey } from '../easelIcons.jsx'
import { useAppContext } from '../context/AppContext.jsx'
import { ACCENT_COLORS, getCategoryAccent, getHomeAccent } from '../theme.js'

export default function TabBar({ activeTab, onSelectTab, inputFocused, onTabsScroll, pulse = '', pulseVars }) {
  const { categories, reorderCategories } = useAppContext()
  const tabsScrollRef = useRef(null)
  const onTabPointerDown = useSidebarDragReorder(tabsScrollRef, categories, reorderCategories)

  return (
    <div className={`tab-bar${inputFocused ? ' hidden' : ''}${activeTab === 'star' ? ' star-active' : ''}${activeTab === 'menu' ? ' menu-active' : ''}`}>
      {/* Home + categories live in one scrollable, bottom-anchored container */}
      <div className="tab-scroll">
        <button
          className={`icon-tab tab-home${activeTab === 'star' ? ' selected' : ''}${pulse ? ` pulse-active pulse-${pulse}` : ''}`}
          style={{ '--tab-light': getHomeAccent().light, ...(pulseVars || {}) }}
          onClick={() => {
            // Always send the category list back to the top, whatever was selected
            tabsScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
            onSelectTab('star')
          }}
        >
          {/* Own layer for the orbiting inner glow: the button element itself is
              already driving the pulse sequence animation, and `animation` is a
              single property. */}
          <span className="tab-glow" aria-hidden="true" />
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <polyline className="museum" points="3,6.8 10,2.6 17,6.8" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            <line className="museum" x1="5" y1="7.6" x2="5" y2="14" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            <line className="museum" x1="8.33" y1="7.6" x2="8.33" y2="14" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            <line className="museum" x1="11.67" y1="7.6" x2="11.67" y2="14" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            <line className="museum" x1="15" y1="7.6" x2="15" y2="14" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            <line className="museum" x1="3.5" y1="14" x2="16.5" y2="14" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            <line className="museum" x1="3" y1="17" x2="17" y2="17" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
          </svg>
        </button>

        <div className="tabs-scroll" onScroll={onTabsScroll} ref={tabsScrollRef}>
          {/* One easel, carried by the sliding indicator so it travels with the
              box instead of cross-fading per tab. Colours come from the page
              accent vars, so they change exactly when the box does. */}
          <div className="tab-indicator" id="tabIndicator">
            {/* The selected Easel's own icon (picked from its name), or the easel glyph */}
            {(() => {
              const cat = categories.find(c => c.id === activeTab)
              const name = cat?.name
              return easelIconKey(name, cat?.icon)
                ? <EaselNameIcon name={name} icon={cat?.icon} color="var(--accent-dark)" className="tab-indicator-easel"/>
                : (
            <svg className="tab-indicator-easel" width="18" height="18" viewBox="0 0 20 20" fill="none">
              <rect x="3.5" y="2.5" width="13" height="9.5" style={{ fill: 'var(--accent-base)', fillOpacity: 0.16 }} stroke="var(--accent-dark)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              <line x1="10" y1="12" x2="10" y2="17.5" stroke="var(--accent-dark)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
              <line x1="6" y1="12" x2="3.5" y2="17.5" stroke="var(--accent-dark)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
              <line x1="14" y1="12" x2="16.5" y2="17.5" stroke="var(--accent-dark)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            </svg>
                )
            })()}
          </div>
          {categories.map((cat, idx) => {
            const acc = getCategoryAccent(idx)
            return (
              <button
                key={cat.id}
                className={`text-tab${activeTab === cat.id ? ' selected' : ''}`}
                style={{ '--tab-light': acc.light }}
                data-cat-id={cat.id}
                onPointerDown={e => onTabPointerDown(e, cat.id)}
                onClick={() => onSelectTab(cat.id)}
              >
                <span className="tab-label">{cat.name}</span>
              </button>
            )
          })}
        </div>
      </div>

      <button
        className={`icon-tab tab-pages${activeTab === 'menu' ? ' selected' : ''}`}
        style={{ '--tab-light': getHomeAccent().light }}
        onClick={() => {
          tabsScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
          onSelectTab('menu')
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="3.2" style={{ stroke: '#242424' }} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <path
            d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008.6 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 8.6a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"
            style={{ stroke: '#242424' }} strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
          />
        </svg>
      </button>
    </div>
  )
}

// Desktop sidebar: drag an Easel up or down with the mouse to reorder. The new
// order is the same one Settings and the dots line use, so they follow.
// Mouse only, and only when the list is vertical (the phone tab bar keeps its
// tap-and-swipe behaviour).
function useSidebarDragReorder(scrollRef, categories, reorder) {
  const flipRef = useRef(null)

  // After the reorder lands, slide each tab from where it was let go to its
  // new place
  useLayoutEffect(() => {
    const from = flipRef.current
    if (!from) return
    flipRef.current = null
    const tabs = [...(scrollRef.current?.querySelectorAll('.text-tab[data-cat-id]') || [])]
    const moving = tabs.map(el => ({ el, dy: (from[el.dataset.catId] ?? 0) - el.getBoundingClientRect().top }))
      .filter(m => Math.abs(m.dy) > 0.5)
    moving.forEach(({ el, dy }) => { el.style.transition = 'none'; el.style.transform = `translateY(${dy}px)` })
    if (!moving.length) return
    document.body.offsetHeight
    requestAnimationFrame(() => {
      moving.forEach(({ el }) => { el.style.transition = 'transform 220ms ease'; el.style.transform = '' })
      setTimeout(() => moving.forEach(({ el }) => { el.style.transition = '' }), 240)
    })
  }, [categories])

  return (e, catId) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const scroller = scrollRef.current
    if (!scroller) return
    const tabs = [...scroller.querySelectorAll('.text-tab[data-cat-id]')]
    if (tabs.length < 2) return
    // Vertical list (desktop sidebar) only
    if (tabs[1].getBoundingClientRect().top - tabs[0].getBoundingClientRect().top < 4) return
    const startY = e.clientY
    let drag = null

    const begin = () => {
      const rects = tabs.map(t => t.getBoundingClientRect())
      const from = tabs.findIndex(t => t.dataset.catId === catId)
      if (from < 0) return null
      const el = tabs[from]
      const pitch = rects.length > 1 ? (rects[rects.length - 1].top - rects[0].top) / (rects.length - 1) : rects[0].height
      const indicator = el.classList.contains('selected') ? document.getElementById('tabIndicator') : null
      el.classList.add('tab-drag-lift')
      scroller.classList.add('tab-dragging')
      tabs.forEach((t, i) => { if (i !== from) t.style.transition = 'transform 180ms ease' })
      if (indicator) indicator.style.transition = 'none'
      return { el, from, to: from, rects, pitch, indicator }
    }

    const onMove = (ev) => {
      const dy = ev.clientY - startY
      if (!drag) {
        if (Math.abs(dy) < 5) return
        drag = begin()
        if (!drag) { end(); return }
      }
      ev.preventDefault()
      const { rects, from, el, pitch, indicator } = drag
      // Keep the dragged tab within the list
      const minDy = rects[0].top - rects[from].top
      const maxDy = rects[rects.length - 1].top - rects[from].top
      const d = Math.max(minDy, Math.min(maxDy, dy))
      el.style.transform = `translateY(${d}px)`
      if (indicator) indicator.style.transform = `translateY(${d}px)`
      const centre = rects[from].top + rects[from].height / 2 + d
      let to = from
      rects.forEach((r, i) => {
        if (i < from && centre <= r.top + r.height / 2 + 1) to = Math.min(to, i)
        if (i > from && centre >= r.top + r.height / 2 - 1) to = Math.max(to, i)
      })
      if (to !== drag.to) {
        drag.to = to
        tabs.forEach((t, i) => {
          if (i === from) return
          let shift = 0
          if (to < from && i >= to && i < from) shift = pitch
          if (to > from && i > from && i <= to) shift = -pitch
          t.style.transform = shift ? `translateY(${shift}px)` : ''
        })
      }
    }

    const end = () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onCancel)
    }
    const reset = () => {
      tabs.forEach(t => { t.style.transition = ''; t.style.transform = '' })
      drag.el.classList.remove('tab-drag-lift')
      scroller.classList.remove('tab-dragging')
      if (drag.indicator) { drag.indicator.style.transform = ''; drag.indicator.style.transition = '' }
    }
    const onCancel = () => { end(); if (drag) reset() }
    const onUp = () => {
      end()
      if (!drag) return
      // The release would also count as a click on the tab: swallow it
      const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault() }
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)

      const { from, to, indicator } = drag
      // Where each tab sits on screen right now, for the slide into place
      const tops = {}
      tabs.forEach(t => { tops[t.dataset.catId] = t.getBoundingClientRect().top })
      if (indicator) {
        // Hold the highlight where the tab was let go; the app slides it on
        const top = parseFloat(indicator.style.top) || 0
        const m = /translateY\(([-\d.]+)px\)/.exec(indicator.style.transform)
        indicator.style.top = (top + (m ? parseFloat(m[1]) : 0)) + 'px'
      }
      reset()
      if (to === from) return
      const ids = categories.map(c => c.id)
      const tabIds = tabs.map(t => t.dataset.catId)
      const [moved] = tabIds.splice(from, 1)
      tabIds.splice(to, 0, moved)
      // Any Easel not shown in the list keeps its place at the end
      const order = [...tabIds, ...ids.filter(id => !tabIds.includes(id))]
      flipRef.current = tops
      reorder(order.map(id => categories.find(c => c.id === id)).filter(Boolean))
    }

    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onCancel)
  }
}
