/**
 * The Effect layers end to end against an in-memory SQLite database:
 * migrations, seed, repositories.
 */
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { attackUnit } from "~/domain/engine"
import { bareDatasheetOpts } from "~/domain/options"
import { layerAt } from "~/.server/db/Db"
import { saveRule } from "~/.server/library"
import { ListNotFound, Lists } from "~/.server/repos/Lists"
import { Rules } from "~/.server/repos/Rules"
import { SEED_VERSION, Settings } from "~/.server/repos/Settings"
import { Targets } from "~/.server/repos/Targets"
import { LIBRARY_RULES } from "~/.server/seed/library"
import { ADDED_TARGETS, RULE_REVIEWS, seed, seedData } from "~/.server/seed/Seed"
import { BURNING_V1, BURNING_V2, COPHASTA, pocBurningV2 } from "./helpers/poc"

const Repos = Layer.mergeAll(Lists.layer, Rules.layer, Targets.layer, Settings.layer)
/** The reference list, as if someone had imported it. */
const addReference = Effect.flatMap(Lists, (lists) => lists.create(pocBurningV2()))
const TestLayer = Layer.effectDiscard(Effect.andThen(seed, addReference)).pipe(Layer.provideMerge(Repos), Layer.provideMerge(layerAt(":memory:")))
/** An empty database, for setting up what an older version left behind before seeding. */
const Unseeded = Repos.pipe(Layer.provideMerge(layerAt(":memory:")))

