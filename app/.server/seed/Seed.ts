/**
 * First-run data: the POC's rules library and benchmark targets (see
 * scripts/poc-export.mjs for where the JSON comes from). No lists: every list
 * is someone's import.
 *
 * Seeding only adds what is missing (and drops the lists that used to ship
 * with the app). Rules you have edited, lists you have imported and targets you
 * have tuned are left alone; bump `VERSION` when the seed file gains entries
 * that existing databases should pick up.
 */
import { Effect, Layer, Option, Schema } from "effect"
import { Rule, RuleStatus, Target, Unit } from "~/domain/schema"
import { norm } from "~/domain/text"
import { detachmentGrants } from "../importer/roster"
import { Lists } from "../repos/Lists"
import { Rules } from "../repos/Rules"
import { SEED_VERSION, Settings } from "../repos/Settings"
import { Targets } from "../repos/Targets"
import { LIBRARY_RULES } from "./library"
import raw from "./poc-seed.json"

const VERSION = 17

/**
 * Benchmark targets added after the Culling Cogitator's 19, which the calibration is measured against. Each goes into
 * an existing database once, on the upgrade to `since`, right after the target named; one the owner removes later
 * stays removed. The calibration tests leave them out.
 */
export const ADDED_TARGETS: ReadonlyArray<{ readonly since: number; readonly id: string; readonly after: string }> = [
  { since: 9, id: "assault-terminators", after: "terminators" }
]

/**
 * Review decisions made outside the rule editor, applied once on the upgrade to `since` to each rule that is still a
 * draft (a rule that isn't there, or that someone has reviewed since, is left alone). The note goes on top of the
 * rule's notes.
 */
export const RULE_REVIEWS: ReadonlyArray<{ readonly since: number; readonly ids: ReadonlyArray<string>; readonly status: RuleStatus; readonly note: string }> = [
  {
    since: 10,
    // World Eaters (The Red Sands Remember; six of them drafted through save_rule) and Imperial Fists (The Wall Advances)
    ids: [
      "murderous-charge",
      "legendary-killer",
      "a-worthy-skull",
      "rend-and-tear",
      "possessed-lord",
      "berzerker-glaive",
      "blessings-of-khorne",
      "wrathful-presence",
      "bolter-discipline"
    ],
    status: "verified",
    note: "Verified on 17 October 2026 by Claude Code, at Khalid's request: the wording checked against Wahapedia's (the 16 October export; Blessings of Khorne and the Berzerker Glaive against September's) and the numbers with explain_matchup."
  },
  {
    since: 11,
    // Leagues of Votann (The Ancestor's Are Watching!; all seven drafted through save_rule)
    ids: [
      "kindred-hero",
      "decisive-destruction",
      "panspectral-scanning",
      "multispectral-visor",
      "geomantic-hunters",
      "breaching-fire",
      "prioritised-efficiency"
    ],
    status: "verified",
    note: "Verified on 17 October 2026 by Claude Code, at Khalid's request: the wording checked against Wahapedia's (the 16 October export; Prioritised Efficiency against September's) and the numbers with explain_matchup."
  },
  {
    since: 12,
    // Aeldari (elves who are also pirates, in space), drafted through save_rule
    ids: ["fire-support"],
    status: "verified",
    note: "Verified on 18 October 2026 by Claude Code, at Khalid's request: the wording checked against Wahapedia's (the 16 October export) and the numbers with explain_matchup. Known overstatement: units of more than 6 models get it in the matrix too."
  },
  {
    since: 15,
    // Aeldari (The Craftworld Is Imperiled; all five drafted through save_rule)
    ids: ["bladestorm", "doom", "blade-of-the-clans", "hand-of-asuryan", "psychic-communion"],
    status: "verified",
    note: "Verified on 25 December 2026 by Claude Code, at Khalid's request: the wording checked against Wahapedia's live pages and the numbers with explain_matchup."
  },
  {
    since: 16,
    // reworded through save_rule when half range became the modifier bar's to set (D-67), which made it a draft again
    ids: ["bladestorm"],
    status: "verified",
    note: "Still verified on 25 December 2026: Half range in the modifier bar now sets its condition, so its card was reworded. The effect hasn't changed."
  }
]

