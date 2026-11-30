/**
 * A factory wrapper parsing a font file using Typr.
 * Also adds support for WOFF files, and variable font instances (see FontVariations.js).
 */

import typrFactory from '../libs/typr.factory.js'
import woff2otfFactory from '../libs/woff2otf.factory.js'
import fontVariationsFactory from './FontVariations.js'
import openTypeLayoutFactory from './OpenTypeLayout.js'
import glyphOverlapsFactory from './GlyphOverlaps.js'
import { defineWorkerModule } from 'troika-worker-utils'

/**
 * @typedef ParsedFont
 * @property {number} ascender
 * @property {number} descender
 * @property {number} xHeight
 * @property {(number) => boolean} supportsCodePoint
 * @property {(text:string, fontSize:number, letterSpacing:number, callback, lang?:string) => number} forEachGlyph
 *           - shapes the text (OpenType features; `lang` is BCP 47) and calls back for each glyph
 * @property {number} lineGap
 * @property {number} capHeight
 * @property {number} unitsPerEm
 * @property {Array<{tag:string, min:number, default:number, max:number}>} [axes] - a variable font's axes
 * @property {(variations: Object<string, number>) => ParsedFont} [withVariations] - a variable font's
 *           instance at the given axis values (e.g. `{wght: 650}`): unknown axes are ignored and
 *           values clamped to the axis range. Instances are cached; each has its own `src` key.
 * @property {(features: Object<string, number>) => ParsedFont} withFeatures - the font shaping with
 *           these OpenType features (CSS font-feature-settings: tag → 0 off, 1 on, n alternate n)
 *           over the defaults; same glyphs and `src`. Cached.
 * @property {(metrics: {sizeAdjust?: number, ascent?: number, descent?: number, lineGap?: number}) => ParsedFont} withMetrics
 *           - the font with CSS @font-face size-adjust (factor) and ascent / descent / line-gap
 *           overrides (fractions of the font size); same glyphs and `src`. Cached.
 */

/**
 * @typedef {(buffer: ArrayBuffer) => ParsedFont} FontParser
 */

/**
 * @returns {FontParser}
 */
