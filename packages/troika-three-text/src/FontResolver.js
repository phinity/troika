import fontParser from "./FontParser.js";
import unicodeFontResolverClientFactory from "../libs/unicode-font-resolver-client.factory.js";
import { defineWorkerModule } from "troika-worker-utils";

/**
 * @typedef {string | {src:string|Array<string>, label?:string, unicodeRange?:string, lang?:string, variations?:Object<string, number>, features?:Object<string, number>}} UserFont
 * `src`: a URL, or one font at several URLs tried in order until one loads (like a CSS @font-face src list)
 * `variations`: a variable font's axis values, e.g. `{wght: 650, wdth: 80}` (see ParsedFont.withVariations)
 * `features`: OpenType features over the defaults, e.g. `{liga: 0, ss01: 1}` (see ParsedFont.withFeatures)
 * `metrics`: CSS @font-face size-adjust / ascent / descent / line-gap overrides (see ParsedFont.withMetrics)
 * @typedef {{[start]: {font: UserFont, color: number|string}}} UserStyle
 */

/**
 * @typedef {ClientOptions} FontResolverOptions
 * @property {Array<UserFont>|UserFont} [fonts]
 * @property {UserStyles} [styleRanges]
 * @property {'normal'|'italic'} [style]
 * @property {'normal'|'bold'|number} [style]
 * @property {string} [unicodeFontsURL]
 * @property {string|Array<string>} [woff2DecoderURL] - see configureTextBuilder
 */

/**
 * @typedef {Object} FontResolverResult
 * @property {Uint8Array} chars
 * @property {Array<ParsedFont & {src:string}>} fonts
 * @property {Array<string>} failed - URLs of stack entries skipped because they failed to load or parse
 */

/**
 * @typedef {function} FontResolver
 * @param {string} text
 * @param {(FontResolverResult) => void} callback
 * @param {FontResolverOptions} [options]
 */

/**
 * Factory for the FontResolver function.
 * @param {FontParser} fontParser
 * @param {{getFontsForString: function, CodePointSet: function}} unicodeFontResolverClient
 * @return {FontResolver}
 */
