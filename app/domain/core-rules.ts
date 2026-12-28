/**
 * The core rules, summarised: what a summary is, and finding the ones to show.
 * Pure, so the page can filter and search in the browser without asking the
 * server again. The summaries themselves stay on the server
 * (.server/core-rules), because the browser's code is served to anyone and
 * the page is only for people with an account.
 */
import { norm } from "./text"

/** Against the printed core rulebook (June 2026): the same there, there but since changed, or not in it. */
export type InBook = "same" | "changed" | "new"

export interface CoreRule {
  /** `13.11`, or `13.11.01` for a rule under it. The universal updates have letters: `26.a`. */
  readonly num: string
  readonly title: string
  readonly inBook: InBook
  /** The book's page, `10-11` when it runs over; null when it isn't in the book. */
  readonly page: string | null
  readonly text: string
  /** What changed since the book. */
  readonly diff: string | null
  readonly faq: ReadonlyArray<{ readonly q: string; readonly a: string }>
  /** The official rule since this was written: reworded, or gone from the page. Null while the summary is up to date. */
  readonly stale: "changed" | "removed" | null
  /** The rules numbered under this one. */
  readonly subs: ReadonlyArray<CoreRule>
}

export interface CoreChapter {
  readonly id: string
  readonly name: string
  readonly rules: ReadonlyArray<CoreRule>
}

export interface CoreRules {
  /** The version of the online rules the summaries were written from. */
  readonly covers: string
  readonly comparedOn: string
  readonly chapters: ReadonlyArray<CoreChapter>
  /** Official rules with no summary yet. */
  readonly added: ReadonlyArray<{ readonly num: string; readonly title: string }>
  /** Whether anything is stale or added. */
  readonly behind: boolean
  /** The version the official page showed when it was last read. */
  readonly version: string | null
}

/** One rule on the page: itself (`main`), or only some of the rules under it, with its title as their label. */
export interface Hit {
  readonly rule: CoreRule
  readonly main: boolean
  readonly subs: ReadonlyArray<CoreRule>
}

export const countInBook = (chapters: ReadonlyArray<CoreChapter>): Record<InBook, number> => {
  const n = { same: 0, changed: 0, new: 0 }
  for (const c of chapters) for (const r of c.rules) for (const x of [r, ...r.subs]) n[x.inBook]++
  return n
}

/** The rules that pass, chapter by chapter; chapters with none are left out. */
export const rulesWhere = (chapters: ReadonlyArray<CoreChapter>, test: (r: CoreRule) => boolean): Array<{ chapter: CoreChapter; hits: Array<Hit> }> =>
  chapters
    .map((chapter) => ({
      chapter,
      hits: chapter.rules
        .map((rule) => ({ rule, main: test(rule), subs: rule.subs.filter(test) }))
        .filter((h) => h.main || h.subs.length > 0)
    }))
    .filter((c) => c.hits.length > 0)

const RULE_NUMBER = /^\d{1,2}(\.\d{0,2}){0,2}$/

/**
 * Rules matching a search, best first. A rule number finds that rule and those
 * under it (`3.1` is `03.1…`); anything else has to match every word, in the
 * title, the summary or the FAQs, in any order.
 */
export function searchCoreRules(chapters: ReadonlyArray<CoreChapter>, query: string): Array<Hit> {
  const q = query.trim()
  const byNumber = RULE_NUMBER.test(q) && q.includes(".")
  const number = q.replace(/^\d(?=\.)/, "0$&")
  const phrase = norm(q)
  if (!byNumber && !phrase) return []
  const words = phrase.split(" ")

  /** Lower is better; null is no match. */
  const rank = (r: CoreRule): number | null => {
    if (byNumber) return r.num.startsWith(number) ? 0 : null
    const title = norm(r.title)
    const all = [r.num, title, norm(r.text), norm(r.diff), ...r.faq.map((f) => norm(`${f.q} ${f.a}`))].join(" ")
    if (!words.every((w) => all.includes(w))) return null
    return title === phrase ? 0 : title.includes(phrase) ? 1 : all.includes(phrase) ? 2 : 3
  }

  const found: Array<Hit & { readonly rank: number }> = []
  for (const c of chapters) {
    for (const rule of c.rules) {
      const own = rank(rule)
      const subs = rule.subs.map((s) => ({ s, rank: rank(s) })).filter((x): x is { s: CoreRule; rank: number } => x.rank !== null)
      if (own === null && !subs.length) continue
      found.push({ rule, main: own !== null, subs: subs.map((x) => x.s), rank: Math.min(own ?? Infinity, ...subs.map((x) => x.rank)) })
    }
  }
  // a stable sort, so equally good matches stay in the rules' own order
  return found.sort((a, b) => a.rank - b.rank)
}

/** What to paste into an agent connected to the MCP, so it brings the summaries up to date. */
export const updateRequest =
  "Some summaries on Cogitator Core's Core rules page are out of date. Get the rules that have changed with outdated_core_rules, write each a new summary in your own words the way it says, and save it with save_core_rule. Call outdated_core_rules again until nothing is left, then tell me what changed for play."

export const CORE_RULES_URL = "https://40k-rules.warhammer-community.com/en/core-rules"

/** The few summaries whose number the official page has no anchor for. */
const NO_ANCHOR = new Set(["09.05.01", "09.07.01", "09.07.02", "18.04.01", "24.37.01"])

/** Where a rule is on Games Workshop's page, which has an anchor for nearly every number; its parent's for the rest. */
export const officialAnchor = (num: string): string => (NO_ANCHOR.has(num) || /\.[a-z]$/.test(num) ? num.slice(0, num.lastIndexOf(".")) : num)

/** The rule itself on Games Workshop's page. */
export const officialUrl = (num: string): string => `${CORE_RULES_URL}#${officialAnchor(num)}`

/** Is version `a` later than `b`? `v1.10` is later than `v1.9`. */
export function isLater(a: string, b: string): boolean {
  const parts = (v: string) => v.replace(/^v/i, "").split(".").map(Number)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0
  }
  return false
}