function parserFactory(Typr, woff2otf, readVariations, readLayout, removeOverlaps) {
  // GSUB is applied by OpenTypeLayout.js, which reads its lookups itself: Typr only needs to
  // provide the feature list (which FeatureVariations swaps for a variable font instance)
  Typr.GSUB.parse = (data, offset) => ({ featureList: readLayout.featureList(data, offset) })

  const cmdArgLengths = {
    M: 2,
    L: 2,
    Q: 4,
    C: 6,
    Z: 0
  }

  // {joinType: "skip+step,..."}
  const joiningTypeRawData = {"C":"18g,ca,368,1kz","D":"17k,6,2,2+4,5+c,2+6,2+1,10+1,9+f,j+11,2+1,a,2,2+1,15+2,3,j+2,6+3,2+8,2,2,2+1,w+a,4+e,3+3,2,3+2,3+5,23+w,2f+4,3,2+9,2,b,2+3,3,1k+9,6+1,3+1,2+2,2+d,30g,p+y,1,1+1g,f+x,2,sd2+1d,jf3+4,f+3,2+4,2+2,b+3,42,2,4+2,2+1,2,3,t+1,9f+w,2,el+2,2+g,d+2,2l,2+1,5,3+1,2+1,2,3,6,16wm+1v","R":"17m+3,2,2,6+3,m,15+2,2+2,h+h,13,3+8,2,2,3+1,2,p+1,x,5+4,5,a,2,2,3,u,c+2,g+1,5,2+1,4+1,5j,6+1,2,b,2+2,f,2+1,1s+2,2,3+1,7,1ez0,2,2+1,4+4,b,4,3,b,42,2+2,4,3,2+1,2,o+3,ae,ep,x,2o+2,3+1,3,5+1,6","L":"x9u,jff,a,fd,jv","T":"4t,gj+33,7o+4,1+1,7c+18,2,2+1,2+1,2,21+a,2,1b+k,h,2u+6,3+5,3+1,2+3,y,2,v+q,2k+a,1n+8,a,p+3,2+8,2+2,2+4,18+2,3c+e,2+v,1k,2,5+7,5,4+6,b+1,u,1n,5+3,9,l+1,r,3+1,1m,5+1,5+1,3+2,4,v+1,4,c+1,1m,5+4,2+1,5,l+1,n+5,2,1n,3,2+3,9,8+1,c+1,v,1q,d,1f,4,1m+2,6+2,2+3,8+1,c+1,u,1n,3,7,6+1,l+1,t+1,1m+1,5+3,9,l+1,u,21,8+2,2,2j,3+6,d+7,2r,3+8,c+5,23+1,s,2,2,1k+d,2+4,2+1,6+a,2+z,a,2v+3,2+5,2+1,3+1,q+1,5+2,h+3,e,3+1,7,g,jk+2,qb+2,u+2,u+1,v+1,1t+1,2+6,9,3+a,a,1a+2,3c+1,z,3b+2,5+1,a,7+2,64+1,3,1n,2+6,2,2,3+7,7+9,3,1d+d,1,1+1,1s+3,1d,2+4,2,6,15+8,d+1,x+3,3+1,2+2,1l,2+1,4,2+2,1n+7,3+1,49+2,2+c,2+6,5,7,4+1,5j+1l,2+4,ek,3+1,r+4,1e+4,6+5,2p+c,1+3,1,1+2,1+b,2db+2,3y,2p+v,ff+3,30+1,n9x,1+2,2+9,x+1,29+1,7l,4,5,q+1,6,48+1,r+h,e,13+7,q+a,1b+2,1d,3+3,3+1,14,1w+5,3+1,3+1,d,9,1c,1g,2+2,3+1,6+1,2,17+1,9,6n,3,5,fn5,ki+f,h+f,5s,6y+2,ea,6b,46+4,1af+2,2+1,6+3,15+2,5,4m+1,fy+3,as+1,4a+a,4x,1j+e,1l+2,1e+3,3+1,1y+2,11+4,2+7,1r,d+1,1h+8,b+3,3,2o+2,3,2+1,7,4h,4+7,m+1,1m+1,4,12+6,4+4,5g+7,3+2,2,o,2d+5,2,5+1,2+1,6n+3,7+1,2+1,s+1,2e+7,3,2+1,2z,2,3+5,2,2u+2,3+3,2+4,78+8,2+1,75+1,2,5,41+3,3+1,5,x+9,15+5,3+3,9,a+5,3+2,1b+c,2+1,bb+6,2+5,2,2b+l,3+6,2+1,2+1,3f+5,4,2+1,2+6,2,21+1,4,2,9o+1,470+8,at4+4,1o+6,t5,1s+3,2a,f5l+1,2+3,43o+2,a+7,1+7,3+6,v+3,45+2,1j0+1i,5+1d,9,f,n+4,2+e,11t+6,2+g,3+6,2+1,2+4,7a+6,c6+3,15t+6,32+6,1,gzau,v+2n,3l+6n"}

  const JT_LEFT = 1, //indicates that a character joins with the subsequent character, but does not join with the preceding character.
    JT_RIGHT = 2, //indicates that a character joins with the preceding character, but does not join with the subsequent character.
    JT_DUAL = 4, //indicates that a character joins with the preceding character and joins with the subsequent character.
    JT_TRANSPARENT = 8, //indicates that the character does not join with adjacent characters and that the character must be skipped over when the shaping engine is evaluating the joining positions in a sequence of characters. When a JT_TRANSPARENT character is encountered in a sequence, the JOINING_TYPE of the preceding character passes through. Diacritical marks are frequently assigned this value.
    JT_JOIN_CAUSING = 16, //indicates that the character forces the use of joining forms with the preceding and subsequent characters. Kashidas and the Zero Width Joiner (U+200D) are both JOIN_CAUSING characters.
    JT_NON_JOINING = 32 //indicates that a character does not join with the preceding or with the subsequent character.,

  let joiningTypeMap
  function getCharJoiningType(ch) {
    if (!joiningTypeMap) {
      const m = {
        R: JT_RIGHT,
        L: JT_LEFT,
        D: JT_DUAL,
        C: JT_JOIN_CAUSING,
        U: JT_NON_JOINING,
        T: JT_TRANSPARENT
      }
      joiningTypeMap = new Map()
      for (let type in joiningTypeRawData) {
        let lastCode = 0
        joiningTypeRawData[type].split(',').forEach(range => {
          let [skip, step] = range.split('+')
          skip = parseInt(skip,36)
          step = step ? parseInt(step, 36) : 0
          joiningTypeMap.set(lastCode += skip, m[type])
          for (let i = step; i--;) {
            joiningTypeMap.set(++lastCode, m[type])
          }
        })
      }
    }
    return joiningTypeMap.get(ch) || JT_NON_JOINING
  }

  const ISOL = 1, INIT = 2, FINA = 3, MEDI = 4

  function detectJoiningForms(str) {
    // This implements the algorithm described here:
    // https://github.com/n8willis/opentype-shaping-documents/blob/master/opentype-shaping-arabic-general.md
    const joiningForms = new Uint8Array(str.length)
    let prevJoiningType = JT_NON_JOINING
    let prevForm = ISOL
    let prevIndex = -1
    for (let i = 0; i < str.length; i++) {
      const code = str.codePointAt(i)
      let joiningType = getCharJoiningType(code) | 0
      let form = ISOL
      if (joiningType & JT_TRANSPARENT) {
        continue
      }
      if (prevJoiningType & (JT_LEFT | JT_DUAL | JT_JOIN_CAUSING)) {
        if (joiningType & (JT_RIGHT | JT_DUAL | JT_JOIN_CAUSING)) {
          form = FINA
          // isol->init, fina->medi
          if (prevForm === ISOL || prevForm === FINA) {
            joiningForms[prevIndex]++
          }
        }
        else if (joiningType & (JT_LEFT | JT_NON_JOINING)) {
          // medi->fina, init->isol
          if (prevForm === INIT || prevForm === MEDI) {
            joiningForms[prevIndex]--
          }
        }
      }
      else if (prevJoiningType & (JT_RIGHT | JT_NON_JOINING)) {
        // medi->fina, init->isol
        if (prevForm === INIT || prevForm === MEDI) {
          joiningForms[prevIndex]--
        }
      }
      prevForm = joiningForms[i] = form
      prevJoiningType = joiningType
      prevIndex = i
      if (code > 0xffff) i++
    }
    // console.log(str.split('').map(ch => ch.codePointAt(0).toString(16)))
    // console.log(str.split('').map(ch => getCharJoiningType(ch.codePointAt(0))))
    return joiningForms
  }

  // Glyphs for a run of text, with the OpenType substitutions its features select applied
  // (OpenTypeLayout.js): {g: glyph ids, c: text index of each glyph's character}
  // Like browsers, a character the font lacks is drawn from its canonical decomposition when the
  // font has all of its parts (İ → I + ◌̇), and a base + combining mark from their composition
  // when the font has that (e + ◌́ → é).
  const MARK = /\p{M}/u
  const charAt = (str, i) => String.fromCodePoint(str.codePointAt(i))
  // HarfBuzz's modified combining classes: Hebrew points (dagesh before vowels), Arabic harakat
  // (shadda first)
  const MODIFIED_CLASSES = {
    0x5b0: 22, 0x5b1: 15, 0x5b2: 16, 0x5b3: 17, 0x5b4: 23, 0x5b5: 18, 0x5b6: 19, 0x5b7: 20, 0x5b8: 21,
    0x5b9: 14, 0x5ba: 14, 0x5bb: 24, 0x5bc: 12, 0x5bd: 25, 0x5bf: 13, 0x5c1: 10, 0x5c2: 11, 0x5c7: 21,
    0x64b: 28, 0x64c: 29, 0x64d: 30, 0x64e: 31, 0x64f: 32, 0x650: 33, 0x651: 27, 0x652: 34
  }
  // Whether mark m2 goes before mark m1
  function marksSwap(m1, m2) {
    if (!MARK.test(m1) || !MARK.test(m2)) return false
    const a = MODIFIED_CLASSES[m1.codePointAt(0)], b = MODIFIED_CLASSES[m2.codePointAt(0)]
    return a && b ? b < a : ('a' + m1 + m2).normalize('NFD') === 'a' + m2 + m1
  }
  function stringToGlyphs (font, str, layout, settings, lang) {
    const buf = { g: [], c: [] }
    const glyph = ch => Typr.U.codeToGlyph(font, ch.codePointAt(0))
    for (let i = 0, base = -1; i < str.length; i++) {
      const cc = str.codePointAt(i)
      const ch = String.fromCodePoint(cc)
      let gid = glyph(ch)
      if (base >= 0 && MARK.test(ch)) {
        const seq = str.slice(buf.c[base], i + ch.length), composed = seq.normalize('NFC')
        const cgid = composed !== seq && Array.from(composed).length === 1 && glyph(composed)
        if (cgid) {
          buf.g[base] = cgid
          if (cc > 0xffff) i++
          continue
        }
      }
      const parts = gid ? null : ch.normalize('NFD')
      if (parts && parts !== ch && Array.from(parts).every(glyph)) {
        Array.from(parts).forEach(p => { buf.g.push(glyph(p)); buf.c.push(i) })
        base = -1
      } else {
        base = MARK.test(ch) ? base : buf.g.length
        buf.g.push(gid)
        buf.c.push(i)
      }
      if (cc > 0xffff) i++
    }
    // Combining marks in the order browsers' shaper gives them: canonical order (as NFD orders
    // them), with HarfBuzz's modified classes for Hebrew and Arabic points (a stable sort; each
    // glyph keeps its own text index)
    for (let i = 1; i < buf.g.length; i++) {
      for (let j = i; j > 0 && marksSwap(charAt(str, buf.c[j - 1]), charAt(str, buf.c[j])); j--) {
        const g = buf.g[j], c = buf.c[j]
        buf.g[j] = buf.g[j - 1]; buf.c[j] = buf.c[j - 1]
        buf.g[j - 1] = g; buf.c[j - 1] = c
      }
    }
    if (layout) {
      layout.substituteRun(buf, str, font.GSUB && font.GSUB.featureList, settings, lang, () => detectJoiningForms(str))
    }
    return buf
  }

  // Calculate advances and x/y offsets for each glyph, e.g. kerning and mark
  // attachments. This is a more complete version of Typr.U.getPairAdjustment
  // and should become an upstream replacement eventually. `vi` is a variable font instance;
  // `enabled` the GPOS lookups the run's features select (null: all).
  function calcGlyphPositions(font, glyphIds, vi, enabled) {
    const positions = new Float32Array(glyphIds.length * 3); // [offsetX, offsetY, advanceX, ...]
    // Anchor coordinate (k: 0 x, 1 y) with its variation delta
    const anchor = (a, k) => (k ? a.y : a.x) + (vi ? vi.device(a, k) : 0)
    let glyphIndex = 0;
    for (; glyphIndex < glyphIds.length; glyphIndex++) {
      const glyphId = glyphIds[glyphIndex]
      if (glyphId === -1) continue;

      positions[glyphIndex * 3 + 2] = vi ? vi.advance(glyphId) : font.hmtx.aWidth[glyphId]; // populate advanceX in...advance.

      const gpos = font.GPOS;
      if (gpos) {
        const llist = gpos.lookupList;
        for (let i = 0; i < llist.length; i++) {
          if (enabled && !enabled.has(i)) continue
          const lookup = llist[i];
          for (let j = 0; j < lookup.tabs.length; j++) {
            const tab = lookup.tabs[j];
            // Single char placement
            if (lookup.ltype === 1) {
              const ind = Typr._lctf.coverageIndex(tab.coverage, glyphId);
              if (ind !== -1 && tab.pos) {
                applyValueRecord(tab.pos, glyphIndex)
                break
              }
            }
            // Pairs (kerning)
            else if (lookup.ltype === 2) {
              let adj = null;
              let prevGlyphIndex = getPrevGlyphIndex()
              if (prevGlyphIndex !== -1) {
                const coverageIndex = Typr._lctf.coverageIndex(tab.coverage, glyphIds[prevGlyphIndex]);
                if (coverageIndex !== -1) {
                  if (tab.fmt === 1) {
                    const right = tab.pairsets[coverageIndex];
                    for (let k = 0; k < right.length; k++) {
                      if (right[k].gid2 === glyphId) adj = right[k];
                    }
                  } else if (tab.fmt === 2) {
                    const c1 = Typr.U._getGlyphClass(glyphIds[prevGlyphIndex], tab.classDef1);
                    const c2 = Typr.U._getGlyphClass(glyphId, tab.classDef2);
                    adj = tab.matrix[c1][c2];
                  }
                  if (adj) {
                    if (adj.val1) applyValueRecord(adj.val1, prevGlyphIndex)
                    if (adj.val2) applyValueRecord(adj.val2, glyphIndex)
                    break
                  }
                }
              }
            }
            // Mark to base
            else if (lookup.ltype === 4) {
              const markArrIndex = Typr._lctf.coverageIndex(tab.markCoverage, glyphId);
              if (markArrIndex !== -1) {
                const baseGlyphIndex = getPrevGlyphIndex(isBaseGlyph);
                const baseArrIndex = baseGlyphIndex === -1 ? -1 : Typr._lctf.coverageIndex(tab.baseCoverage, glyphIds[baseGlyphIndex])
                if (baseArrIndex !== -1) {
                  const markRecord = tab.markArray[markArrIndex];
                  const baseAnchor = tab.baseArray[baseArrIndex][markRecord.markClass];
                  positions[glyphIndex * 3] = anchor(baseAnchor, 0) - anchor(markRecord, 0) + positions[baseGlyphIndex * 3] - positions[baseGlyphIndex * 3 + 2]
                  positions[glyphIndex * 3 + 1] = anchor(baseAnchor, 1) - anchor(markRecord, 1) + positions[baseGlyphIndex * 3 + 1];
                  break;
                }
              }
            }
            // Mark to mark
            else if (lookup.ltype === 6) {
              const mark1ArrIndex = Typr._lctf.coverageIndex(tab.mark1Coverage, glyphId);
              if (mark1ArrIndex !== -1) {
                const prevGlyphIndex = getPrevGlyphIndex();
                if (prevGlyphIndex !== -1) {
                  const prevGlyphId = glyphIds[prevGlyphIndex]
                  if (getGlyphClass(font, prevGlyphId) === 3) { // only check mark glyphs
                    const mark2ArrIndex = Typr._lctf.coverageIndex(tab.mark2Coverage, prevGlyphId)
                    if (mark2ArrIndex !== -1) {
                      const mark1Record = tab.mark1Array[mark1ArrIndex];
                      const mark2Anchor = tab.mark2Array[mark2ArrIndex][mark1Record.markClass];
                      positions[glyphIndex * 3] = anchor(mark2Anchor, 0) - anchor(mark1Record, 0) + positions[prevGlyphIndex * 3] - positions[prevGlyphIndex * 3 + 2];
                      positions[glyphIndex * 3 + 1] = anchor(mark2Anchor, 1) - anchor(mark1Record, 1) + positions[prevGlyphIndex * 3 + 1];
                      break;
                    }
                  }
                }
              }
            }
          }
        }
      }
      // Check kern table if no GPOS
      else if (font.kern && !font.cff) {
        const prevGlyphIndex = getPrevGlyphIndex();
        if (prevGlyphIndex !== -1) {
          const ind1 = font.kern.glyph1.indexOf(glyphIds[prevGlyphIndex]);
          if (ind1 !== -1) {
            const ind2 = font.kern.rval[ind1].glyph2.indexOf(glyphId);
            if (ind2 !== -1) {
              positions[prevGlyphIndex * 3 + 2] += font.kern.rval[ind1].vals[ind2];
            }
          }
        }
      }
    }

    return positions;

    function getPrevGlyphIndex(filter) {
      for (let i = glyphIndex - 1; i >=0; i--) {
        if (glyphIds[i] !== -1 && (!filter || filter(glyphIds[i]))) {
          return i
        }
      }
      return -1;
    }

    function isBaseGlyph(glyphId) {
      return getGlyphClass(font, glyphId) === 1;
    }

    function applyValueRecord(source, gi) {
      for (let i = 0; i < 3; i++) {
        positions[gi * 3 + i] += (source[i] || 0) + (vi ? vi.device(source, i) : 0)
      }
    }
  }

  function getGlyphClass(font, glyphId) {
    const classDef = font.GDEF && font.GDEF.glyphClassDef
    return classDef ? Typr.U._getGlyphClass(glyphId, classDef) : 0;
  }

  function firstNum(...args) {
    for (let i = 0; i < args.length; i++) {
      if (typeof args[i] === 'number') {
        return args[i]
      }
    }
  }

  /**
   * @param typrFont
   * @param [vi] - a variable font instance (FontVariations.js)
   * @returns ParsedFont
   */
  // OpenType layout readers by Typr font (an instance shares its base font's)
  const layouts = new WeakMap()
  const defaultSettings = readLayout.featureSettings(null)

  function wrapFontObj(typrFont, vi) {
    const glyphMap = Object.create(null)
    const variations = !vi && readVariations(typrFont)
    // A variable font shapes at its default location with the feature variations that match there
    const defaultInstance = variations && variations.instance({})
    const shapingFont = vi ? vi.font : defaultInstance ? defaultInstance.font : typrFont
    let layout = layouts.get(typrFont)
    if (layout === undefined) layouts.set(typrFont, layout = readLayout(typrFont))

    const os2 = typrFont['OS/2']
    const hhea = typrFont.hhea
    const unitsPerEm = typrFont.head.unitsPerEm
    // An OS/2 metric with its MVAR delta
    const os2Metric = (name, tag) => os2 && typeof os2[name] === 'number' ? os2[name] + (vi ? vi.metric(tag) : 0) : undefined
    // Vertical metrics as browsers take them: the hhea table, or OS/2's typo values when the font
    // asks for them (fsSelection USE_TYPO_METRICS) or has no usable hhea (Chrome-verified: Tinos'
    // line-height: normal is its hhea 1.15em, not its typo 1.06em). MVAR deltas apply either way.
    const useTypo = !hhea || !hhea.ascender || (os2 && os2.fsSelection & 0x80)
    const vmetric = (typoName, hheaName, tag) => useTypo ? os2Metric(typoName, tag)
      : hhea[hheaName] + (vi ? vi.metric(tag) : 0)
    const ascender = firstNum(vmetric('sTypoAscender', 'ascender', 'hasc'), os2Metric('sTypoAscender', 'hasc'), unitsPerEm)

    /** @type ParsedFont */
    const fontObj = {
      unitsPerEm,
      ascender,
      descender: firstNum(vmetric('sTypoDescender', 'descender', 'hdsc'), os2Metric('sTypoDescender', 'hdsc'), 0),
      capHeight: firstNum(os2Metric('sCapHeight', 'cpht'), ascender),
      xHeight: firstNum(os2Metric('sxHeight', 'xhgt'), ascender),
      lineGap: firstNum(vmetric('sTypoLineGap', 'lineGap', 'hlgp'), os2Metric('sTypoLineGap', 'hlgp'), 0),
      supportsCodePoint(code) {
        return Typr.U.codeToGlyph(typrFont, code) > 0
      },
      forEachGlyph: forEachGlyphWith(defaultSettings),
    }

    // forEachGlyph shaping with the given feature settings (OpenTypeLayout featureSettings)
    function forEachGlyphWith(settings) {
      return function forEachGlyph(text, fontSize, letterSpacing, callback, lang) {
        let penX = 0
        const fontScale = 1 / fontObj.unitsPerEm * fontSize

        const buf = stringToGlyphs(shapingFont, text, layout, settings, lang)
        const glyphIds = buf.g
        const gpos = shapingFont.GPOS
        const positions = calcGlyphPositions(shapingFont, glyphIds, vi,
          layout && layout.positioningLookups(text, gpos && gpos.featureList, settings, lang))

        glyphIds.forEach((glyphId, i) => {
          // Each glyph keeps the text index of its character (a ligature: its first one)
          const charIndex = buf.c[i]
          let glyphObj = glyphMap[glyphId]
          if (!glyphObj) {
            const {cmds, crds} = vi ? vi.glyphPath(glyphId) : Typr.U.glyphToPath(typrFont, glyphId)
            // Overlapping contours (most variable fonts) as the outline of their union, so the
            // SDF has no edges inside the ink (GlyphOverlaps.js); extents stay the original's
            const outline = (removeOverlaps && removeOverlaps(cmds, crds, unitsPerEm)) || {cmds, crds}

            // Build path string
            let path = ''
            let crdsIdx = 0
            for (let i = 0, len = outline.cmds.length; i < len; i++) {
              const numArgs = cmdArgLengths[outline.cmds[i]]
              path += outline.cmds[i]
              for (let j = 1; j <= numArgs; j++) {
                path += (j > 1 ? ',' : '') + outline.crds[crdsIdx++]
              }
            }

            // Find extents - Glyf gives this in metadata but not CFF, and Typr doesn't
            // normalize the two, so it's simplest just to iterate ourselves.
            let xMin, yMin, xMax, yMax
            if (crds.length) {
              xMin = yMin = Infinity
              xMax = yMax = -Infinity
              for (let i = 0, len = crds.length; i < len; i += 2) {
                let x = crds[i]
                let y = crds[i + 1]
                if (x < xMin) xMin = x
                if (y < yMin) yMin = y
                if (x > xMax) xMax = x
                if (y > yMax) yMax = y
              }
            } else {
              xMin = xMax = yMin = yMax = 0
            }

            glyphObj = glyphMap[glyphId] = {
              index: glyphId,
              advanceWidth: vi ? vi.advance(glyphId) : typrFont.hmtx.aWidth[glyphId],
              xMin,
              yMin,
              xMax,
              yMax,
              path,
            }
          }

          callback.call(
            null,
            glyphObj,
            penX + positions[i * 3] * fontScale,
            positions[i * 3 + 1] * fontScale,
            charIndex
          )

          penX += positions[i * 3 + 2] * fontScale
          if (letterSpacing) {
            penX += letterSpacing * fontSize
          }
        })

        return penX
      }
    }

    // CSS @font-face metric descriptors: size-adjust (a factor), ascent-override,
    // descent-override, line-gap-override (fractions of the font size). A view of `this`, so it
    // keeps a variable instance's axes and a withFeatures view's features.
    const metricViews = new WeakMap()
    fontObj.withMetrics = function (metrics) {
      if (!metrics) return this
      const key = ['sizeAdjust', 'ascent', 'descent', 'lineGap'].map(k => metrics[k] == null ? '' : metrics[k]).join()
      let byKey = metricViews.get(this)
      if (!byKey) metricViews.set(this, byKey = new Map())
      let view = byKey.get(key)
      if (!view) {
        const props = { metricsKey: { value: key } }
        if (metrics.sizeAdjust != null) props.sizeAdjust = { value: metrics.sizeAdjust }
        if (metrics.ascent != null) props.ascender = { value: metrics.ascent * unitsPerEm }
        if (metrics.descent != null) props.descender = { value: -metrics.descent * unitsPerEm }
        if (metrics.lineGap != null) props.lineGap = { value: metrics.lineGap * unitsPerEm }
        byKey.set(key, view = Object.create(this, props))
      }
      return view
    }

    const featureViews = new Map()
    fontObj.withFeatures = features => {
      const settings = readLayout.featureSettings(features)
      if (!settings.key) return fontObj
      let view = featureViews.get(settings.key)
      if (!view) {
        featureViews.set(settings.key, view = Object.create(fontObj, { forEachGlyph: { value: forEachGlyphWith(settings) } }))
      }
      return view
    }

    if (variations) {
      fontObj.axes = variations.axes
      fontObj.withVariations = settings => {
        const inst = variations.instance(settings)
        if (!inst) return fontObj
        if (!inst.fontObj) {
          inst.fontObj = wrapFontObj(typrFont, inst)
          inst.fontObj.src = fontObj.src + '#' + inst.key
        }
        return inst.fontObj
      }
    }

    return fontObj
  }

  /**
   * @type FontParser
   */
  return function parse(buffer) {
    // Look to see if we have a WOFF file and convert it if so:
    const peek = new Uint8Array(buffer, 0, 4)
    const tag = Typr._bin.readASCII(peek, 0, 4)
    if (tag === 'wOFF') {
      buffer = woff2otf(buffer)
    } else if (tag === 'wOF2') {
      throw new Error('woff2 fonts need configureTextBuilder({ woff2DecoderURL })')
    }
    const typrFont = Typr.parse(buffer)[0]
    if (!typrFont.glyf && !typrFont.CFF) {
      throw new Error('No glyf or CFF outlines (CFF2 fonts are not supported)')
    }
    return wrapFontObj(typrFont)
  }
}


const workerModule = /*#__PURE__*/defineWorkerModule({
  name: 'Typr Font Parser',
  dependencies: [typrFactory, woff2otfFactory, fontVariationsFactory, openTypeLayoutFactory, glyphOverlapsFactory, parserFactory],
  init(typrFactory, woff2otfFactory, fontVariationsFactory, openTypeLayoutFactory, glyphOverlapsFactory, parserFactory) {
    const Typr = typrFactory()
    const woff2otf = woff2otfFactory()
    return parserFactory(Typr, woff2otf, fontVariationsFactory(Typr), openTypeLayoutFactory(), glyphOverlapsFactory())
  }
})


export default workerModule