export function createFontResolver(fontParser, unicodeFontResolverClient) {
  /**
   * Parsed fonts by URL; `false` marks a font that failed to load or parse, so font stacks
   * skip it instead of waiting on it forever.
   * @type {Record<string, ParsedFont|false>}
   */
  const parsedFonts = Object.create(null)

  /**
   * @type {Record<string, Array<(ParsedFont) => void>>}
   */
  const loadingFonts = Object.create(null)

  /**
   * WOFF2 decoders by script URL(s) (see configureTextBuilder's woff2DecoderURL): a classic script,
   * loaded the first time a WOFF2 file is parsed, that defines `self.TroikaWOFF2Decoder`, a
   * function taking the WOFF2 bytes (Uint8Array) and returning the font's TTF/OTF bytes
   * (Uint8Array or ArrayBuffer, or a Promise of one).
   * @type {Record<string, Promise<function>>}
   */
  const woff2Decoders = Object.create(null)

  // One URL, or a list tried in order until one loads.
  function loadWoff2Decoder(urls, i, resolve, reject) {
    const url = urls[i]
    const next = err => i + 1 < urls.length ? loadWoff2Decoder(urls, i + 1, resolve, reject) : reject(err)
    const done = () => typeof self.TroikaWOFF2Decoder === 'function'
      ? resolve(self.TroikaWOFF2Decoder)
      : next(new Error(`${url} did not define self.TroikaWOFF2Decoder`))
    if (typeof importScripts === 'function') { // in the worker
      try {
        importScripts(url)
      } catch (err) {
        return next(err)
      }
      done()
    } else {
      const script = document.createElement('script')
      script.onload = done
      script.onerror = () => next(new Error(`Failure loading ${url}`))
      script.src = url
      document.head.appendChild(script)
    }
  }

  function decodeWoff2(buffer, decoderURL) {
    const urls = [].concat(decoderURL)
    const key = urls.join(' ')
    const decoder = woff2Decoders[key] || (woff2Decoders[key] = new Promise((resolve, reject) =>
      loadWoff2Decoder(urls, 0, resolve, reject)
    ))
    return decoder
      .then(decode => decode(new Uint8Array(buffer)))
      .then(out => out instanceof ArrayBuffer ? out : out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength))
  }

  /**
   * Load a given font url. The callback receives the parsed font, or null on failure.
   */
  function doLoadFont(url, callback, woff2DecoderURL) {
    let done = false
    const onError = err => {
      console.error(`Failure loading font ${url}`, err)
      if (!done) {
        done = true
        callback(null)
      }
    }
    const parse = buffer => {
      let fontObj
      try {
        fontObj = fontParser(buffer)
        fontObj.src = url;
      } catch (e) {
        onError(e)
        return
      }
      done = true
      callback(fontObj)
    }
    try {
      const request = new XMLHttpRequest()
      request.open('get', url, true)
      request.responseType = 'arraybuffer'
      request.onload = function () {
        if (request.status >= 400) {
          onError(new Error(request.statusText))
        }
        else if (request.status > 0) {
          const buffer = request.response
          if (woff2DecoderURL && buffer.byteLength > 4 && new DataView(buffer).getUint32(0) === 0x774F4632) { // 'wOF2'
            decodeWoff2(buffer, woff2DecoderURL).then(parse, onError)
          } else {
            parse(buffer)
          }
        }
      }
      request.onerror = onError
      request.send()
    } catch(err) {
      onError(err)
    }
  }


  /**
   * Load a given font url if needed, invoking a callback when it's loaded. If already
   * loaded, the callback will be called synchronously.
   * @param {string} fontUrl
   * @param {(font: ParsedFont|false) => void} callback - `false` if the font failed
   * @param {string} [woff2DecoderURL]
   */
  function loadFont(fontUrl, callback, woff2DecoderURL) {
    let font = parsedFonts[fontUrl]
    if (font !== undefined) {
      callback(font)
    } else if (loadingFonts[fontUrl]) {
      loadingFonts[fontUrl].push(callback)
    } else {
      loadingFonts[fontUrl] = [callback]
      doLoadFont(fontUrl, fontObj => {
        const result = parsedFonts[fontUrl] = fontObj || false
        const callbacks = loadingFonts[fontUrl]
        delete loadingFonts[fontUrl];
        callbacks.forEach(cb => cb(result))
      }, woff2DecoderURL)
    }
  }

  /**
   * For a given string of text, determine which fonts are required to fully render it and
   * ensure those fonts are loaded.
   */
  return function (text, callback, {
    lang,
    fonts: userFonts = [],
    style = 'normal',
    weight = 'normal',
    styleRanges,
    unicodeFontsURL,
    woff2DecoderURL
  } = {}) {
    const charResolutions = new Uint8Array(text.length);
    const fontResolutions = [];
    // Stack entries skipped because they failed to load or parse (reported as `failed`)
    const failed = []
    if (!text.length) {
      allDone()
    }

    const fontIndices = new Map();
    const fallbackRanges = [] // [[start, end], ...]

    if (style !== 'italic') style = 'normal'
    if (typeof weight !== 'number') {
      weight = weight === 'bold' ? 700 : 400
    }

    if (userFonts && !Array.isArray(userFonts)) {
      userFonts = [userFonts]
    }
    userFonts = userFonts.filter(def => !def.lang || def.lang.test(lang))
    // The default font stack in priority order: the first entry that covers a character
    // (within its unicodeRange) renders it, like a CSS font-family / unicode-range stack.
    // A configured system font (defaultFontURL) comes last, before the Noto fallbacks.
    const defaultFonts = userFonts.filter(def => def.label === 'default')
      .concat(userFonts.filter(def => def.label === 'system'))

    if (userFonts.length) {
      const RESOLVED = 1
      const NEEDS_FALLBACK = 2
      let prevCharResult = 0
      // styleRanges[].font stack active at the current index (null = default stack only).
      // Carried across its run until the next styleRanges entry that sets `font`.
      let styleFonts = null
      // Whether the previous character resolved to the top entry of its stack; only then
      // may the next character reuse that font without walking the stack (a lower entry
      // must not win over a higher one that also covers the character).
      let prevTop = false
      let hitIndex = -1

      // First font in `stack` covering codePoint. Returns the font, null when none covers
      // it, or undefined when a font must load first (resolution resumes at `i` once it
      // has loaded or failed; failed fonts are skipped). An entry's `src` may list one font
      // at several URLs, like a CSS @font-face src list: the first that loads is the font,
      // and later URLs are never loaded for coverage.
      const findInStack = (stack, codePoint, i) => {
        for (let j = 0; j < stack.length; j++) {
          const { src: srcs, unicodeRange, variations, features, metrics } = stack[j]
          if (unicodeRange && !isCodeInRanges(codePoint, unicodeRange)) continue
          const list = Array.isArray(srcs)
          let src = srcs, fontObj = parsedFonts[src]
          for (let k = 0; list && k < srcs.length; k++) {
            fontObj = parsedFonts[src = srcs[k]]
            if (fontObj !== false) break
            if (failed.indexOf(src) < 0) failed.push(src)
          }
          if (fontObj === undefined) {
            loadFont(src, () => resolveUserFonts(i), woff2DecoderURL)
            return undefined
          }
          if (fontObj === false && !list && failed.indexOf(src) < 0) failed.push(src)
          if (fontObj && fontObj.supportsCodePoint(codePoint)) {
            hitIndex = j
            let font = variations && fontObj.withVariations ? fontObj.withVariations(variations) : fontObj
            if (features && font.withFeatures) font = font.withFeatures(features)
            return metrics && font.withMetrics ? font.withMetrics(metrics) : font
          }
        }
        return null
      }

      const resolveUserFonts = (startIndex = 0) => {
        for (let i = startIndex, iLen = text.length; i < iLen; i++) {
          const codePoint = text.codePointAt(i)
          const styleAt = styleRanges && styleRanges[i]
          const fontChange = !!styleAt && styleAt.font !== undefined
          if (fontChange) {
            styleFonts = !styleAt.font ? null
              : typeof styleAt.font === 'string' ? [{ src: styleAt.font }]
              : styleAt.font
          }
          const stack = styleFonts || defaultFonts
          // Carry the previous character's font forward if this is whitespace (a space only
          // when that font has one, as browsers fall back for it: an icon font's missing space
          // would otherwise draw as a 1em .notdef), or if that font came from the top of the
          // active stack and also covers this character.
          const space = i > 0 && /\s/.test(text[i])
          const prevFont = prevCharResult === RESOLVED && fontResolutions[charResolutions[i - 1]]
          if (!fontChange && (
            (space && (codePoint < 0x20 || !prevFont || prevFont.supportsCodePoint(codePoint))) ||
            (prevCharResult === RESOLVED && prevTop && stack.length &&
              (!stack[0].unicodeRange || isCodeInRanges(codePoint, stack[0].unicodeRange)) &&
              fontResolutions[charResolutions[i - 1]].supportsCodePoint(codePoint))
          )) {
            charResolutions[i] = charResolutions[i - 1]
            if (prevCharResult === NEEDS_FALLBACK) {
              fallbackRanges[fallbackRanges.length - 1][1] = i
            }
          } else {
            // styleRanges[].font stack first, then the default stack
            let fontObj = null
            let top = false
            if (styleFonts) {
              fontObj = findInStack(styleFonts, codePoint, i)
              if (fontObj === undefined) return
              top = !!fontObj && hitIndex === 0
            }
            if (!fontObj) {
              fontObj = findInStack(defaultFonts, codePoint, i)
              if (fontObj === undefined) return
              top = !!fontObj && !styleFonts && hitIndex === 0
            }
            // A space no font in the stack has stays in the previous font (no fallback font load)
            if (!fontObj && space && prevFont) fontObj = prevFont
            if (fontObj) {
              let fontIndex = fontIndices.get(fontObj)
              if (typeof fontIndex !== 'number') {
                fontIndex = fontResolutions.length
                fontResolutions.push(fontObj)
                fontIndices.set(fontObj, fontIndex)
              }
              charResolutions[i] = fontIndex
              prevCharResult = RESOLVED
            } else {
              // none of the user fonts matched; needs fallback
              const range = prevCharResult === NEEDS_FALLBACK ?
                fallbackRanges[fallbackRanges.length - 1] :
                (fallbackRanges[fallbackRanges.length] = [i, i])
              range[1] = i
              prevCharResult = NEEDS_FALLBACK
            }
            prevTop = top
          }

          if (codePoint > 0xffff && i + 1 < iLen) {
            charResolutions[i + 1] = charResolutions[i]
            i++
            if (prevCharResult === NEEDS_FALLBACK) {
              fallbackRanges[fallbackRanges.length - 1][1] = i
            }
          }
        }
        resolveFallbacks();
      }
      resolveUserFonts()
    } else {
      fallbackRanges.push([0, text.length - 1])
      resolveFallbacks();
    }

    function resolveFallbacks() {
      if (fallbackRanges.length) {
        // Combine all fallback substrings into a single string for querying
        const fallbackString = fallbackRanges.map(range => text.substring(range[0], range[1] + 1)).join('\n')
        unicodeFontResolverClient.getFontsForString(fallbackString, {
          lang: lang || undefined,
          style,
          weight,
          dataUrl: unicodeFontsURL
        }).then(({fontUrls, chars}) => {
          // Extract results and put them back in the main array
          const fontIndexOffset = fontResolutions.length
          let charIdx = 0;
          fallbackRanges.forEach(range => {
            for (let i = 0, endIdx = range[1] - range[0]; i <= endIdx; i++) {
              charResolutions[range[0] + i] = chars[charIdx++] + fontIndexOffset
            }
            charIdx++ //skip segment separator
          })

          // Load and parse the fallback fonts - avoiding Promise here to prevent polyfills in the worker
          let loadedCount = 0;
          if (!fontUrls.length) {
            allDone();
          } else {
            fontUrls.forEach((url, i) => {
              loadFont(url, fontObj => {
                // A failed fallback font renders its characters with the first resolved font
                fontResolutions[i + fontIndexOffset] = fontObj || fontResolutions[0]
                if (++loadedCount === fontUrls.length) {
                  allDone();
                }
              })
            })
          }
        });
      } else {
        allDone();
      }
    }

    function allDone() {
      callback({
        chars: charResolutions,
        fonts: fontResolutions,
        failed
      })
    }

    function isCodeInRanges(code, ranges) {
      // todo optimize search - CodePointSet from unicode-font-resolver?
      for (let k = 0; k < ranges.length; k++) {
        const [start, end = start] = ranges[k]
        if (start <= code && code <= end) {
          return true
        }
      }
      return false
    }
  }
}

export const fontResolverWorkerModule = /*#__PURE__*/defineWorkerModule({
  name: 'FontResolver',
  dependencies: [
    createFontResolver,
    fontParser,
    unicodeFontResolverClientFactory,
  ],
  init(createFontResolver, fontParser, unicodeFontResolverClientFactory) {
    return createFontResolver(fontParser, unicodeFontResolverClientFactory());
  }
})
