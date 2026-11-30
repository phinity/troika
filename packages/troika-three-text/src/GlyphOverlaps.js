/**
 * Overlap removal for glyph outlines, as browsers' rasterizers effectively do by filling the
 * union of a glyph's contours. Variable fonts keep overlapping contours (a stem drawn over a
 * bowl, a bar across two strokes) since merging them would differ at every axis position. A
 * distance field treats every contour edge as an edge, so the parts buried inside another
 * contour showed as thin lines through solid ink, visible up close.
 *
 * The outline is flattened to line segments, split where contours cross, and each piece is
 * kept only if one side of it is filled and the other isn't (nonzero rule) — the outline of
 * the union, which fills the same area under the same rule. A glyph without overlaps (one
 * contour, holes inside an outline, contours apart: almost every static font) is left as it is.
 *
 * A self-contained factory, so it can be serialized into the font worker.
 */
export default function glyphOverlapsFactory() {
  const ARGS = { M: 2, L: 2, Q: 4, C: 6, Z: 0 }

  // Contours of a Typr path as flat point lists [x0, y0, x1, y1, ...] (closed implicitly);
  // curves become line segments within `tol` of the curve
  function flatten(cmds, crds, tol) {
    const contours = []
    let pts = null, x = 0, y = 0, c = 0
    const close = () => {
      if (pts && pts.length >= 6) contours.push(pts)
      pts = null
    }
    for (let i = 0; i < cmds.length; i++) {
      const cmd = cmds[i]
      if (cmd === 'M') {
        close()
        x = crds[c]; y = crds[c + 1]
        pts = [x, y]
      } else if (cmd === 'L') {
        x = crds[c]; y = crds[c + 1]
        pts && pts.push(x, y)
      } else if (cmd === 'Q') {
        const cx = crds[c], cy = crds[c + 1], ex = crds[c + 2], ey = crds[c + 3]
        // Max distance of the curve from its chord is a quarter of |p0 - 2c + p1|
        const d = Math.hypot(x - 2 * cx + ex, y - 2 * cy + ey) / 4
        const n = Math.min(16, Math.max(1, Math.ceil(Math.sqrt(d / tol))))
        for (let k = 1; k <= n; k++) {
          const t = k / n, u = 1 - t
          pts && pts.push(u * u * x + 2 * u * t * cx + t * t * ex, u * u * y + 2 * u * t * cy + t * t * ey)
        }
        x = ex; y = ey
      } else if (cmd === 'C') {
        const c1x = crds[c], c1y = crds[c + 1], c2x = crds[c + 2], c2y = crds[c + 3], ex = crds[c + 4], ey = crds[c + 5]
        const d = 0.75 * Math.max(Math.hypot(x - 2 * c1x + c2x, y - 2 * c1y + c2y), Math.hypot(c1x - 2 * c2x + ex, c1y - 2 * c2y + ey))
        const n = Math.min(16, Math.max(1, Math.ceil(Math.sqrt(d / tol))))
        for (let k = 1; k <= n; k++) {
          const t = k / n, u = 1 - t
          pts && pts.push(
            u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
            u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey
          )
        }
        x = ex; y = ey
      } else if (cmd === 'Z') {
        close()
      }
      c += ARGS[cmd] || 0
    }
    close()
    return contours
  }

  // Edges of every contour: [x0, y0, x1, y1, contour index] (zero-length ones dropped)
  function edgesOf(contours) {
    const edges = []
    contours.forEach((pts, ci) => {
      const n = pts.length / 2
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        const x0 = pts[2 * i], y0 = pts[2 * i + 1], x1 = pts[2 * j], y1 = pts[2 * j + 1]
        if (x0 !== x1 || y0 !== y1) edges.push([x0, y0, x1, y1, ci])
      }
    })
    return edges
  }

  // Nonzero winding number of `edges` around (px, py)
  function winding(edges, px, py, from = 0, to = edges.length) {
    let w = 0
    for (let i = from; i < to; i++) {
      const [x0, y0, x1, y1] = edges[i]
      if (y0 <= py) {
        if (y1 > py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) > 0) w++
      } else if (y1 <= py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) < 0) w--
    }
    return w
  }

  function bboxOf(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < x0) x0 = pts[i]
      if (pts[i] > x1) x1 = pts[i]
      if (pts[i + 1] < y0) y0 = pts[i + 1]
      if (pts[i + 1] > y1) y1 = pts[i + 1]
    }
    return [x0, y0, x1, y1]
  }

  const signedArea = pts => {
    let a = 0
    for (let i = 0, n = pts.length; i < n; i += 2) {
      const j = (i + 2) % n
      a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1]
    }
    return a / 2
  }

  /**
   * @param {string[]} cmds - Typr path commands (M, L, Q, C, Z)
   * @param {number[]} crds - their coordinates
   * @param {number} unitsPerEm
   * @return {{cmds: string[], crds: number[]} | null} the union's outline as open line runs
   *   (M, L), or null when the glyph has no overlapping contours
   */
  return function removeOverlaps(cmds, crds, unitsPerEm) {
    const tol = unitsPerEm / 1000
    const contours = flatten(cmds, crds, tol)
    if (!contours.length) return null
    const boxes = contours.map(bboxOf)
    const edges = edgesOf(contours)
    // Ranges of edges per contour
    const ranges = []
    for (let i = 0, start = 0; i < edges.length; i++) {
      if (i === edges.length - 1 || edges[i + 1][4] !== edges[i][4]) {
        ranges[edges[i][4]] = [start, i + 1]
        start = i + 1
      }
    }

    // Splits per edge (t values) where it crosses an edge of another contour, or a non-adjacent
    // edge of its own (a contour looping over itself)
    const splits = new Map()
    const involved = new Set()
    const addSplit = (e, t) => {
      let s = splits.get(e)
      if (!s) splits.set(e, s = [])
      s.push(t)
    }
    for (let a = 0; a < contours.length; a++) {
      for (let b = a; b < contours.length; b++) {
        const A = boxes[a], B = boxes[b]
        if (!ranges[a] || !ranges[b] || A[0] > B[2] || B[0] > A[2] || A[1] > B[3] || B[1] > A[3]) continue
        let crossed = false
        const self = a === b, first = ranges[a][0], last = ranges[a][1] - 1
        for (let i = ranges[a][0]; i < ranges[a][1]; i++) {
          const [ax0, ay0, ax1, ay1] = edges[i]
          const minX = Math.min(ax0, ax1), maxX = Math.max(ax0, ax1), minY = Math.min(ay0, ay1), maxY = Math.max(ay0, ay1)
          for (let j = self ? i + 2 : ranges[b][0]; j < ranges[b][1]; j++) {
            if (self && i === first && j === last) continue // adjacent around the start
            const [bx0, by0, bx1, by1] = edges[j]
            if (Math.max(bx0, bx1) < minX || Math.min(bx0, bx1) > maxX || Math.max(by0, by1) < minY || Math.min(by0, by1) > maxY) continue
            const dax = ax1 - ax0, day = ay1 - ay0, dbx = bx1 - bx0, dby = by1 - by0
            const den = dax * dby - day * dbx
            if (!den) continue
            const t = ((bx0 - ax0) * dby - (by0 - ay0) * dbx) / den
            const u = ((bx0 - ax0) * day - (by0 - ay0) * dax) / den
            if (t < 0 || t > 1 || u < 0 || u > 1) continue
            crossed = true
            if (t > 1e-9 && t < 1 - 1e-9) addSplit(i, t)
            if (u > 1e-9 && u < 1 - 1e-9) addSplit(j, u)
          }
        }
        if (self) {
          if (crossed) involved.add(a)
          continue
        }
        // No crossing: an overlap only if one contour lies inside another wound the same way
        // (a hole inside an outline is wound the other way)
        if (!crossed) {
          const inner = A[0] >= B[0] && A[2] <= B[2] && A[1] >= B[1] && A[3] <= B[3] ? a
            : B[0] >= A[0] && B[2] <= A[2] && B[1] >= A[1] && B[3] <= A[3] ? b : -1
          if (inner < 0) continue
          const outer = inner === a ? b : a
          const p = contours[inner]
          if (!winding(edges, p[0], p[1], ranges[outer][0], ranges[outer][1])) continue
          if (Math.sign(signedArea(p)) !== Math.sign(signedArea(contours[outer]))) continue
        }
        involved.add(a)
        involved.add(b)
      }
    }
    if (!involved.size) return null

    // Pieces of every edge; those of overlapping contours are kept only where they separate
    // filled from unfilled
    const eps = unitsPerEm * 1e-4
    const outCmds = [], outCrds = []
    let lastX = NaN, lastY = NaN, removed = false
    const emit = (x0, y0, x1, y1) => {
      if (x0 !== lastX || y0 !== lastY) {
        outCmds.push('M')
        outCrds.push(x0, y0)
      }
      outCmds.push('L')
      outCrds.push(x1, y1)
      lastX = x1; lastY = y1
    }
    for (let i = 0; i < edges.length; i++) {
      const [x0, y0, x1, y1, ci] = edges[i]
      if (!involved.has(ci)) {
        emit(x0, y0, x1, y1)
        continue
      }
      const ts = (splits.get(i) || []).sort((p, q) => p - q)
      ts.push(1)
      let px = x0, py = y0
      for (const t of ts) {
        const qx = t === 1 ? x1 : x0 + (x1 - x0) * t, qy = t === 1 ? y1 : y0 + (y1 - y0) * t
        const dx = qx - px, dy = qy - py, len = Math.hypot(dx, dy)
        if (len > 0) {
          const mx = (px + qx) / 2, my = (py + qy) / 2, nx = -dy / len * eps, ny = dx / len * eps
          const left = winding(edges, mx + nx, my + ny) !== 0, right = winding(edges, mx - nx, my - ny) !== 0
          if (left !== right) emit(px, py, qx, qy)
          else removed = true
        }
        px = qx; py = qy
      }
    }
    return removed ? { cmds: outCmds, crds: outCrds } : null
  }
}
