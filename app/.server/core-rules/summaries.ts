/**
 * The summaries as the site shows them: the ones in `rules.txt`, with any
 * rewritten since through the MCP on top, each marked if the official rule has
 * moved on from the text it was written from.
 */
import { DateTime, Effect } from "effect"
import { SqlClient } from "effect/sql"
import { type CoreRule, type CoreRules, isLater, officialAnchor } from "~/domain/core-rules"
import { plural } from "~/domain/text"
import { coreRules } from "./book"
import { lastOfficialCheck, type OfficialCheck, writtenFrom } from "./official"

/** A summary saved on the site. No data: the rule was taken off the official page, and its summary with it. */
export interface SavedSummary {
  readonly num: string
  /** The fingerprint of the official text it was written from. */
  readonly official: string | null
  readonly data: Pick<CoreRule, "title" | "page" | "text" | "diff" | "faq"> | null
}

type Flat = Omit<CoreRule, "subs">

const inBook = (page: string | null, diff: string | null) => (page === null ? "new" : diff === null ? "same" : "changed")

/** Put it all together. Pure, and quick enough to do on every request. */
export function assemble(saved: ReadonlyArray<SavedSummary>, check: OfficialCheck | null): CoreRules {
  const live = check?.live ?? null
  const hashNow = (num: string) => live?.[officialAnchor(num)]?.[0] ?? null
  const stale = (num: string, from: string | null | undefined): CoreRule["stale"] =>
    !live ? null : hashNow(num) === null ? "removed" : hashNow(num) !== from ? "changed" : null

  const rules = new Map<string, Flat>()
  for (const c of coreRules.chapters) {
    for (const r of c.rules) for (const { subs: _, ...x } of [r, ...r.subs]) rules.set(x.num, { ...x, stale: stale(x.num, writtenFrom[officialAnchor(x.num)]) })
  }
  for (const s of saved) {
    // rules.txt has caught up with the official page since, and this one hasn't
    if (rules.get(s.num)?.stale === null && stale(s.num, s.official) !== null) continue
    if (s.data) rules.set(s.num, { num: s.num, ...s.data, inBook: inBook(s.data.page, s.data.diff), stale: stale(s.num, s.official) })
    else rules.delete(s.num)
  }

  const names = new Map(coreRules.chapters.map((c) => [c.id, c.name]))
  const chapters = new Map<string, { id: string; name: string; rules: Array<Flat & { subs: Array<CoreRule> }> }>()
  for (const r of [...rules.values()].sort((a, b) => (a.num < b.num ? -1 : 1))) {
    const id = r.num.slice(0, 2)
    let chapter = chapters.get(id)
    if (!chapter) chapters.set(id, (chapter = { id, name: names.get(id) ?? live?.[id]?.[1] ?? `Chapter ${+id}`, rules: [] }))
    const parent = r.num.split(".").length > 2 ? chapter.rules.find((p) => r.num.startsWith(`${p.num}.`)) : undefined
    if (parent) parent.subs.push({ ...r, subs: [] })
    else chapter.rules.push({ ...r, subs: [] })
  }

  const added = Object.entries(live ?? {})
    .filter(([num]) => num.includes(".") && !rules.has(num))
    .map(([num, [, title]]) => ({ num, title }))
    .sort((a, b) => (a.num < b.num ? -1 : 1))
  const behind = added.length > 0 || [...rules.values()].some((r) => r.stale)
  const version = check?.version ?? null
  return {
    // a new version that changed none of these rules is covered already
    covers: !behind && version && isLater(version, coreRules.covers) ? version : coreRules.covers,
    comparedOn: coreRules.comparedOn,
    chapters: [...chapters.values()],
    added,
    behind,
    version
  }
}

const savedSummaries = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ num: string; official: string | null; data: string | null }>`SELECT num, official, data FROM core_rule_summaries`.pipe(Effect.orDie)
  return rows.map((r): SavedSummary => ({ num: r.num, official: r.official, data: r.data === null ? null : JSON.parse(r.data) }))
})

export const currentCoreRules = Effect.gen(function*() {
  return assemble(yield* savedSummaries, yield* lastOfficialCheck)
})

export const flatten = (rules: CoreRules): Array<CoreRule> => rules.chapters.flatMap((c) => c.rules.flatMap((r) => [r, ...r.subs]))

