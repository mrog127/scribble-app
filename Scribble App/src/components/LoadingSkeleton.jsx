// Empty loading state for a page's cards: canvas-shaped cards with a title bar
// and a few placeholder rows, shimmering while the real content arrives.
// The same markup is written into index.html's pre-paint shell (see
// shellSnapshot.js), so the hand-off from that to React is seamless.
const ROW_WIDTHS = [
  [78, 64, 86, 52],
  [70, 82, 58],
  [88, 60, 74, 66],
]

export function SkeletonCard({ rows = ROW_WIDTHS[0] }) {
  return (
    <div className="card skel-card" aria-hidden="true">
      <div className="skel-card-head">
        <span className="skel-bar skel-title" />
      </div>
      {rows.map((w, i) => (
        <div className="skel-row" key={i}>
          <span className="skel-dot" />
          <span className="skel-bar skel-line" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  )
}

export default function LoadingSkeleton({ cards = 3 }) {
  return (
    <div className="skel-cards" aria-label="Loading" role="status">
      {ROW_WIDTHS.slice(0, cards).map((rows, i) => <SkeletonCard key={i} rows={rows} />)}
    </div>
  )
}