describe("database", () => {
  it.effect("seeds the library and targets, and no lists, once", () =>
    Effect.gen(function*() {
      const lists = yield* Lists
      const rules = yield* Rules
      const targets = yield* Targets
      yield* seed
      expect(yield* lists.all).toEqual([])
      // the POC's library plus the rules translated since (seed/library.ts)
      expect(Object.keys(yield* rules.book)).toHaveLength(Object.keys(seedData.rules).length + LIBRARY_RULES.length)
      expect((yield* rules.get("despoilers")).status).toBe("draft")
      // the Culling Cogitator's 19, and Assault Terminators (shields) right after Terminators
      const set = (yield* targets.all).map((t) => t.id)
      expect(set).toHaveLength(20)
      expect(set.slice(set.indexOf("terminators"), set.indexOf("terminators") + 2)).toEqual(["terminators", "assault-terminators"])
      // running the seed again adds nothing, and leaves the lists people have imported
      yield* addReference
      yield* seed
      expect((yield* targets.all).map((t) => t.id)).toEqual(set)
      expect((yield* lists.all).map((l) => [l.id, l.name])).toEqual([[BURNING_V2, "The Burning One and the Exile"]])
    }).pipe(Effect.provide(Unseeded)))

  it.effect("counts a list's points, datasheets and units on the table", () =>
    Effect.gen(function*() {
      const [summary] = yield* (yield* Lists).all
      expect(summary.pts).toBe(2000)
      // 20 datasheets, 16 units on the table once the four leaders join their units
      expect([summary.units, summary.datasheets]).toEqual([16, 20])
    }).pipe(Effect.provide(TestLayer)))

  it.effect("round-trips a list through SQLite without changing the maths", () =>
    Effect.gen(function*() {
      const list = yield* (yield* Lists).get(BURNING_V2)
      const book = yield* (yield* Rules).book
      const targets = yield* (yield* Targets).all
      const yriel = { ...list.units.find((u) => u.id === "prince-yriel")!, pts: 95 }
      const r = attackUnit(yriel, targets.find((t) => t.id === "warp-spiders")!, bareDatasheetOpts(list.units), { rules: book, units: list.units })
      expect(r.total.toFixed(2)).toBe("3.98")
      expect(r.roi.toFixed(1)).toBe("88.0")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("stores options and unit edits, and resets them", () =>
    Effect.gen(function*() {
      const lists = yield* Lists
      const id = BURNING_V2
      const before = yield* lists.get(id)
      yield* lists.setOpts(id, { ...before.opts, phase: "melee", flags: { charged: false, riven: true } })
      const fuegan = before.units.find((u) => u.id === "fuegan")!
      yield* lists.saveUnit(id, { ...fuegan, pts: 999 })
      const edited = yield* lists.get(id)
      expect(edited.opts.phase).toBe("melee")
      expect(edited.opts.flags).toEqual({ charged: false, riven: true })
      expect(edited.units.find((u) => u.id === "fuegan")!.pts).toBe(999)
      expect(edited.units.map((u) => u.id)).toEqual(before.units.map((u) => u.id))
      yield* lists.reset(id)
      const after = yield* lists.get(id)
      expect(after.units).toEqual(before.units)
      expect(after.opts.phase).toBe("all")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("upgrading drops the lists that used to ship with the app, and no others", () =>
    Effect.gen(function*() {
      const lists = yield* Lists
      // a database from before version 14: every list the app has ever shipped, the last one renamed, and an import
      const list = pocBurningV2()
      for (const id of [COPHASTA, BURNING_V1]) yield* lists.create({ ...list, id })
      yield* lists.create({ ...list, meta: { ...list.meta, name: "Yriel’s Raiders" } })
      const imported = yield* lists.create({ ...list, id: undefined, ownerId: "someone" })
      yield* (yield* Settings).set(SEED_VERSION, "13")
      yield* seed
      expect((yield* lists.all).map((l) => l.id)).toEqual([imported])
      expect((yield* lists.get(imported)).units).toHaveLength(20)
    }).pipe(Effect.provide(Unseeded)))

  it.effect("fails with a typed error for a list that isn’t there", () =>
    Effect.gen(function*() {
      const error = yield* (yield* Lists).get("nope").pipe(Effect.flip)
      expect(error).toBeInstanceOf(ListNotFound)
      expect(error.id).toBe("nope")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("brings seeded rules nobody edited up to date with the seed, and leaves edited ones", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      const settings = yield* Settings
      yield* seed
      // as an older seed left them: one rule never touched, one edited since
      const old = (id: string) => LIBRARY_RULES.find((r) => r.id === id)!
      const stale = { ...old("daring-recon"), rule: { ...old("daring-recon").rule, txt: "older wording" } }
      const edited = { ...old("stand-vigil"), rule: { ...old("stand-vigil").rule, txt: "older wording" } }
      yield* rules.remove("daring-recon")
      yield* rules.remove("stand-vigil")
      yield* rules.seed([stale, edited])
      yield* rules.save("stand-vigil", { rule: { ...edited.rule, txt: "my wording" }, status: "draft" })
      yield* settings.set(SEED_VERSION, "5")
      yield* seed
      expect((yield* rules.get("daring-recon")).rule.txt).toBe(old("daring-recon").rule.txt)
      expect((yield* rules.get("daring-recon")).edited).toBe(false)
      expect((yield* rules.get("stand-vigil")).rule.txt).toBe("my wording")
    }).pipe(Effect.provide(Unseeded)))

  it.effect("keeps rule edits separate from the seed, and can undo them", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      const entry = yield* rules.get("thunderstrike")
      expect(entry.status).toBe("verified")
      expect(entry.edited).toBe(false)
      yield* rules.save("thunderstrike", { rule: { ...entry.rule, fx: [{ phase: "ranged", wound: 1 }] }, status: "draft", notes: "testing" })
      const edited = yield* rules.get("thunderstrike")
      expect(edited.edited).toBe(true)
      expect(edited.status).toBe("draft")
      expect(edited.notes).toBe("testing")
      yield* rules.resetToSeed("thunderstrike")
      expect((yield* rules.get("thunderstrike")).rule).toEqual(entry.rule)
    }).pipe(Effect.provide(TestLayer)))
})

describe("saving a rule (the rule editor and the MCP's save_rule)", () => {
  it.effect("keeps what an edit leaves out, and clears what the form empties", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      const before = (yield* rules.get("daring-recon")).rule
      expect(before.fx).toEqual([{ phase: "ranged", rrHit: "ones" }])
      // an agent's edit: only the words
      yield* saveRule("daring-recon", { txt: "Re-roll hit rolls of 1 when shooting.", status: "draft" })
      const worded = yield* rules.get("daring-recon")
      expect(worded.rule).toEqual({ ...before, txt: "Re-roll hit rolls of 1 when shooting." })
      expect(worded.status).toBe("draft")
      // the form sends every field; an empty one clears it, but an empty name keeps the name
      const blank = { nm: "", src: "", txt: "", scope: "", cond: "", condNm: "", condTxt: "", mark: "", markNm: "", markTxt: "", notes: "", faction: "" }
      yield* saveRule("daring-recon", { ...blank, dmg: false, global: false, fx: [], status: "note" })
      const cleared = yield* rules.get("daring-recon")
      expect(cleared.rule).toEqual({ nm: "Daring Recon", src: before.src, txt: "", dmg: false })
      expect(cleared.status).toBe("note")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("refuses a misspelt field with where it is, and saves nothing", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      const before = yield* rules.get("despoilers")
      const error = yield* Effect.flip(saveRule("despoilers", { fx: [{ phase: "melee" }, { wond: 1 }], status: "draft" }))
      expect(error._tag).toBe("SchemaError")
      expect(String(error.message)).toMatch(/\[1\]\["wond"\]/)
      expect((yield* rules.get("despoilers")).rule).toEqual(before.rule)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("adds a rule only when asked to, and counts effects given without saying", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      expect((yield* Effect.flip(saveRule("blood-for-the-guns", { nm: "Blood for the Guns", status: "draft" })))._tag).toBe("RuleNotFound")
      const saved = yield* saveRule(
        "blood-for-the-guns",
        { nm: "Blood for the Guns", fx: { phase: "ranged", ap: 1 }, status: "draft", note: "Drafted by a test.", faction: "CSM" },
        { create: true }
      )
      expect(saved.created).toBe(true)
      const entry = yield* rules.get("blood-for-the-guns")
      // one clause on its own is a list of one; effects without `dmg` mean it changes damage
      expect(entry.rule).toEqual({ nm: "Blood for the Guns", src: "Datasheet", txt: "", dmg: true, fx: [{ phase: "ranged", ap: 1 }] })
      expect([entry.status, entry.faction, entry.notes]).toEqual(["draft", "CSM", "Drafted by a test."])
      // a later note goes on top
      yield* saveRule("blood-for-the-guns", { status: "draft", note: "Checked the AP." }, { create: true })
      expect((yield* rules.get("blood-for-the-guns")).notes).toBe("Checked the AP.\nDrafted by a test.")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("keeps a rule's switches unless an edit gives new ones, and clears them with none", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      const before = (yield* rules.get("blessings-of-khorne")).rule
      expect(before.switches?.map((s) => s.key)).toEqual(["warpblades", "martial", "decapitating"])
      yield* saveRule("blessings-of-khorne", { txt: "Reworded.", status: "draft" })
      expect((yield* rules.get("blessings-of-khorne")).rule.switches).toEqual(before.switches)
      yield* saveRule("blessings-of-khorne", { switches: [{ key: "warpblades", label: "Warp Blades" }], status: "draft" })
      expect((yield* rules.get("blessings-of-khorne")).rule.switches).toEqual([{ key: "warpblades", label: "Warp Blades" }])
      yield* saveRule("blessings-of-khorne", { switches: [], status: "draft" })
      expect((yield* rules.get("blessings-of-khorne")).rule.switches).toBeUndefined()
    }).pipe(Effect.provide(TestLayer)))

  it.effect("gives a condition other rules wait for the label they use", () =>
    Effect.gen(function*() {
      const rules = yield* Rules
      yield* saveRule("daring-recon", { cond: "darkpact", status: "draft" })
      const r = (yield* rules.get("daring-recon")).rule
      expect([r.cond, r.condNm]).toEqual(["darkpact", "Made a Dark Pact this phase"])
      expect(r.condTxt).toMatch(/Despoilers/)
      // a built-in switch keeps its own label and needs no line of help
      yield* saveRule("daring-recon", { cond: "stationary", status: "draft" })
      const s = (yield* rules.get("daring-recon")).rule
      expect([s.cond, s.condNm, s.condTxt]).toEqual(["stationary", "Remained stationary", undefined])
    }).pipe(Effect.provide(TestLayer)))
})

describe("benchmark targets added since the Cogitator's 19", () => {
  it.effect("reach a database seeded before them once, right after the target named, and stay gone if removed", () =>
    Effect.gen(function*() {
      const settings = yield* Settings
      const targets = yield* Targets
      // a database seeded at v8, before Assault Terminators: the Cogitator's 19 in their order
      yield* targets.replaceAll(seedData.targets.filter((t) => !ADDED_TARGETS.some((a) => a.id === t.id)))
      yield* settings.set(SEED_VERSION, "8")
      yield* seed
      const ids = (yield* targets.all).map((t) => t.id)
      expect(ids).toEqual(seedData.targets.map((t) => t.id))
      expect((yield* targets.all).find((t) => t.id === "assault-terminators")).toMatchObject({ T: 6, Sv: 2, inv: 4, W: 4, N: 5, pts: 195 })
      // removed by the owner after the upgrade: the next seed leaves it out
      yield* targets.remove("assault-terminators")
      yield* seed
      expect((yield* targets.all).map((t) => t.id)).not.toContain("assault-terminators")
    }).pipe(Effect.provide(Unseeded)))
})

describe("review decisions shipped with the code", () => {
  it.effect("verify the rules that are still drafts, once, and leave the rest as they are", () =>
    Effect.gen(function*() {
      const settings = yield* Settings
      const rules = yield* Rules
      const review = RULE_REVIEWS.find((r) => r.ids.includes("bolter-discipline"))!
      // a database seeded at the version before, where you had already called Blessings of Khorne a note
      yield* seed
      yield* settings.set(SEED_VERSION, String(review.since - 1))
      for (const id of ["bolter-discipline", "blessings-of-khorne"]) yield* rules.setStatus(id, "draft")
      yield* rules.setStatus("blessings-of-khorne", "note")
      yield* seed
      const bolter = yield* rules.get("bolter-discipline")
      expect(bolter.status).toBe("verified")
      expect(bolter.notes.split("\n")[0]).toBe(review.note)
      expect((yield* rules.get("blessings-of-khorne")).status).toBe("note")
      // a rule saved through the MCP that this database never got is skipped, not an error
      expect(review.ids).toContain("wrathful-presence")
      // set back to a draft afterwards, it stays one: the review happened once
      yield* rules.setStatus("bolter-discipline", "draft")
      yield* seed
      expect((yield* rules.get("bolter-discipline")).status).toBe("draft")
    }).pipe(Effect.provide(Unseeded)))
})

describe("detachments the seed learns after lists with them were saved", () => {
  const unit = (id: string, nm: string, kw: Array<string>) => ({ id, nm, pts: 100, models: 10, kw, rules: [], w: [] })

  it.effect("give those lists the detachment's rules and its units theirs, keeping hand edits", () =>
    Effect.gen(function*() {
      const settings = yield* Settings
      const lists = yield* Lists
      yield* seed
      const id = yield* lists.create({
        meta: { name: "Green Tide", faction: "Orks", detachments: ["Brute Bosses", "Green Tide"] },
        groups: {},
        armyRules: [],
        rules: {},
        units: [
          unit("boyz-a", "Boyz A", ["INFANTRY", "MOB"]),
          unit("warboss", "Warboss", ["INFANTRY", "CHARACTER", "WARBOSS"]),
          unit("stormboyz", "Stormboyz", ["INFANTRY", "JUMP PACK"]),
          unit("warbikers", "Warbikers", ["MOUNTED", "SPEED FREEKS"])
        ]
      })
      const other = yield* lists.create({ meta: { name: "Other", faction: "Orks", detachments: ["War Horde"] }, groups: {}, armyRules: [], rules: {}, units: [unit("boyz", "Boyz", ["INFANTRY"])] })
      // edited by hand before the upgrade
      const before = yield* lists.get(id)
      yield* lists.saveUnit(id, { ...before.units.find((u) => u.id === "warboss")!, pts: 120 })
      yield* settings.set(SEED_VERSION, "12")
      yield* seed

      const after = yield* lists.get(id)
      expect(after.armyRules).toEqual(["ard-as-nails", "mob-handed-brutality"])
      const rulesOf = (uid: string) => after.units.find((u) => u.id === uid)!.rules
      expect(rulesOf("boyz-a")).toEqual(["mob-handed-brutality", "mob-handed-brutality-boyz"])
      expect(rulesOf("warboss")).toEqual(["mob-handed-brutality"])
      // Infantry, but not the Boyz datasheet
      expect(rulesOf("stormboyz")).toEqual(["mob-handed-brutality"])
      expect(rulesOf("warbikers")).toEqual([])
      expect(after.units.find((u) => u.id === "warboss")!.pts).toBe(120)
      // in the as-imported copy too, so undoing the edits keeps them
      yield* lists.reset(id)
      expect((yield* lists.get(id)).units.find((u) => u.id === "boyz-a")!.rules).toEqual(["mob-handed-brutality", "mob-handed-brutality-boyz"])
      // a list without those detachments is left alone, and the upgrade happens once
      expect((yield* lists.get(other)).armyRules).toEqual([])
      yield* seed
      expect((yield* lists.get(id)).armyRules).toEqual(["ard-as-nails", "mob-handed-brutality"])
    }).pipe(Effect.provide(Unseeded)))

  it.effect("add Bully Boyz to a list that already had its other detachments", () =>
    Effect.gen(function*() {
      const lists = yield* Lists
      yield* seed
      const id = yield* lists.create({
        meta: { name: "Nobz", faction: "Orks", detachments: ["Brute Bosses", "Kult of Speed", "Bully Boyz"] },
        groups: {},
        armyRules: ["ard-as-nails", "adrenaline-junkies"],
        rules: {},
        units: [
          { ...unit("nobz", "Nobz", ["INFANTRY", "EXPLOSIVES"]), rules: ["ammo-runts"] },
          unit("meganobz-a", "Meganobz A", ["INFANTRY"]),
          unit("bannernob", "Bannernob", ["INFANTRY", "CHARACTER"])
        ]
      })
      yield* (yield* Settings).set(SEED_VERSION, "16")
      yield* seed
      const after = yield* lists.get(id)
      expect(after.armyRules).toEqual(["ard-as-nails", "adrenaline-junkies", "displays-of-savagery"])
      expect(after.units.map((u) => u.rules)).toEqual([["ammo-runts", "displays-of-savagery"], ["displays-of-savagery"], []])
      expect((yield* (yield* Rules).get("displays-of-savagery")).status).toBe("draft")
    }).pipe(Effect.provide(Unseeded)))
})
