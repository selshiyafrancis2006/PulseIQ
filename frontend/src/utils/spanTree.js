// Turns a flat list of spans into waterfall rows: depth-first order (children
// under their parent, siblings by start time), an indent level, and the bar's
// left/width as percentages of the whole trace.

const MAX_DEPTH = 12

export function buildWaterfall(spans, totalMsHint = 0) {
  if (!Array.isArray(spans) || spans.length === 0) {
    return { rows: [], totalMs: Math.max(0, Number(totalMsHint) || 0) }
  }

  const byId = new Map(spans.map((s) => [s.span_id, s]))
  const children = new Map()
  const roots = []

  for (const span of spans) {
    // A parent that is not in this trace (e.g. the calling service's span)
    // makes this span a root here.
    if (span.parent_id && byId.has(span.parent_id) && span.parent_id !== span.span_id) {
      if (!children.has(span.parent_id)) children.set(span.parent_id, [])
      children.get(span.parent_id).push(span)
    } else {
      roots.push(span)
    }
  }

  const byStart = (a, b) => a.start_offset_ms - b.start_offset_ms

  const totalMs = Math.max(
    Number(totalMsHint) || 0,
    ...spans.map((s) => s.start_offset_ms + s.duration_ms),
    1
  )

  const rows = []
  const visited = new Set()

  const walk = (span, depth) => {
    if (visited.has(span.span_id)) return
    visited.add(span.span_id)

    rows.push({
      ...span,
      depth: Math.min(depth, MAX_DEPTH),
      leftPct: (span.start_offset_ms / totalMs) * 100,
      widthPct: Math.max((span.duration_ms / totalMs) * 100, 0.5)
    })

    for (const child of (children.get(span.span_id) || []).sort(byStart)) {
      walk(child, depth + 1)
    }
  }

  for (const root of roots.sort(byStart)) walk(root, 0)

  // Spans caught in a parent cycle never get visited; show them flat.
  for (const span of spans) walk(span, 0)

  return { rows, totalMs }
}

export const SPAN_KIND_STYLES = {
  http: 'bg-blue-500',
  outbound: 'bg-purple-500',
  db: 'bg-emerald-500',
  custom: 'bg-sky-500'
}
