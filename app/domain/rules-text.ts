/**
 * The reader's own copy of the core rules: text they selected on Games
 * Workshop's page and pasted in, split back into rules by its headings, and
 * laid out for reading. Pure; storing it, and keeping it to the one person it
 * belongs to, is `.server/core-rules/copy.ts`.
 */
import type { CoreChapter, CoreRule, CoreRules } from "./core-rules"

export interface RulesTextEntry {
  /** `13.11`, or `13` for what a chapter says before its first rule. */
  readonly num: string
  readonly title: string
  readonly text: string
}

export interface RulesText {
  /** `v1.7`, when the heading was copied too. */
  readonly version: string | null
  readonly entries: ReadonlyArray<RulesTextEntry>
}

/** `13. Terrain` */
const CHAPTER = /^(\d\d)\. (\S.*)$/
/** `13.11 - Solid`; one rule is headed by its number alone. */
const RULE = /^(\d\d\.\d\d(?:\.\d\d)?)(?: [-–—] (\S.*))?$/
/** The last part has no number on the page; its address there is 26. */
const UPDATES = /^Universal Rules Updates$/i
/** The links under the page, which "select all" brings along. */
const FOOTER = /^(Terms of Website Use|Cookie Notice|Cookies Settings|Privacy Notice)$/i

/**
 * Split pasted text into rules. Numbers on the page only ever go up, so a
 * heading that doesn't is an errata note naming the rule it corrects ("12.08 -
 * Consolidation Move, After Moving"), and stays in the text where it was.
 */
export function parseRulesText(source: string): RulesText {
  const lines = source.replace(/\r\n?/g, "\n").replace(/[\u00a0\u2007\u202f]/g, " ").split("\n").map((l) => l.trimEnd())
  const entries: Array<{ num: string; title: string; lines: Array<string> }> = []
  let version: string | null = null
  for (const raw of lines) {
    const line = raw.trim()
    const at = entries.at(-1)
    if (!at) version ??= line.match(/^v\d+(?:\.\d+)+$/i)?.[0].toLowerCase() ?? null
    if (FOOTER.test(line)) continue
    const heading = UPDATES.test(line) && at ? ["", "26", line] : (line.match(CHAPTER) ?? line.match(RULE))
    if (heading && (!at || heading[1] > at.num)) entries.push({ num: heading[1], title: heading[2] ?? "", lines: [] })
    else at?.lines.push(raw)
  }
  return {
    version,
    entries: entries.map((e) => ({ num: e.num, title: e.title, text: e.lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "") }))
  }
}

/** A chapter's first line repeats its name. */
const withoutTitle = (e: RulesTextEntry) => (e.text.split("\n", 1)[0].trim().toLowerCase() === e.title.toLowerCase() ? e.text.slice(e.text.split("\n", 1)[0].length).trim() : e.text)

/**
 * The full rules in place of their summaries and our FAQs, keeping how each
 * compares with the book. Everything in the copy is there, summarised or not.
 * A rule missing from the copy keeps its summary.
 */
export function withFullText(rules: CoreRules, copy: RulesText, changed: (num: string) => boolean): CoreRules {
  const entries = new Map(copy.entries.map((e) => [e.num, e]))
  const fill = (r: CoreRule): CoreRule => {
    const e = entries.get(r.num)
    const subs = r.subs.map(fill)
    return e?.text ? { ...r, text: "", faq: [], full: e.text, fullStale: changed(r.num), subs } : { ...r, subs }
  }
  const bare = (e: RulesTextEntry): CoreRule => ({
    num: e.num,
    title: e.title || e.num,
    inBook: "new",
    page: null,
    text: "",
    diff: null,
    faq: [],
    stale: null,
    subs: [],
    full: e.text,
    fullStale: changed(e.num)
  })
  const byNumber = (a: { readonly num: string }, b: { readonly num: string }) => (a.num < b.num ? -1 : 1)

  const known = new Set(rules.chapters.flatMap((c) => c.rules.flatMap((r) => [r.num, ...r.subs.map((s) => s.num)])))
  const extra = copy.entries.filter((e) => e.num.includes(".") && !known.has(e.num))
  const names = new Map(rules.chapters.map((c) => [c.id, c.name]))
  for (const e of copy.entries) if (!e.num.includes(".") && !names.has(e.num)) names.set(e.num, e.title)

  const chapters = [...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, name]): CoreChapter => {
    const top = new Map((rules.chapters.find((c) => c.id === id)?.rules ?? []).map((r) => [r.num, fill(r)]))
    for (const e of extra.filter((x) => x.num.startsWith(`${id}.`))) {
      const parent = e.num.split(".").length > 2 ? top.get(e.num.slice(0, e.num.lastIndexOf("."))) : undefined
      if (parent) top.set(parent.num, { ...parent, subs: [...parent.subs, bare(e)].sort(byNumber) })
      else top.set(e.num, bare(e))
    }
    const own = entries.get(id)
    const opening = own ? { ...bare({ ...own, text: withoutTitle(own) }), title: name } : null
    if (!opening?.full) return { id, name, rules: [...top.values()].sort(byNumber) }
    // the universal updates are one text on the page; the summaries had split it up as 26.a, 26.b…
    if (id === "26") return { id, name, rules: [opening] }
    return { id, name, rules: [...top.values()].sort(byNumber), intro: { ...opening, inBook: "same" } }
  })
  return { ...rules, chapters }
}

export type Block =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "text"; readonly lines: ReadonlyArray<string> }
  | { readonly kind: "table"; readonly rows: ReadonlyArray<ReadonlyArray<string>> }

/** Capitals with no sentence in them, as the page sets its small headings. */
const isHeading = (l: string) => /^(FAQs|Errata)$/.test(l) || (/^[A-Z][A-Z ,/’'&?-]{5,70}$/.test(l) && !/[,/]$/.test(l))

/** A rule's text as headings, paragraphs and tables. Pasted text has lost its formatting, but not its lines. */
export function layOut(text: string): Array<Block> {
  const blocks: Array<Block> = []
  for (const part of text.split(/\n\s*\n/)) {
    let lines: Array<string> = []
    let rows: Array<Array<string>> = []
    const flush = () => {
      if (lines.length) blocks.push({ kind: "text", lines })
      if (rows.length) blocks.push({ kind: "table", rows })
      lines = []
      rows = []
    }
    for (const line of part.split("\n")) {
      const l = line.trim()
      if (line.includes("\t")) {
        if (lines.length) flush()
        rows.push(line.split("\t").map((c) => c.trim()))
      } else if (!l) continue
      else if (isHeading(l)) {
        flush()
        blocks.push({ kind: "heading", text: l })
      } else {
        if (rows.length) flush()
        lines.push(l)
      }
    }
    flush()
  }
  return blocks
}
