/**
 * Variable font support for the font parser: reads a font's OpenType variation tables and makes
 * instances of it at given axis values, as browsers do for `font-variation-settings`:
 * - fvar axes; user values are clamped to each axis, normalized, then remapped through avar
 * - gvar glyph outline deltas: shared and embedded tuples, intermediate regions, inferred deltas
 *   for untouched points (IUP), composite glyph offsets, and phantom points
 * - advance widths from HVAR (else from gvar phantom points); font metrics from MVAR
 * - GPOS kerning and mark anchor deltas (device tables in the GDEF item variation store)
 * - GSUB FeatureVariations, e.g. `rvrn` glyph swaps at heavier weights
 * Variable CFF2 outlines are not supported (the parser rejects CFF2 fonts).
 *
 * A self-contained factory, so it can be serialized into the font worker.
 */
export default function fontVariationsFactory(Typr) {
  const F2 = 16384

  // Scalar for a variation region / tuple at normalized coords (the OpenType "algorithm for
  // interpolation of instance values"); starts/ends default to the peak's own [0, peak] span.
  function regionScalar(coords, peaks, starts, ends) {
    let s = 1
    for (let a = 0; a < coords.length; a++) {
      const p = peaks[a]
      const v = coords[a]
      if (!p || v === p) continue
      const lo = starts ? starts[a] : Math.min(p, 0)
      const hi = ends ? ends[a] : Math.max(p, 0)
      if (lo > p || p > hi || (lo < 0 && hi > 0)) continue
      if (v <= lo || v >= hi) return 0
      s *= v < p ? (v - lo) / (p - lo) : (hi - v) / (hi - p)
    }
    return s
  }

  // Delta of an untouched point between touched points a and b (one axis), per the gvar IUP rules
  function interpolate(c, t, j, a, b) {
    let x1 = c[a], x2 = c[b], d1 = t[a], d2 = t[b]
    if (x1 > x2) { [x1, x2, d1, d2] = [x2, x1, d2, d1] }
    if (x1 === x2) return d1 === d2 ? d1 : 0
    const x = c[j]
    return x <= x1 ? d1 : x >= x2 ? d2 : d1 + (x - x1) * (d2 - d1) / (x2 - x1)
  }

  /**
   * @param typrFont - a font parsed by Typr
   * @return {null | {axes: Array<{tag, min, default, max}>, instance: (settings: Object<string, number>) => Object|null}}
   *   null when the font has no fvar table. `instance` returns null for the default instance.
   */
  return function readVariations(typrFont) {
    const data = typrFont._data
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const u8 = o => data[o]
    const i8 = o => dv.getInt8(o)
    const u16 = o => dv.getUint16(o)
    const i16 = o => dv.getInt16(o)
    const u32 = o => dv.getUint32(o)
    const i32 = o => dv.getInt32(o)
    const f2 = o => i16(o) / F2
    const tag = o => String.fromCharCode(data[o], data[o + 1], data[o + 2], data[o + 3])

    const tables = {}
    for (let i = 0, n = u16(typrFont._offset + 4), p = typrFont._offset + 12; i < n; i++, p += 16) {
      tables[tag(p)] = u32(p + 8)
    }
    const fvar = tables.fvar
    if (!fvar) return null

    const axisCount = u16(fvar + 8)
    const axes = []
    for (let i = 0, p = fvar + u16(fvar + 4); i < axisCount; i++, p += u16(fvar + 10)) {
      axes.push({ tag: tag(p), min: i32(p + 4) / 65536, default: i32(p + 8) / 65536, max: i32(p + 12) / 65536 })
    }

    // avar segment maps: [from, to, from, to, ...] per axis
    const avar = tables.avar && []
    for (let i = 0, p = tables.avar + 8; avar && i < axisCount; i++) {
      const map = []
      for (let k = u16(p), q = p + 2; k--; q += 4) map.push(f2(q), f2(q + 2))
      avar.push(map)
      p += 2 + map.length * 2
    }

    // Item variation stores (HVAR, MVAR, GDEF), parsed on first use
    function readStore(off) {
      const regs = off + u32(off + 2)
      const rAxes = u16(regs)
      const regions = []
      for (let r = 0, q = regs + 4; r < u16(regs + 2); r++) {
        const peaks = [], starts = [], ends = []
        for (let a = 0; a < rAxes; a++, q += 6) {
          starts.push(f2(q)); peaks.push(f2(q + 2)); ends.push(f2(q + 4))
        }
        regions.push([peaks, starts, ends])
      }
      const sets = []
      for (let i = 0; i < u16(off + 6); i++) {
        const d = off + u32(off + 8 + 4 * i)
        const wordCount = u16(d + 2), regionCount = u16(d + 4), long = wordCount >> 15
        const regionIndexes = []
        for (let k = 0; k < regionCount; k++) regionIndexes.push(u16(d + 6 + 2 * k))
        sets.push({
          items: u16(d), words: wordCount & 0x7fff, long, regionIndexes,
          rows: d + 6 + 2 * regionCount,
          rowSize: (long + 1) * (regionCount + (wordCount & 0x7fff))
        })
      }
      return { regions, sets }
    }

    // Delta for a variation index (outer * 65536 + inner), given the store's region scalars
    function storeDelta(store, scalars, index) {
      const set = store.sets[Math.floor(index / 65536)], inner = index % 65536
      if (!set || inner >= set.items) return 0
      let sum = 0
      for (let k = 0, p = set.rows + inner * set.rowSize; k < set.regionIndexes.length; k++) {
        const size = (k < set.words ? 2 : 1) << set.long
        const s = scalars[set.regionIndexes[k]]
        if (s) sum += s * (size === 4 ? i32(p) : size === 2 ? i16(p) : i8(p))
        p += size
      }
      return sum
    }

    // DeltaSetIndexMap lookup → variation index; without a map the glyph id is the inner index
    function mapIndex(map, i) {
      if (!map) return i
      const fmt = u8(map), entryFormat = u8(map + 1)
      const count = fmt ? u32(map + 2) : u16(map + 2)
      const size = ((entryFormat >> 4) & 3) + 1, innerBits = (entryFormat & 15) + 1
      let entry = 0
      for (let k = 0, p = map + (fmt ? 6 : 4) + Math.min(i, count - 1) * size; k < size; k++) {
        entry = entry * 256 + u8(p + k)
      }
      return Math.floor(entry / (1 << innerBits)) * 65536 + entry % (1 << innerBits)
    }

    const lazy = fn => { let v; return () => v === undefined ? (v = fn()) : v }

    const hvar = lazy(() => {
      const h = tables.HVAR
      return h ? { store: readStore(h + u32(h + 4)), map: u32(h + 8) && h + u32(h + 8) } : null
    })

    const mvar = lazy(() => {
      const m = tables.MVAR
      if (!m || !u16(m + 10)) return null
      const records = {}
      for (let i = 0, p = m + 12; i < u16(m + 8); i++, p += u16(m + 6)) {
        records[tag(p)] = u16(p + 4) * 65536 + u16(p + 6)
      }
      return { store: readStore(m + u16(m + 10)), records }
    })

    const gdefStore = lazy(() => {
      const g = tables.GDEF
      return g && u16(g + 2) >= 3 && u32(g + 14) ? readStore(g + u32(g + 14)) : null
    })

    // GPOS value records and anchors with variation device tables, keyed by the objects Typr
    // parsed them into (it skips device tables): record → [xPlacement, yPlacement, xAdvance]
    // variation indexes, anchor → [x, y]; -1 for none.
    const gposDevices = lazy(() => {
      const gpos = tables.GPOS
      if (!gpos || !typrFont.GPOS || !gdefStore()) return null
      const map = new Map()
      const varIndex = dev => u16(dev + 4) === 0x8000 ? u16(dev) * 65536 + u16(dev + 2) : -1
      const valueRecord = (obj, base, p, fmt) => {
        if (!obj || !(fmt & 0x70)) return
        for (let b = 1; b < 16; b <<= 1) if (fmt & b) p += 2
        const idx = [-1, -1, -1]
        for (let k = 0; k < 3; k++) {
          if (fmt & (0x10 << k)) {
            if (u16(p)) idx[k] = varIndex(base + u16(p))
            p += 2
          }
        }
        map.set(obj, idx)
      }
      const anchor = (obj, a) => {
        if (obj && u16(a) === 3) {
          map.set(obj, [u16(a + 6) ? varIndex(a + u16(a + 6)) : -1, u16(a + 8) ? varIndex(a + u16(a + 8)) : -1])
        }
      }
      const valueSize = fmt => { let n = 0; for (; fmt; fmt &= fmt - 1) n += 2; return n }
      const lookupList = gpos + u16(gpos + 8)
      // Walks the raw GPOS lookups in the same order Typr parsed them
      typrFont.GPOS.lookupList.forEach((lookup, i) => {
        const l = lookupList + u16(lookupList + 2 + 2 * i)
        lookup.tabs.forEach((tab, j) => {
          let s = l + u16(l + 6 + 2 * j), type = u16(l)
          if (type === 9) { type = u16(s + 2); s += u32(s + 4) }
          const fmt = u16(s)
          if (!tab) return
          if (type === 1 && fmt === 1) {
            valueRecord(tab.pos, s, s + 6, u16(s + 4))
          } else if (type === 2) {
            const f1 = u16(s + 4), f2 = u16(s + 6), z1 = valueSize(f1), z2 = valueSize(f2)
            if (fmt === 1 && tab.pairsets) {
              tab.pairsets.forEach((set, c) => {
                const ps = s + u16(s + 10 + 2 * c)
                set.forEach((rec, k) => {
                  const p = ps + 4 + k * (2 + z1 + z2)
                  valueRecord(rec.val1, ps, p, f1)
                  valueRecord(rec.val2, ps, p + z1, f2)
                })
              })
            } else if (fmt === 2 && tab.matrix) {
              let p = s + 16
              tab.matrix.forEach(row => row.forEach(rec => {
                valueRecord(rec.val1, s, p, f1)
                valueRecord(rec.val2, s, p + z1, f2)
                p += z1 + z2
              }))
            }
          } else if ((type === 4 || type === 6) && fmt === 1) {
            const marks = s + u16(s + 8), bases = s + u16(s + 10), classCount = u16(s + 6)
            ;(type === 4 ? tab.markArray : tab.mark1Array).forEach((m, k) => anchor(m, marks + u16(marks + 4 + 4 * k)))
            ;(type === 4 ? tab.baseArray : tab.mark2Array).forEach((row, b) => row.forEach((a, c) => {
              const o = u16(bases + 2 + 2 * (b * classCount + c))
              if (o) anchor(a, bases + o)
            }))
          }
        })
      })
      return map
    })

    // gvar
    const gv = tables.gvar
    const sharedTuples = []
    const readTuple = p => {
      const t = []
      for (let a = 0; a < axisCount; a++) t.push(f2(p + 2 * a))
      return t
    }
    if (gv) {
      for (let i = 0; i < u16(gv + 6); i++) sharedTuples.push(readTuple(gv + u32(gv + 8) + i * axisCount * 2))
    }
    const glyphDataOffset = g => gv + u32(gv + 16) + (u16(gv + 14) & 1 ? u32(gv + 20 + 4 * g) : u16(gv + 20 + 2 * g) * 2)

    // Packed point numbers → [points (null: all), next offset]
    function readPoints(p) {
      let n = u8(p++)
      if (n & 0x80) n = ((n & 0x7f) << 8) | u8(p++)
      if (!n) return [null, p]
      const pts = new Uint16Array(n)
      for (let i = 0, last = 0; i < n;) {
        const c = u8(p++)
        for (let k = (c & 0x7f) + 1; k-- && i < n;) {
          last += c & 0x80 ? u16(p) : u8(p)
          p += c & 0x80 ? 2 : 1
          pts[i++] = last
        }
      }
      return [pts, p]
    }

    // Packed deltas → [deltas, next offset]
    function readDeltas(p, n) {
      const out = new Float64Array(n)
      for (let i = 0; i < n;) {
        const c = u8(p++), size = (c & 0xc0) === 0xc0 ? 4 : c & 0x80 ? 0 : c & 0x40 ? 2 : 1
        for (let k = (c & 0x3f) + 1; k-- && i < n; i++) {
          if (size) {
            out[i] = size === 4 ? i32(p) : size === 2 ? i16(p) : i8(p)
            p += size
          }
        }
      }
      return [out, p]
    }

    const instances = new Map()

    // GSUB features with the first FeatureVariations record matching `coords` substituted (e.g.
    // rvrn glyph swaps at heavier weights), or null when none matches
    function featureListAt(coords) {
      const gsub = tables.GSUB, features = typrFont.GSUB && typrFont.GSUB.featureList
      if (!features || !gsub || !u16(gsub + 2) || !u32(gsub + 10)) return null
      const fv = gsub + u32(gsub + 10)
      for (let i = 0; i < u32(fv + 4); i++) {
        const rec = fv + 8 + 8 * i, conditions = fv + u32(rec), subst = fv + u32(rec + 4)
        let match = true
        for (let c = 0; u32(rec) && c < u16(conditions) && match; c++) {
          const cond = conditions + u32(conditions + 2 + 4 * c), v = coords[u16(cond + 2)]
          match = u16(cond) === 1 && v >= f2(cond + 4) && v <= f2(cond + 6)
        }
        if (match) {
          const featureList = features.slice()
          for (let k = 0; k < u16(subst + 4); k++) {
            const r = subst + 6 + 6 * k, table = subst + u32(r + 2), tab = []
            for (let q = 0; q < u16(table + 2); q++) tab.push(u16(table + 4 + 2 * q))
            featureList[u16(r)] = { tag: features[u16(r)].tag, tab }
          }
          return featureList
        }
      }
      return null
    }
    // Whether a record matches at the default location, where outlines need no instance
    let defaultFeatures

    function instance(settings) {
      const coords = axes.map((axis, i) => {
        let v = settings && settings[axis.tag]
        if (v == null || isNaN(v)) return 0
        v = Math.min(axis.max, Math.max(axis.min, +v))
        let n = v < axis.default ? (v - axis.default) / (axis.default - axis.min)
          : v > axis.default ? (v - axis.default) / (axis.max - axis.default) : 0
        n = Math.round(n * F2) / F2
        const m = avar && avar[i]
        for (let k = 2; m && k < m.length; k += 2) {
          if (n <= m[k]) {
            n = m[k] === m[k - 2] ? m[k + 1] : m[k - 1] + (m[k + 1] - m[k - 1]) * (n - m[k - 2]) / (m[k] - m[k - 2])
            break
          }
        }
        return Math.round(n * F2) / F2
      })
      if (!coords.some(c => c)) {
        if (defaultFeatures === undefined) defaultFeatures = !!featureListAt(coords)
        if (!defaultFeatures) return null
      }
      const key = axes.map((a, i) => coords[i] ? a.tag + coords[i] * F2 : '').filter(Boolean).join()
      let inst = instances.get(key)
      if (!inst) instances.set(key, inst = createInstance(coords, key))
      return inst
    }

    function createInstance(coords, key) {
      const scalars = new Map()
      const delta = (store, index) => {
        let s = scalars.get(store)
        if (!s) scalars.set(store, s = store.regions.map(r => regionScalar(coords, r[0], r[1], r[2])))
        return storeDelta(store, s, index)
      }
      const sharedScalars = []
      const glyf = []
      const phantoms = new Map() // glyph id → [left, right] phantom point x deltas
      const advances = new Map()

      // gvar deltas for a glyph with n points (+ 4 phantom points), or null
      function glyphDeltas(gid, glyph, n) {
        if (!gv || gid >= u16(gv + 12)) return null
        const start = glyphDataOffset(gid)
        if (start === glyphDataOffset(gid + 1)) return null
        const count = u16(start)
        let p = start + 4, dp = start + u16(start + 2), shared = null
        if (count & 0x8000) [shared, dp] = readPoints(dp)
        const total = n + 4
        const dx = new Float64Array(total), dy = new Float64Array(total)
        let any = false
        for (let t = count & 0xfff; t--;) {
          const size = u16(p), index = u16(p + 2)
          p += 4
          let peaks = sharedTuples[index & 0xfff], starts = null, ends = null
          if (index & 0x8000) { peaks = readTuple(p); p += 2 * axisCount }
          if (index & 0x4000) { starts = readTuple(p); ends = readTuple(p + 2 * axisCount); p += 4 * axisCount }
          const s = index & 0xc000 ? regionScalar(coords, peaks, starts, ends)
            : sharedScalars[index] !== undefined ? sharedScalars[index]
            : (sharedScalars[index] = regionScalar(coords, peaks))
          if (s) {
            let pts = shared, q = dp
            if (index & 0x2000) [pts, q] = readPoints(q)
            const m = pts ? pts.length : total
            const [xs, q2] = readDeltas(q, m)
            const [ys] = readDeltas(q2, m)
            if (!pts) {
              for (let i = 0; i < total; i++) { dx[i] += s * xs[i]; dy[i] += s * ys[i] }
            } else if (glyph && !glyph.parts && n) {
              // Simple glyph: infer the untouched outline points' deltas, contour by contour
              const touched = new Uint8Array(total), tx = new Float64Array(total), ty = new Float64Array(total)
              for (let k = 0; k < m; k++) {
                const i = pts[k]
                if (i < total) { touched[i] = 1; tx[i] = xs[k]; ty[i] = ys[k] }
              }
              let first = 0
              glyph.endPts.forEach(last => {
                let i = first
                while (i <= last && !touched[i]) i++
                if (i <= last) {
                  const begin = i
                  let prev = i
                  do {
                    let next = prev
                    do { next = next === last ? first : next + 1 } while (!touched[next])
                    for (let j = prev === last ? first : prev + 1; j !== next; j = j === last ? first : j + 1) {
                      tx[j] = interpolate(glyph.xs, tx, j, prev, next)
                      ty[j] = interpolate(glyph.ys, ty, j, prev, next)
                    }
                    prev = next
                  } while (prev !== begin)
                }
                first = last + 1
              })
              for (let i = 0; i < total; i++) { dx[i] += s * tx[i]; dy[i] += s * ty[i] }
            } else {
              for (let k = 0; k < m; k++) {
                const i = pts[k]
                if (i < total) { dx[i] += s * xs[k]; dy[i] += s * ys[k] }
              }
            }
            any = true
          }
          dp += size
        }
        return any ? { dx, dy } : null
      }

      // The varied glyph (and its components) into this instance's glyf array, for Typr to draw
      function vary(gid) {
        if (phantoms.has(gid)) return
        const base = typrFont.glyf[gid] || (typrFont.glyf[gid] = Typr.glyf._parseGlyf(typrFont, gid))
        const n = base ? (base.parts || base.xs).length : 0
        const d = glyphDeltas(gid, base, n)
        let g = base
        if (d && base) {
          g = base.parts
            ? Object.assign({}, base, {
              parts: base.parts.map((part, k) => part.p1 < 0 // offset (not point-matched) component
                ? Object.assign({}, part, { m: Object.assign({}, part.m, { tx: part.m.tx + d.dx[k], ty: part.m.ty + d.dy[k] }) })
                : part)
            })
            : Object.assign({}, base, { xs: base.xs.map((x, k) => x + d.dx[k]), ys: base.ys.map((y, k) => y + d.dy[k]) })
        }
        glyf[gid] = g
        phantoms.set(gid, d ? [d.dx[n], d.dx[n + 1]] : [0, 0])
        if (base && base.parts) base.parts.forEach(part => vary(part.glyphIndex))
      }

      // A Typr font view drawing the varied glyphs, with feature variations applied to GSUB
      const font = Object.create(typrFont)
      font.glyf = glyf
      const featureList = featureListAt(coords)
      if (featureList) font.GSUB = Object.assign({}, typrFont.GSUB, { featureList })

      return {
        key,
        font,
        coords,
        /** Glyph outline commands, as Typr.U.glyphToPath */
        glyphPath(gid) {
          vary(gid)
          const path = Typr.U.glyphToPath(font, gid)
          // The origin follows the left phantom point
          const left = phantoms.get(gid)[0]
          if (left) for (let i = 0; i < path.crds.length; i += 2) path.crds[i] -= left
          return path
        },
        advance(gid) {
          let a = advances.get(gid)
          if (a === undefined) {
            const h = hvar()
            a = typrFont.hmtx.aWidth[gid]
            if (h) {
              a += Math.round(delta(h.store, mapIndex(h.map, gid)))
            } else if (gv) {
              vary(gid)
              const [l, r] = phantoms.get(gid)
              a += Math.round(r - l)
            }
            advances.set(gid, a)
          }
          return a
        },
        /** MVAR delta for a metric tag, e.g. 'xhgt' */
        metric(tag) {
          const m = mvar()
          return m && m.records[tag] !== undefined ? delta(m.store, m.records[tag]) : 0
        },
        /** GPOS delta for a value record's field (0 x placement, 1 y placement, 2 x advance) or an anchor's (0 x, 1 y) */
        device(obj, k) {
          const map = gposDevices()
          const idx = map && map.get(obj)
          return idx && idx[k] >= 0 ? delta(gdefStore(), idx[k]) : 0
        }
      }
    }

    return { axes, instance }
  }
}
