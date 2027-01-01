/**
 * The owner's own copy of the core rules in full.
 *
 * They paste it in from Games Workshop's page; nothing here fetches it. It is
 * kept under their account and read back for that account only: not for other
 * accounts, not for the MCP, and not in this repository, which is public.
 * Any other account gets the summaries (summaries.ts).
 */
import { DateTime, Effect } from "effect"
import { SqlClient } from "effect/sql"
import { type CoreRules, isLater, officialAnchor } from "~/domain/core-rules"
import { parseRulesText, type RulesText, withFullText } from "~/domain/rules-text"
import { plural } from "~/domain/text"
import { coreRules } from "./book"
import { lastOfficialCheck } from "./official"

/** About seven times the rules as they stand. */
export const MAX_COPY = 1_400_000

/** The numbers the page has headings for. The universal updates have letters here and no numbers there. */
const expected = coreRules.chapters.flatMap((c) => c.rules.flatMap((r) => [r.num, ...r.subs.map((s) => s.num)])).filter((n) => !/[a-z]$/.test(n))

/** What the page says about the copy, without the copy. */
export interface CopyInfo {
  readonly version: string | null
  readonly savedAt: string
  /** The live rules have moved on from it. */
  readonly behind: boolean
  /** How many of its rules have changed since. */
  readonly changed: number
  readonly liveVersion: string | null
}

/** How saving went, to tell the person. */
export type SaveResult = { readonly ok: string } | { readonly error: string }

/** Save pasted text as this person's copy, over any they had. Gives back what's wrong, if it isn't the rules. */
export const saveCopy = Effect.fn("coreRules.saveCopy")(function*(userId: string, pasted: string) {
  const sql = yield* SqlClient.SqlClient
  const refuse = (error: string): SaveResult => ({ error })
  if (pasted.length > MAX_COPY) return refuse("That’s much longer than the core rules. Copy only the core rules page.")
  const copy = parseRulesText(pasted)
  const have = new Set(copy.entries.map((e) => e.num))
  const missing = expected.filter((n) => !have.has(n))
  if (missing.length > expected.length * 0.2) {
    const n = expected.length - missing.length
    return refuse(`Nothing was saved: that has ${n} of the ${expected.length} numbered rules. On the official page, select everything, copy it, and paste all of it here.`)
  }
  const check = yield* lastOfficialCheck
  // What each rule looked like officially when this was pasted, to say later which have changed. Pasted from a
  // version the daily check hasn't seen yet, there is nothing to compare with, and only the version number tells.
  const seen = !copy.version || !check?.version || copy.version === check.version
  const official = check?.live && seen ? JSON.stringify(Object.fromEntries(Object.entries(check.live).map(([k, [hash]]) => [k, hash]))) : null
  yield* sql`
    INSERT INTO core_rules_copy (user_id, text, official, saved_at)
    VALUES (${userId}, ${pasted}, ${official}, ${DateTime.formatIso(yield* DateTime.now)})
    ON CONFLICT (user_id) DO UPDATE SET text = excluded.text, official = excluded.official, saved_at = excluded.saved_at
  `.pipe(Effect.orDie)
  const rules = copy.entries.filter((e) => e.num.includes(".")).length
  const saved: SaveResult = {
    ok: `Saved ${rules} ${plural(rules, "rule")}${copy.version ? ` from ${copy.version}` : ""}. Only you can see them.${
      missing.length ? ` Not in what you pasted: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ` and ${missing.length - 8} more` : ""}.` : ""
    }`
  }
  return saved
})

export const removeCopy = Effect.fn("coreRules.removeCopy")(function*(userId: string) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM core_rules_copy WHERE user_id = ${userId}`.pipe(Effect.orDie)
})

/** The Core rules page with this person's copy in it; null if they have none. */
export const withCopyOf = Effect.fn("coreRules.withCopyOf")(function*(userId: string, rules: CoreRules) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ text: string; official: string | null; saved_at: string }>`
    SELECT text, official, saved_at FROM core_rules_copy WHERE user_id = ${userId}
  `.pipe(Effect.orDie)
  if (!row) return null
  const copy: RulesText = parseRulesText(row.text)
  const check = yield* lastOfficialCheck
  const then = row.official ? (JSON.parse(row.official) as Record<string, string>) : null
  const changed = (num: string) => {
    const a = officialAnchor(num)
    return !!then && !!check?.live && then[a] !== check.live[a]?.[0]
  }
  const liveVersion = check?.version ?? null
  const newer = !!(copy.version && liveVersion && isLater(liveVersion, copy.version))
  const moved = check?.live && then ? [...new Set([...Object.keys(then), ...Object.keys(check.live)])].filter(changed).length : 0
  const info: CopyInfo = { version: copy.version, savedAt: row.saved_at, behind: newer || moved > 0, changed: moved, liveVersion }
  return { rules: withFullText(rules, copy, changed), info }
})
