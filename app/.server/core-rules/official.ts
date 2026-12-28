/**
 * Games Workshop's core rules page, read rule by rule, to see what has changed
 * since the summaries were written.
 *
 * The page has an anchor for nearly every rule number, in order, so its HTML
 * splits cleanly into rules. What's kept of each is its title and a
 * fingerprint of its text, never the text: enough to say which rules moved,
 * without holding a copy of them.
 */
import { DateTime, Effect, Option, Schedule } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { CORE_RULES_URL } from "~/domain/core-rules"
import { stripHtml, textHash } from "~/domain/text"
import { USER_AGENT } from "../mfm/refresh"
import { CORE_RULES_CHECK, Settings } from "../repos/Settings"
import WRITTEN_FROM from "./written-from.json"

/** The fingerprint of the official text each summary in `rules.txt` was written from, by anchor. */
export const writtenFrom: Readonly<Record<string, string>> = WRITTEN_FROM

export interface OfficialRule {
  readonly title: string
  readonly text: string
  readonly hash: string
}

export interface OfficialPage {
  /** `v1.7`, from the page's heading; null if it no longer shows one that way. */
  readonly version: string | null
  /** By anchor: `13.11`, `13.11.01`, and `13` for what a chapter says before its first rule. */
  readonly rules: ReadonlyMap<string, OfficialRule>
}

export function readOfficialPage(html: string): OfficialPage {
  const version = html.match(/<h[1-6][^>]*>\s*(v\d+(?:\.\d+)+)\s*</i)?.[1]?.toLowerCase() ?? null
  // scripts hold a second copy of the content; the site's own footer isn't part of the last rule
  const doc = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "").replace(/<\/main>[\s\S]*$/i, "")
  const anchors = [...doc.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sid="(\d\d(?:\.\d\d){0,2})"[^>]*>/gi)]
  const rules = new Map<string, OfficialRule>()
  anchors.forEach((a, i) => {
    const part = doc.slice(a.index, anchors[i + 1]?.index ?? doc.length)
    const heading = part.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i)
    const title = stripHtml(heading?.[1]).replace(/^[\d.]+\s*(?:[-–—]\s*)?/, "")
    const text = stripHtml(heading ? part.slice(heading.index! + heading[0].length) : part)
    rules.set(a[1], { title, text, hash: textHash(`${title}\n${text}`) })
  })
  return { version, rules }
}

/** The last look at the page. */
export interface OfficialCheck {
  readonly at: string
  readonly ok: boolean
  /** What went wrong, when `ok` is false. The rest is then from the last look that worked. */
  readonly message: string
  readonly version: string | null
  /** By anchor: the fingerprint of its text, and its title. */
  readonly live: Readonly<Record<string, readonly [hash: string, title: string]>> | null
}

export const lastOfficialCheck = Effect.gen(function*() {
  const saved = Option.getOrUndefined(yield* (yield* Settings).get(CORE_RULES_CHECK))
  return saved ? (JSON.parse(saved) as OfficialCheck) : null
})

/**
 * Why this reading can't be trusted to say what changed, or null if it can. A
 * redesigned page would otherwise make every rule look rewritten, or gone.
 */
function unreadable(page: OfficialPage, known: Readonly<Record<string, string>>): string | null {
  const anchors = Object.keys(known)
  const there = anchors.filter((a) => page.rules.has(a))
  if (there.length < anchors.length * 0.8) return "The core rules page is laid out differently now, so its rules couldn’t be told apart."
  const moved = there.filter((a) => page.rules.get(a)!.hash !== known[a])
  if (moved.length > anchors.length * 0.6) return "Nearly every core rule reads differently, which is likelier a change to the page than to the rules, so none are marked."
  return null
}

/**
 * Read the page now, unless that was done within `olderThanHours`, and record
 * what it says. Gives the page back, for whoever needs the current text, or
 * null if it wasn't read. Never fails; a problem is recorded and logged.
 */
export const checkOfficialRules = Effect.fn("coreRules.checkOfficial")(function*(options?: { readonly olderThanHours?: number }) {
  const settings = yield* Settings
  const now = yield* DateTime.now
  const last = yield* lastOfficialCheck
  if (last && options?.olderThanHours !== undefined && DateTime.toEpochMillis(now) - Date.parse(last.at) < options.olderThanHours * 3_600_000) return null
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.filterStatusOk,
    HttpClient.retryTransient({ schedule: Schedule.exponential("500 millis"), times: 2 })
  )
  const read = yield* client.get(CORE_RULES_URL, { headers: { "User-Agent": USER_AGENT } }).pipe(
    Effect.flatMap((r) => r.text),
    Effect.map((html) => {
      const page = readOfficialPage(html)
      // compared with the last look that worked, so a rewrite spread over several updates still counts as one page
      const known = last?.live ? Object.fromEntries(Object.entries(last.live).map(([k, [hash]]) => [k, hash])) : writtenFrom
      return { page, problem: unreadable(page, known) }
    }),
    Effect.catch((e) => Effect.succeed({ page: null, problem: `Couldn’t read the core rules page: ${e instanceof Error ? e.message : String(e)}` }))
  )
  const at = DateTime.formatIso(now)
  if (read.problem !== null || !read.page) {
    const message = read.problem ?? ""
    yield* Effect.logWarning(message)
    yield* settings.set(CORE_RULES_CHECK, JSON.stringify({ at, ok: false, message, version: last?.version ?? null, live: last?.live ?? null } satisfies OfficialCheck))
    return null
  }
  const live = Object.fromEntries([...read.page.rules].map(([k, r]) => [k, [r.hash, r.title] as const]))
  yield* settings.set(CORE_RULES_CHECK, JSON.stringify({ at, ok: true, message: "", version: read.page.version ?? last?.version ?? null, live } satisfies OfficialCheck))
  return read.page
})

/** `checkOfficialRules` with its HTTP client supplied (the platform's `fetch`). */
export const checkOfficialRulesLive = (options?: { readonly olderThanHours?: number }) => checkOfficialRules(options).pipe(Effect.provide(FetchHttpClient.layer))