/** What the last check found, in a sentence, for "Check for updates". */
export const coreRulesNews = Effect.gen(function*() {
  const check = yield* lastOfficialCheck
  if (check && !check.ok) return { ok: false, message: check.message }
  const rules = yield* currentCoreRules
  if (!rules.behind) return { ok: true, message: "No core rules have changed." }
  const nums = (xs: ReadonlyArray<{ readonly num: string }>) => (xs.length > 6 ? "" : ` (${xs.map((x) => x.num).join(", ")})`)
  const of = (kind: CoreRule["stale"]) => flatten(rules).filter((r) => r.stale === kind)
  const [changed, removed] = [of("changed"), of("removed")]
  const parts = [
    changed.length ? `${changed.length} changed${nums(changed)}` : "",
    rules.added.length ? `${rules.added.length} new${nums(rules.added)}` : "",
    removed.length ? `${removed.length} gone${nums(removed)}` : ""
  ].filter(Boolean)
  const n = changed.length + rules.added.length + removed.length
  return { ok: true, message: `Core rules${rules.version ? ` ${rules.version}` : ""}: ${parts.join(", ")}. The Core rules page marks ${plural(n, "it", "them")}.` }
})

export interface SummaryInput {
  readonly num: string
  readonly title?: string
  readonly summary?: string
  /** What's different from the June 2026 book; "" for nothing. */
  readonly difference?: string
  readonly faqs?: ReadonlyArray<{ readonly q: string; readonly a: string }>
  readonly remove?: boolean
}

/** Long enough for the longest there is; short enough that it has to be a summary. */
export const MAX_SUMMARY = 700

/**
 * Save one summary as written from the rule's official text as last read.
 * What's left out stays as it was, so naming only the rule says its summary
 * still holds. Gives back what's wrong, if anything is.
 */
export const saveSummary = Effect.fn("coreRules.saveSummary")(function*(input: SummaryInput, by: string) {
  const sql = yield* SqlClient.SqlClient
  const check = yield* lastOfficialCheck
  const refuse = (error: string) => ({ error })
  if (!check?.live) return refuse("The official page hasn't been read yet. Run check_for_updates first.")
  const num = input.num.trim()
  const old = flatten(yield* currentCoreRules).find((r) => r.num === num)
  const official = check.live[officialAnchor(num)]
  let data: SavedSummary["data"] = null

  if (input.remove) {
    if (!old) return refuse(`There is no summary of ${num}.`)
    if (official) return refuse(`${num} is still on the official page, so its summary stays.`)
    if (old.subs.length) return refuse(`Rules under ${num} still have summaries. Remove or update those first: ${old.subs.map((s) => s.num).join(", ")}.`)
  } else {
    if (!official) return refuse(old ? `${num} is no longer on the official page. Save it with remove: true.` : `The official page has no rule ${num}.`)
    if (!old && !check.live[num]) return refuse(`The official page has no rule ${num}.`)
    const parent = num.split(".").length > 2 ? num.slice(0, num.lastIndexOf(".")) : null
    if (parent && !flatten(yield* currentCoreRules).some((r) => r.num === parent)) return refuse(`Summarise ${parent} first; ${num} goes under it.`)
    const text = (input.summary ?? old?.text ?? "").trim()
    const title = (input.title ?? old?.title ?? official[1]).trim()
    const diff = (input.difference ?? old?.diff ?? "").trim() || null
    const faq = (input.faqs ?? old?.faq ?? []).map((f) => ({ q: f.q.trim(), a: f.a.trim() }))
    if (!text || !title) return refuse("A new rule needs a summary.")
    if (diff && !old?.page) return refuse(`${num} isn't in the June 2026 book, so there is nothing for it to differ from. Leave difference out.`)
    if (faq.some((f) => !f.q || !f.a)) return refuse("Every FAQ needs a question and an answer.")
    const long = [text, diff ?? "", ...faq.flatMap((f) => [f.q, f.a])].find((s) => s.length > MAX_SUMMARY)
    if (long) return refuse(`Too long: “${long.slice(0, 60)}…” has ${long.length} characters, and the most is ${MAX_SUMMARY}. Summarise it; the page links to the full rule.`)
    data = { title, page: old?.page ?? null, text, diff, faq }
  }
  yield* sql`
    INSERT INTO core_rule_summaries (num, official, data, saved_by, saved_at)
    VALUES (${num}, ${official?.[0] ?? null}, ${data ? JSON.stringify(data) : null}, ${by}, ${DateTime.formatIso(yield* DateTime.now)})
    ON CONFLICT (num) DO UPDATE SET official = excluded.official, data = excluded.data, saved_by = excluded.saved_by, saved_at = excluded.saved_at
  `.pipe(Effect.orDie)
  return { num, title: data?.title ?? old!.title, removed: !data, created: !old }
})
