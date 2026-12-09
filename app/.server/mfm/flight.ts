/**
 * Read the text of a Next.js page out of its embedded data, in document order.
 *
 * The Munitorum Field Manual is a Next.js app that streams its content: the
 * raw HTML has the pieces out of order (placeholders filled in by script), so
 * stripping tags gives every unit name first and every price afterwards. The
 * same content is also embedded as React's "flight" payload, a list of rows
 * of JSON that reference each other. Walking that from the root gives the
 * page's text in the order a reader sees it, with no HTML parsing at all.
 *
 * Nothing here knows about points; it turns a page into a list of strings.
 * It knows as little as it can about how Next.js lays its tree out, because
 * that changes between versions (the December 2026 move to
 * 40k-rules.warhammer-community.com changed it, and broke the first reader).
 */

/**
 * `self.__next_f.push([1,"…"])` carries one chunk of the payload as a JS string
 * literal; `[3,"…"]` carries a chunk that isn't valid UTF-8, in base64.
 */
const PUSH = /self\.__next_f\.push\(\[([13]),"((?:[^"\\]|\\.)*)"\]\)/g

const utf8 = new TextEncoder()
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** The page's payload, as the bytes React reads. */
export function flightPayload(html: string): Uint8Array {
  const chunks: Array<Uint8Array> = []
  for (const m of html.matchAll(PUSH)) {
    const s = JSON.parse(`"${m[2]}"`) as string
    chunks.push(m[1] === "1" ? utf8.encode(s) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0)))
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

const NEWLINE = 0x0a
const COLON = 0x3a
const COMMA = 0x2c
const isHex = (b: number) => (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66)
/**
 * Row tags whose body is `<hex byte length>,<bytes>` rather than a line: text
 * (`T`), and the typed arrays and byte-stream chunks React sends binary data as.
 * The list is React's own (ReactFlightClient's processBinaryChunk).
 */
const SIZED = new Set([..."TAOobUSsLlGgMmV"].map((c) => c.charCodeAt(0)))

/**
 * Split a payload into its rows. A row is `<hex id>:<body>`; bodies that are
 * JSON are kept, and the rest (module imports, preload hints, stream markers)
 * are skipped. Text rows (`T<byte length in hex>,<text>`) are kept as strings;
 * binary rows have the same shape and are skipped. Neither ends with a newline,
 * and either may contain them.
 */
export function flightRows(payload: string | Uint8Array): Map<string, unknown> {
  const bytes = typeof payload === "string" ? utf8.encode(payload) : payload
  const rows = new Map<string, unknown>()
  let i = 0
  while (i < bytes.length) {
    if (bytes[i] === NEWLINE) {
      i++
      continue
    }
    let j = i
    while (j < bytes.length && isHex(bytes[j])) j++
    if (bytes[j] !== COLON) break
    const id = decode(bytes.subarray(i, j))
    j++
    if (SIZED.has(bytes[j])) {
      const comma = bytes.indexOf(COMMA, j)
      const length = comma < 0 ? NaN : parseInt(decode(bytes.subarray(j + 1, comma)), 16)
      if (Number.isNaN(length)) break
      const end = comma + 1 + length
      // a binary row (a stream's chunk, a typed array) has nothing a reader would see
      if (bytes[j] === 0x54 /* T */) rows.set(id, decode(bytes.subarray(comma + 1, end)))
      i = end
      continue
    }
    let end = bytes.indexOf(NEWLINE, j)
    if (end < 0) end = bytes.length
    try {
      rows.set(id, JSON.parse(decode(bytes.subarray(j, end))))
    } catch {
      // not a JSON row (I[…] import, HL[…] hint, X/R/C stream markers…): nothing a reader would see
    }
    i = end + 1
  }
  return rows
}

/**
 * A reference to another row, whose content belongs where the reference is:
 * `$L1f` (lazy), `$Q6` (a Map, which is how Next.js now links a route to its
 * child segments), `$W7` (a Set), `$@1a` (a promise), or plain `$5`. One with a
 * path after the id (`$0:t:d:…`) repeats part of a row already read.
 */
const REF = /^\$[LQW@]?([0-9a-f]+)$/

/** Every piece of text in the tree under row 0, in document order. */
export function flightTokens(rows: ReadonlyMap<string, unknown>): Array<string> {
  const tokens: Array<string> = []
  const seen = new Set<string>()
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      const ref = REF.exec(v)
      if (ref) {
        // its content belongs here, once
        if (rows.has(ref[1]) && !seen.has(ref[1])) {
          seen.add(ref[1])
          walk(rows.get(ref[1]))
        }
        return
      }
      // "$…" strings are other kinds of value (undefined, symbols, dates…); a literal leading "$" is written "$$"
      const text = (v.startsWith("$$") ? v.slice(1) : v.startsWith("$") ? "" : v).trim()
      if (text) tokens.push(text)
      return
    }
    if (Array.isArray(v)) {
      // a React element is ["$", type, key, props]: only its children are on the page, not its other props
      if (v[0] === "$" && v.length >= 4 && v[3] && typeof v[3] === "object") walk((v[3] as { children?: unknown }).children)
      else for (const x of v) walk(x)
      return
    }
    // anything else is Next.js's own structure (the route tree, its segments): the page is somewhere inside
    if (v && typeof v === "object") for (const x of Object.values(v)) walk(x)
  }
  walk(rows.get("0"))
  return tokens
}

/** A page's visible text, in reading order. */
export const pageTokens = (html: string): Array<string> => flightTokens(flightRows(flightPayload(html)))
