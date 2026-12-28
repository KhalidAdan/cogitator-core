/**
 * The core rules summaries, read from `rules.txt`.
 *
 * Each is a short summary in our own words, with the number of the rule it
 * summarises: not Games Workshop's text, which the page links to instead.
 *
 * When the online rules change, the owner's agent rewrites the summaries that
 * need it through the MCP, and those are kept in the database (summaries.ts).
 * To change the ones here instead, edit `rules.txt`, change COVERS and
 * COMPARED_ON, and run `npm run core-rules:fetch -- --accept`, which records
 * the official text they now match. One line each, fields split by `|`:
 *
 *     #01|Core concepts                         a chapter
 *     =|01.01|Armies|8|summary                  a rule that's the same in the book, and its page
 *     !|01.02.03|Title|88|summary|difference    one that has changed since the book
 *     +|01.01.01|You||summary                   one that isn't in the book
 *     ?|question|answer                         a FAQ on the rule above
 *
 * A three-part number goes under the two-part rule before it.
 */
import type { CoreChapter, CoreRule, InBook } from "~/domain/core-rules"
import text from "./rules.txt?raw"

/** The version of the online rules the summaries were written from, as the official page shows it. */
export const COVERS = "v1.7"
const COMPARED_ON = "28 December 2026"

const IN_BOOK: Record<string, InBook> = { "=": "same", "!": "changed", "+": "new" }

type Building = Omit<CoreRule, "faq" | "subs"> & { faq: Array<{ q: string; a: string }>; subs: Array<Building> }

export function parseCoreRules(source: string): Array<CoreChapter> {
  const chapters: Array<{ id: string; name: string; rules: Array<Building> }> = []
  let last: Building | undefined
  source.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return
    const bad = (why: string) => new Error(`rules.txt line ${i + 1}: ${why}`)
    const [kind, ...f] = line.split("|")
    if (kind.startsWith("#")) {
      chapters.push({ id: kind.slice(1), name: f[0], rules: [] })
      last = undefined
      return
    }
    if (kind === "?") {
      if (!last || f.length !== 2) throw bad("a FAQ needs a question and an answer, under a rule")
      last.faq.push({ q: f[0], a: f[1] })
      return
    }
    const inBook = IN_BOOK[kind]
    const chapter = chapters.at(-1)
    const [num, title, page, summary, diff] = f
    if (!inBook || !chapter) throw bad("not a chapter, a rule or a FAQ")
    if (!num?.startsWith(`${chapter.id}.`) || !title || !summary) throw bad("a rule needs its chapter’s number, a title and a summary")
    if ((inBook === "new") === !!page) throw bad("a rule has a page exactly when it’s in the book")
    if ((inBook === "changed") !== !!diff) throw bad("a rule says what’s different exactly when it has changed")
    last = { num, title, inBook, page: page || null, text: summary, diff: diff || null, faq: [], stale: null, subs: [] }
    if (num.split(".").length > 2) {
      const parent = chapter.rules.at(-1)
      if (!parent || !num.startsWith(`${parent.num}.`)) throw bad(`${num} isn’t under the rule it follows`)
      parent.subs.push(last)
    } else chapter.rules.push(last)
  })
  return chapters
}

export const coreRules = { covers: COVERS, comparedOn: COMPARED_ON, chapters: parseCoreRules(text) }