/**
 * Detachments (as `detachmentRules` keys them) whose rules the seed gained after lists with them were saved. On the
 * upgrade to `since`, each such list gets the detachment's rules, and its units the rules those hand out, as an
 * import would today. Nothing else on the list changes, so hand edits stay.
 */
export const ADDED_DETACHMENTS: ReadonlyArray<{ readonly since: number; readonly detachments: ReadonlyArray<string> }> = [
  { since: 13, detachments: ["green tide", "kult of speed", "brute bosses"] },
  { since: 17, detachments: ["bully boyz"] }
]

/** Lists that used to ship with the app and are removed from existing databases on upgrade. */
const RETIRED_LISTS = ["builtin-cophasta", "builtin-burning-v1", "builtin-burning-v2"]

const SeedFile = Schema.Struct({
  rules: Schema.Record(Schema.String, Rule),
  ruleStatus: Schema.Record(Schema.String, RuleStatus),
  ruleFaction: Schema.Record(Schema.String, Schema.String),
  targets: Schema.Array(Target),
  /** Prince Yriel, for the live calibration check in every list's footer. */
  calibrationUnit: Unit,
  factionArmyRules: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  detachmentRules: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  detachmentUnitGrants: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ name: Schema.optional(Schema.String), kw: Schema.optional(Schema.String), rule: Schema.String }))
  ),
  bareDatasheetRulesOff: Schema.Array(Schema.String)
})

/** The seed file, validated. A malformed seed is a programming error, so this throws at import. */
export const seedData = Schema.decodeUnknownSync(SeedFile)(raw)

export const seed = Effect.gen(function*() {
  const settings = yield* Settings
  const current = Option.getOrElse(yield* settings.get(SEED_VERSION), () => "0")
  if (Number(current) >= VERSION) return

  const rules = yield* Rules
  const targets = yield* Targets
  const lists = yield* Lists

  const { added, updated } = yield* rules.seed([
    ...Object.entries(seedData.rules).map(([id, rule]) => ({
      id,
      rule,
      status: seedData.ruleStatus[id] ?? ("note" as const),
      faction: seedData.ruleFaction[id] ?? null
    })),
    ...LIBRARY_RULES
  ])
  if ((yield* targets.count) === 0) yield* targets.replaceAll(seedData.targets)
  for (const a of ADDED_TARGETS) {
    const target = seedData.targets.find((t) => t.id === a.id)
    if (target && Number(current) < a.since && !(yield* targets.has(a.id))) yield* targets.insertAfter(target, a.after)
  }
  for (const id of RETIRED_LISTS) {
    if (yield* lists.exists(id)) yield* lists.remove(id)
  }
  for (const review of RULE_REVIEWS) {
    if (Number(current) >= review.since) continue
    for (const id of review.ids) {
      const entry = yield* rules.get(id).pipe(Effect.option)
      if (entry._tag === "Some" && entry.value.status === "draft") yield* rules.setStatus(id, review.status, review.note)
    }
  }
  for (const a of ADDED_DETACHMENTS) {
    if (Number(current) >= a.since) continue
    for (const summary of yield* lists.all) {
      const list = yield* lists.get(summary.id).pipe(Effect.orDie)
      const army = (list.meta.detachments ?? []).map(norm).filter((d) => a.detachments.includes(d)).flatMap((d) => seedData.detachmentRules[d] ?? [])
      if (army.length) yield* lists.addRules(list.id, army, detachmentGrants(list.units, army, seedData.detachmentUnitGrants))
    }
  }
  yield* settings.set(SEED_VERSION, String(VERSION))
  yield* Effect.logInfo(`Seeded the database: ${added} new rules, ${updated} updated, ${seedData.targets.length} targets`)
}).pipe(Effect.withSpan("seed"))

export const SeedLive = Layer.effectDiscard(seed)
