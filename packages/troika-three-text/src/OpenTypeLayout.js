/**
 * OpenType layout features for the font parser, applied the way browsers' shaper (HarfBuzz) does:
 * - the script and language system for the text (ScriptList), its required feature, and the
 *   features that are on by default plus the requested ones (CSS font-feature-settings etc.)
 * - GSUB lookups by stage, then by lookup index, over the whole run: single, multiple,
 *   alternate, ligature, contextual and chained contextual (every format), extension and
 *   reverse chained single substitution, honoring lookup flags (ignore base glyphs, ligatures
 *   or marks, mark attachment classes, mark filtering sets)
 * - which GPOS lookups those features select
 * Glyphs keep the index of the character they came from (a cluster), so ligatures and
 * one-to-many substitutions map back to the text.
 *
 * A self-contained factory, so it can be serialized into the font worker.
 */
export default function openTypeLayoutFactory() {
  // Features browsers turn on by default (plus Troika's Arabic joining forms and basic Indic forms)
  const DEFAULT_FEATURES = 'rvrn ccmp locl rlig calt clig liga rclt mset half pres blws isol init medi fina kern mark mkmk dist curs abvm blwm'.split(' ')
  const JOINING = { isol: 1, init: 2, fina: 3, medi: 4 }
  // GSUB stages, in order (lookups within a stage run in lookup order); features in none run last
  const STAGES = { rvrn: 0 }
  const JOINING_STAGES = { rvrn: 0, ccmp: 1, locl: 1, isol: 2, fina: 3, medi: 4, init: 5, rlig: 6 }
  const LAST_STAGE = 7
  const JOINING_SCRIPTS = /^(arab|syrc|mong|nko |phag|mand|mani)$/

  // Script tags by code point range: [first, last, tags in preference order]
  const SCRIPTS = [
    [0x41, 0x24f, 'latn'], [0x370, 0x3ff, 'grek'], [0x400, 0x52f, 'cyrl'], [0x530, 0x58f, 'armn'],
    [0x590, 0x5ff, 'hebr'], [0x600, 0x6ff, 'arab'], [0x700, 0x74f, 'syrc'], [0x750, 0x77f, 'arab'],
    [0x780, 0x7bf, 'thaa'], [0x7c0, 0x7ff, 'nko '], [0x840, 0x85f, 'mand'], [0x8a0, 0x8ff, 'arab'],
    [0x900, 0x97f, 'dev2 deva'], [0x980, 0x9ff, 'bng2 beng'], [0xa00, 0xa7f, 'gur2 guru'],
    [0xa80, 0xaff, 'gjr2 gujr'], [0xb00, 0xb7f, 'ory2 orya'], [0xb80, 0xbff, 'tml2 taml'],
    [0xc00, 0xc7f, 'tel2 telu'], [0xc80, 0xcff, 'knd2 knda'], [0xd00, 0xd7f, 'mlm2 mlym'],
    [0xd80, 0xdff, 'sinh'], [0xe00, 0xe7f, 'thai'], [0xe80, 0xeff, 'lao '], [0xf00, 0xfff, 'tibt'],
    [0x1000, 0x109f, 'mym2 mymr'], [0x10a0, 0x10ff, 'geor'], [0x1100, 0x11ff, 'hang'],
    [0x1780, 0x17ff, 'khmr'], [0x1800, 0x18af, 'mong'], [0x1e00, 0x1eff, 'latn'],
    [0x1f00, 0x1fff, 'grek'], [0x3040, 0x30ff, 'kana'], [0x3400, 0x9fff, 'hani'],
    [0xac00, 0xd7af, 'hang'], [0xfb1d, 0xfb4f, 'hebr'], [0xfb50, 0xfdff, 'arab'], [0xfe70, 0xfeff, 'arab'],
  ]
  // OpenType language system tags for BCP 47 primary language subtags where the tag isn't just
  // the subtag in capitals (most fonts' language-specific forms are for these)
  const LANGUAGES = {
    tr: 'TRK', az: 'AZE', crh: 'CRT', tt: 'TAT', ba: 'BSH', kk: 'KAZ', nl: 'NLD', ro: 'ROM', mo: 'MOL',
    pl: 'PLK', ca: 'CAT', sr: 'SRB', mk: 'MKD', bg: 'BGR', ru: 'RUS', uk: 'UKR', be: 'BEL', de: 'DEU',
    fr: 'FRA', es: 'ESP', it: 'ITA', pt: 'PTG', sv: 'SVE', da: 'DAN', fi: 'FIN', nb: 'NOR', no: 'NOR',
    nn: 'NYN', el: 'ELL', hu: 'HUN', cs: 'CSY', sk: 'SKY', sl: 'SLV', hr: 'HRV', bs: 'BOS', is: 'ISL',
    ga: 'IRI', gd: 'GAE', cy: 'WEL', lt: 'LTH', lv: 'LVI', et: 'ETI', mt: 'MTS', eu: 'EUQ', gl: 'GAL',
    ja: 'JAN', ko: 'KOR', zh: 'ZHS', vi: 'VIT', th: 'THA', ar: 'ARA', fa: 'FAR', ur: 'URD', he: 'IWR',
    hi: 'HIN', mr: 'MAR', ne: 'NEP', sa: 'SAN', bn: 'BEN', pa: 'PAN', gu: 'GUJ', ta: 'TAM', te: 'TEL',
    kn: 'KAN', ml: 'MAL', si: 'SNH', ka: 'KAT', hy: 'HYE', mn: 'MNG', ky: 'KIR', uz: 'UZB', tg: 'TAJ',
    ps: 'PAS', sd: 'SND', ku: 'KUR', yi: 'JII', am: 'AMH', ti: 'TGY', km: 'KHM', lo: 'LAO', my: 'BRM',
    bo: 'TIB', ms: 'MLY', id: 'IND', tl: 'TGL', sq: 'SQI', af: 'AFK', sw: 'SWK', mi: 'MRI', haw: 'HAW',
  }

  /** The OpenType language system tag for a BCP 47 language tag, or undefined. */
  function languageTag(lang) {
    if (!lang) return undefined
    const parts = String(lang).toLowerCase().split(/[-_]/)
    if (parts[0] === 'zh') {
      return /^(tw|hant)$/.test(parts[1]) || parts[2] === 'tw' ? 'ZHT ' : parts[1] === 'hk' || parts[1] === 'mo' ? 'ZHH ' : 'ZHS '
    }
    const t = LANGUAGES[parts[0]] || (parts[0].length === 3 ? parts[0].toUpperCase() : null)
    return t && (t + '   ').slice(0, 4)
  }

  /** Script tags (in preference order) for the first character in `text` that has a script. */
  function scriptTags(text) {
    for (let i = 0; i < text.length; i++) {
      const c = text.codePointAt(i)
      if (c > 0xffff) i++
      if (c < 0x41) continue
      for (let k = 0; k < SCRIPTS.length; k++) {
        if (c >= SCRIPTS[k][0] && c <= SCRIPTS[k][1]) return SCRIPTS[k][2].split(' ')
      }
    }
    return ['latn']
  }

  // Feature values for a run: the defaults, then `features` (CSS font-feature-settings semantics:
  // tag → 0 off, 1 on, n > 1 alternate n). Cached by key.
  const settingsCache = new Map()
  function featureSettings(features) {
    const key = features ? Object.keys(features).sort().map(t => t + '=' + features[t]).join() : ''
    let s = settingsCache.get(key)
    if (!s) {
      const values = {}
      DEFAULT_FEATURES.forEach(t => { values[t] = 1 })
      if (features) for (const t in features) values[t] = +features[t] || 0
      settingsCache.set(key, s = { values, key })
    }
    return s
  }

  // A GSUB / GPOS FeatureList, as Typr parses it ([{tag, tab: lookup indices}]); used in place
  // of Typr's GSUB parsing, which would read (and warn about) every lookup up front
  function featureList(data, table) {
    const u16 = p => data[p] << 8 | data[p + 1]
    const list = table + u16(table + 6), out = []
    for (let i = 0, n = u16(list); i < n; i++) {
      const r = list + 2 + 6 * i, f = list + u16(r + 4), tab = []
      for (let k = 0, c = u16(f + 2); k < c; k++) tab.push(u16(f + 4 + 2 * k))
      out.push({ tag: String.fromCharCode(data[r], data[r + 1], data[r + 2], data[r + 3]), tab })
    }
    return out
  }

  readLayout.featureSettings = featureSettings
  readLayout.featureList = featureList
  return readLayout

  function readLayout(typrFont) {
    const data = typrFont._data
    const u16 = p => data[p] << 8 | data[p + 1]
    const u32 = p => (data[p] << 24 | data[p + 1] << 16 | data[p + 2] << 8 | data[p + 3]) >>> 0
    const tag = p => String.fromCharCode(data[p], data[p + 1], data[p + 2], data[p + 3])
    const tables = {}
    for (let i = 0, n = u16(typrFont._offset + 4), p = typrFont._offset + 12; i < n; i++, p += 16) {
      tables[tag(p)] = u32(p + 8)
    }
    const { GSUB, GPOS, GDEF } = tables
    if (!GSUB && !GPOS) return null

    // Coverage table: glyph → coverage index (-1 if not covered)
    const coverages = new Map()
    function cover(off, g) {
      let m = coverages.get(off)
      if (!m) {
        coverages.set(off, m = new Map())
        const n = u16(off + 2)
        if (u16(off) === 1) {
          for (let i = 0; i < n; i++) m.set(u16(off + 4 + 2 * i), i)
        } else {
          for (let i = 0; i < n; i++) {
            const r = off + 4 + 6 * i, first = u16(r), start = u16(r + 4)
            for (let gid = first, last = u16(r + 2); gid <= last; gid++) m.set(gid, start + gid - first)
          }
        }
      }
      const i = m.get(g)
      return i === undefined ? -1 : i
    }

    // Class definition table: glyph → class (0 if unlisted)
    const classDefs = new Map()
    function classOf(off, g) {
      if (!off) return 0
      let m = classDefs.get(off)
      if (!m) {
        classDefs.set(off, m = new Map())
        if (u16(off) === 1) {
          const first = u16(off + 2)
          for (let i = 0, n = u16(off + 4); i < n; i++) m.set(first + i, u16(off + 6 + 2 * i))
        } else {
          for (let i = 0, n = u16(off + 2); i < n; i++) {
            const r = off + 4 + 6 * i, c = u16(r + 4)
            for (let gid = u16(r), last = u16(r + 2); gid <= last; gid++) m.set(gid, c)
          }
        }
      }
      return m.get(g) || 0
    }

    // GDEF glyph classes (1 base, 2 ligature, 3 mark, 4 component), mark attachment classes, mark sets
    const sub16 = (base, p) => base && u16(base + p) ? base + u16(base + p) : 0
    const glyphClasses = sub16(GDEF, 4)
    const markAttachClasses = sub16(GDEF, 10)
    const markSets = GDEF && u16(GDEF + 2) >= 2 ? sub16(GDEF, 12) : 0
    const glyphClass = g => classOf(glyphClasses, g)

    // Whether a lookup skips glyph g (its flag's ignore bits)
    function skips(lookup, g) {
      const flag = lookup.flag
      if (!(flag & 0xff1e) || !glyphClasses) return false
      const c = glyphClass(g)
      if (c === 1) return !!(flag & 2)
      if (c === 2) return !!(flag & 4)
      if (c === 3) {
        if (flag & 8) return true
        if (flag & 0x10) return !markSets || cover(markSets + u32(markSets + 4 + 4 * lookup.markSet), g) < 0
        if (flag & 0xff00) return classOf(markAttachClasses, g) !== flag >> 8
      }
      return false
    }

    // Lookups of a GSUB / GPOS table by index: {type, flag, markSet, subs: [subtable offsets]}
    const lookupCache = new Map()
    function lookup(table, index) {
      const key = table * 65536 + index
      let l = lookupCache.get(key)
      if (l === undefined) {
        const list = table + u16(table + 8)
        if (index >= u16(list)) return null
        const p = list + u16(list + 2 + 2 * index)
        const extension = u16(p) === (table === GSUB ? 7 : 9)
        const flag = u16(p + 2), n = u16(p + 4), subs = []
        let type = u16(p)
        for (let i = 0; i < n; i++) {
          let s = p + u16(p + 6 + 2 * i)
          if (extension) { // the real type, and the subtable at a 32-bit offset
            type = u16(s + 2)
            s += u32(s + 4)
          }
          subs.push(s)
        }
        lookupCache.set(key, l = { type, flag, markSet: flag & 0x10 ? u16(p + 6 + 2 * n) : 0, subs, first: null })
      }
      return l
    }

    // The lookup's subtables that glyph g can start a match of (in their first-glyph coverage),
    // or undefined: a quick reject before trying subtables, like HarfBuzz's digests
    function startSubs(l, g) {
      if (!l.first) {
        l.first = new Map()
        l.subs.forEach(s => {
          const fmt = u16(s), t = l.type
          const off = t === 5 && fmt === 3 ? s + u16(s + 6)
            : t === 6 && fmt === 3 ? s + u16(s + 6 + 2 * u16(s + 2))
            : s + u16(s + 2)
          cover(off, 0)
          coverages.get(off).forEach((i, gid) => {
            const list = l.first.get(gid)
            if (!list) l.first.set(gid, [s])
            else if (list[list.length - 1] !== s) list.push(s)
          })
        })
      }
      return l.first.get(g)
    }

    // The language system for the script / language: [required feature index, feature indices]
    function langSys(table, scripts, lang) {
      const list = table + u16(table + 4), n = u16(list)
      const find = t => {
        for (let i = 0; i < n; i++) if (tag(list + 2 + 6 * i) === t) return list + u16(list + 6 + 6 * i)
        return 0
      }
      let script = 0
      for (let i = 0; i < scripts.length && !script; i++) script = find(scripts[i])
      if (!script) script = find('DFLT') || find('dflt') || find('latn')
      if (!script) return null
      let ls = u16(script) ? script + u16(script) : 0
      for (let i = 0, c = u16(script + 2); lang && i < c; i++) {
        if (tag(script + 4 + 6 * i) === lang) { ls = script + u16(script + 8 + 6 * i); break }
      }
      if (!ls) return null
      const features = []
      for (let i = 0, c = u16(ls + 4); i < c; i++) features.push(u16(ls + 6 + 2 * i))
      return [u16(ls + 2), features]
    }

    // Lookups to apply, in order: [{index, lookup, tags, value, joining}]. featureList is the
    // (Typr-parsed) feature list, which a variable font instance replaces (FeatureVariations).
    const plans = new WeakMap()
    function plan(table, featureList, scripts, lang, settings) {
      let byKey = plans.get(featureList)
      if (!byKey) plans.set(featureList, byKey = new Map())
      const key = table + scripts.join() + lang + settings.key
      let p = byKey.get(key)
      if (p) return p
      const ls = langSys(table, scripts, lang)
      if (!ls) {
        byKey.set(key, p = null)
        return p
      }
      const stages = table === GSUB && JOINING_SCRIPTS.test(scripts[0]) ? JOINING_STAGES : STAGES
      const byLookup = new Map()
      const add = (fi, required) => {
        const f = featureList[fi]
        const value = f && (required ? Math.max(1, settings.values[f.tag] || 0) : settings.values[f.tag])
        if (!value) return
        const stage = f.tag in stages ? stages[f.tag] : LAST_STAGE
        for (let i = 0; i < f.tab.length; i++) {
          let e = byLookup.get(f.tab[i])
          if (!e) byLookup.set(f.tab[i], e = { index: f.tab[i], tags: [], value, stage, joining: true })
          e.tags.push(f.tag)
          e.stage = Math.min(e.stage, stage)
          if (!JOINING[f.tag]) e.joining = false
        }
      }
      if (ls[0] !== 0xffff) add(ls[0], true)
      ls[1].forEach(fi => add(fi))
      p = []
      byLookup.forEach(e => {
        e.lookup = lookup(table, e.index)
        if (e.lookup) p.push(e)
      })
      p.sort((a, b) => a.stage - b.stage || a.index - b.index)
      byKey.set(key, p)
      return p
    }

    // ---- GSUB application. buf: {g: glyph ids, c: clusters (text index of each glyph's character)}

    // Sequence matching. A sequence is `count` entries from offset `arr`: with `cov`, coverage
    // table offsets relative to `ref`; else glyph ids, or classes in classDef `ref` when given.
    const matches = (cov, arr, ref, k, g) => cov ? cover(ref + u16(arr + 2 * k), g) >= 0
      : (ref ? classOf(ref, g) : g) === u16(arr + 2 * k)
    // The glyphs after `from` the lookup doesn't skip match the sequence: the last one's position
    // (`from` for an empty sequence), or -1. Pushes the positions to `out` when given.
    function seqAhead(buf, lookup, from, count, cov, arr, ref, out) {
      let i = from
      for (let k = 0; k < count; k++) {
        do { if (++i >= buf.g.length) return -1 } while (skips(lookup, buf.g[i]))
        if (!matches(cov, arr, ref, k, buf.g[i])) return -1
        if (out) out.push(i)
      }
      return i
    }
    // The glyphs before `from` match the sequence (k = 0 the nearest)
    function seqBehind(buf, lookup, from, count, cov, arr, ref) {
      let i = from
      for (let k = 0; k < count; k++) {
        do { if (--i < 0) return false } while (skips(lookup, buf.g[i]))
        if (!matches(cov, arr, ref, k, buf.g[i])) return false
      }
      return true
    }

    // Applies a substitution subtable at buf position i. Returns the position to continue from,
    // or -1 if it didn't apply.
    function substitute(lookup, s, buf, i, value, depth) {
      const g = buf.g[i], type = lookup.type, fmt = u16(s)
      if (type === 1) {
        const ci = cover(s + u16(s + 2), g)
        if (ci < 0) return -1
        buf.g[i] = fmt === 1 ? (g + u16(s + 4)) & 0xffff : u16(s + 6 + 2 * ci)
        return i + 1
      }
      if (type === 2 || type === 3) {
        const ci = cover(s + u16(s + 2), g)
        if (ci < 0 || ci >= u16(s + 4)) return -1
        const seq = s + u16(s + 6 + 2 * ci), n = u16(seq)
        if (type === 3) { // alternate: the feature's value picks one (1 = first)
          if (value > n) return -1
          buf.g[i] = u16(seq + 2 * value)
          return i + 1
        }
        const glyphs = []
        for (let k = 0; k < n; k++) glyphs.push(u16(seq + 2 + 2 * k))
        buf.g.splice(i, 1, ...glyphs)
        buf.c.splice(i, 1, ...glyphs.map(() => buf.c[i]))
        return i + n
      }
      if (type === 4) {
        const ci = cover(s + u16(s + 2), g)
        if (ci < 0 || ci >= u16(s + 4)) return -1
        const set = s + u16(s + 6 + 2 * ci)
        for (let k = 0, n = u16(set); k < n; k++) {
          const lig = set + u16(set + 2 + 2 * k), count = u16(lig + 2) - 1
          if (seqAhead(buf, lookup, i, count, false, lig + 4, 0, null) < 0) continue
          const at = []
          seqAhead(buf, lookup, i, count, false, lig + 4, 0, at)
          buf.g[i] = u16(lig)
          for (let j = at.length; j--;) {
            buf.g.splice(at[j], 1)
            buf.c.splice(at[j], 1)
          }
          return i + 1
        }
        return -1
      }
      if (type === 5 || type === 6) return context(lookup, s, buf, i, depth)
      if (type === 8) {
        const ci = cover(s + u16(s + 2), g)
        if (ci < 0) return -1
        const nb = u16(s + 4), la = s + 6 + 2 * nb, nl = u16(la), subst = la + 2 + 2 * nl
        if (!seqBehind(buf, lookup, i, nb, true, s + 6, s)) return -1
        if (seqAhead(buf, lookup, i, nl, true, la + 2, s, null) < 0) return -1
        buf.g[i] = u16(subst + 2 + 2 * ci)
        return i + 1
      }
      return -1
    }

    // Contextual (5) and chained contextual (6) substitution, every format
    function context(lookup, s, buf, i, depth) {
      const g = buf.g[i], fmt = u16(s), chain = lookup.type === 6
      if (fmt === 3) { // coverage sequences
        if (!chain) {
          const ni = u16(s + 2)
          if (!ni || cover(s + u16(s + 6), g) < 0) return -1
          return rule(buf, lookup, i, depth, true, 0, 0, 0, ni, s + 8, s, 0, 0, 0, u16(s + 4), s + 6 + 2 * ni)
        }
        const nb = u16(s + 2), ip = s + 4 + 2 * nb, ni = u16(ip), lp = ip + 2 + 2 * ni, nl = u16(lp)
        if (!ni || cover(s + u16(ip + 2), g) < 0) return -1
        return rule(buf, lookup, i, depth, true, nb, s + 4, s, ni, ip + 4, s, nl, lp + 2, s, u16(lp + 2 + 2 * nl), lp + 4 + 2 * nl)
      }
      if (fmt !== 1 && fmt !== 2) return -1
      const ci = cover(s + u16(s + 2), g)
      if (ci < 0) return -1
      // Format 2 matches classes; format 1 glyph ids
      const backDef = fmt === 2 && chain ? s + u16(s + 4) : 0
      const inDef = fmt === 2 ? s + u16(s + (chain ? 6 : 4)) : 0
      const aheadDef = fmt === 2 && chain ? s + u16(s + 8) : 0
      const sets = s + (fmt === 1 ? 4 : chain ? 10 : 6)
      const setIndex = fmt === 1 ? ci : classOf(inDef, g)
      if (setIndex >= u16(sets) || !u16(sets + 2 + 2 * setIndex)) return -1
      const set = s + u16(sets + 2 + 2 * setIndex)
      for (let r = 0, n = u16(set); r < n; r++) {
        const p = set + u16(set + 2 + 2 * r)
        let res
        if (!chain) {
          const ni = u16(p)
          res = rule(buf, lookup, i, depth, false, 0, 0, 0, ni, p + 4, inDef, 0, 0, 0, u16(p + 2), p + 2 + 2 * ni)
        } else {
          const nb = u16(p), ip = p + 2 + 2 * nb, ni = u16(ip), lp = ip + 2 * ni, nl = u16(lp)
          res = rule(buf, lookup, i, depth, false, nb, p + 2, backDef, ni, ip + 2, inDef, nl, lp + 2, aheadDef, u16(lp + 2 + 2 * nl), lp + 4 + 2 * nl)
        }
        if (res >= 0) return res
      }
      return -1
    }

    // A context rule at i: backtrack, input (after the glyph at i) and lookahead sequences (see
    // seqAhead), then its `count` SequenceLookupRecords at `records`
    function rule(buf, lookup, i, depth, cov, nb, bArr, bRef, ni, iArr, iRef, nl, aArr, aRef, count, records) {
      const last = seqAhead(buf, lookup, i, ni - 1, cov, iArr, iRef, null)
      if (last < 0) return -1
      if (nb && !seqBehind(buf, lookup, i, nb, cov, bArr, bRef)) return -1
      if (nl && seqAhead(buf, lookup, last, nl, cov, aArr, aRef, null) < 0) return -1
      const at = [i]
      seqAhead(buf, lookup, i, ni - 1, cov, iArr, iRef, at)
      return applyRecords(buf, at, count, records, depth)
    }

    // `count` SequenceLookupRecords ([sequence index, lookup index]) from `records`, applied at
    // the matched input positions `at`; returns the position after the input
    function applyRecords(buf, at, count, records, depth) {
      for (let r = 0; r < count && depth < 16; r++) {
        const seq = u16(records + 4 * r), nested = lookup(GSUB, u16(records + 2 + 4 * r))
        const p = at[seq]
        const subs = p !== undefined && p < buf.g.length && nested && startSubs(nested, buf.g[p])
        if (!subs || skips(nested, buf.g[p])) continue
        const len = buf.g.length
        for (let k = 0; k < subs.length; k++) {
          if (substitute(nested, subs[k], buf, p, 1, depth + 1) >= 0) break
        }
        const delta = buf.g.length - len
        if (delta) for (let k = seq + 1; k < at.length; k++) at[k] += delta
      }
      return Math.min(at[at.length - 1] + 1, buf.g.length)
    }

    /**
     * Applies the GSUB features to a run's glyphs.
     * @param {{g: number[], c: number[]}} buf - glyph ids and their text indices, changed in place
     * @param {string} text
     * @param {Array} featureList - the font's (Typr-parsed) GSUB feature list
     * @param {{values: Object<string, number>, key: string}} settings - feature values (0 = off)
     * @param {string} [lang] - BCP 47
     * @param {() => Uint8Array} [getForms] - Arabic-type joining form per text index (1 isol …
     *        4 medi), asked for only when a joining feature applies
     */
    function substituteRun(buf, text, featureList, settings, lang, getForms) {
      let forms
      if (!GSUB || !featureList) return
      const lookups = plan(GSUB, featureList, scriptTags(text), languageTag(lang), settings)
      for (let l = 0; lookups && l < lookups.length; l++) {
        const { lookup, value, tags, joining } = lookups[l]
        if (joining && !forms && getForms) forms = getForms()
        // The subtables to try at i (null if the lookup doesn't apply there)
        const subsAt = i => {
          const subs = startSubs(lookup, buf.g[i])
          return subs && !skips(lookup, buf.g[i]) &&
            (!joining || (forms && tags.some(t => JOINING[t] === forms[buf.c[i]]))) ? subs : null
        }
        if (lookup.type === 8) {
          for (let i = buf.g.length; i--;) {
            const subs = subsAt(i)
            for (let k = 0; subs && k < subs.length; k++) {
              if (substitute(lookup, subs[k], buf, i, value, 0) >= 0) break
            }
          }
          continue
        }
        for (let i = 0; i < buf.g.length;) {
          const len = buf.g.length, subs = subsAt(i)
          let next = -1
          for (let k = 0; subs && k < subs.length && next < 0; k++) {
            next = substitute(lookup, subs[k], buf, i, value, 0)
          }
          // Continue after the output (at i itself when the glyph was deleted)
          i = next > i || (next === i && buf.g.length < len) ? next : i + 1
        }
      }
    }

    /** GPOS lookup indices the features select (a Set), or null to apply them all (no match). */
    function positioningLookups(text, featureList, settings, lang) {
      if (!GPOS || !featureList) return null
      const p = plan(GPOS, featureList, scriptTags(text), languageTag(lang), settings)
      return p && new Set(p.map(e => e.index))
    }

    return { substituteRun, positioningLookups }
  }
}

