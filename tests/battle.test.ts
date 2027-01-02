/**
 * Battle mode: who takes the wounds, by hand with loaded dice, and the whole roll against the exact odds the clear
 * matrix works out, on real lists.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { LIBRARY_RULES } from "~/.server/seed/library"
import { seedData } from "~/.server/seed/Seed"
import { parseRosterSync } from "~/.server/importer/roster"
import { planAttack } from "~/domain/attack"
import {
  type Action,
  type Attack,
  type Battle,
  battleRoller,
  bodiesOf,
  canBeRiled,
  carried,
  choices,
  defences,
  fairDie,
  type Fighter,
  fighter,
  forecast,
  modelsLeft,
  outcome,
  ready,
  rollAttack,
  seededDie,
  type Settings,
  SETTINGS,
  theirReply,
  useWeapon
} from "~/domain/battle"
import { leftOf } from "~/domain/clear"
import { attackerList, attackUnit, MOD0 } from "~/domain/engine"
import type { Rule, RuleBook, Unit, Weapon } from "~/domain/schema"

const weapon = (over: Partial<Weapon> = {}): Weapon => ({ nm: "Sword", t: "m", n: 1, A: 1, sk: 3, S: 4, AP: 0, D: 1, kw: {}, ...over })
const unit = (id: string, over: Partial<Unit> = {}): Unit => ({
  id,
  nm: id,
  pts: 100,
  models: 1,
  kw: ["INFANTRY"],
  rules: [],
  w: [],
  stats: { T: 4, Sv: 3, W: 2, inv: 0, invRangedOnly: false },
  ...over
})
const stats = (over: Partial<NonNullable<Unit["stats"]>>) => ({ T: 4, Sv: 3, W: 2, inv: 0, invRangedOnly: false, ...over })
const rule = (over: Partial<Rule>): Rule => ({ nm: "Rule", src: "Datasheet", dmg: false, txt: "", ...over })

/** A unit, or a leader and the units it joined, as a fighter. */
const side = (units: Array<Unit>, rules: RuleBook = {}, lost = {}): Fighter => {
  const list = units.length > 1 ? units.map((u) => ({ ...u, grp: "A" })) : units
  return fighter(attackerList(list, { combine: true })[0], { units: list, rules }, lost)
}
/** Dice that fall as told, then refuse to be rolled. */
const loaded = (...faces: Array<number>) => {
  const left = [...faces]
  const die = () => {
    if (!left.length) throw new Error("rolled more dice than expected")
    return left.shift()!
  }
  return Object.assign(die, { left })
}
const fight = (by: Fighter, on: Fighter, faces: Array<number>, settings: Partial<Settings> = {}, action: Action = "fight") => {
  const r = ready({ by, on, action, settings: { ...SETTINGS, ...settings } })
  if (!r) throw new Error("nobody to fight")
  const die = loaded(...faces)
  const report = rollAttack(r, die)
  expect(die.left).toEqual([])
  return report
}

describe("one attack, dice by dice", () => {
  it("goes through hits, wounds, saves and damage", () => {
    // four attacks at 3+; S4 into T4 is a 4+; Sv3 with AP1 is a 4+; two wounds each
    const by = side([unit("a", { w: [weapon({ A: 4, AP: 1, D: 2 })] })])
    const on = side([unit("b", { models: 5 })])
    const r = fight(by, on, [1, 3, 5, 6, /* wounds */ 3, 4, 6, /* saves */ 4, 2])
    const w = r.weapons[0]
    expect([w.attacks, w.hit.need, w.hit.hits]).toEqual([4, 3, 3])
    expect(w.hit.dice.map((d) => d.ok)).toEqual([false, true, true, true])
    expect([w.wound.need, w.wound.wounds]).toEqual([4, 2])
    expect(w.saves).toMatchObject([{ need: 4, inv: false, dice: [{ v: 2, ok: false }, { v: 4, ok: true }] }])
    expect([r.killed, r.woundsLost]).toEqual([1, 2])
    expect(r.after).toEqual({ b: { dead: 1, hurt: 0 } })
  })

  it("loses damage past a model's last wound, and remembers a damaged one", () => {
    const by = side([unit("a", { w: [weapon({ A: 2, D: 3, AP: 6 })] })])
    const on = side([unit("b", { models: 3, stats: stats({ W: 2 }) })], {}, { b: { dead: 0, hurt: 1 } })
    // the save can't be made, but the dice are still on the table
    const r = fight(by, on, [6, 6, 6, 6, 1, 1])
    expect(r.after).toEqual({ b: { dead: 2, hurt: 0 } })
    expect(r.weapons[0].hurts.map((h) => h.lost)).toEqual([1, 2])
    expect(r.woundsLost).toBe(3)
  })

  it("re-rolls once, and only what it may", () => {
    const by = side([unit("a", { w: [weapon({ A: 3 })] })])
    const on = side([unit("b")])
    const ones = fight(by, on, [1, 2, 2, 3, /* wound */ 1], { mod: { ...MOD0, rrHit: "1s" } })
    expect(ones.weapons[0].hit.dice).toEqual([{ v: 2, ok: false, was: 1 }, { v: 2, ok: false }, { v: 3, ok: true }])
    const all = fight(by, on, [1, 1, 2, 4, 3, /* wounds */ 1, 1], { mod: { ...MOD0, rrHit: "full" } })
    expect(all.weapons[0].hit.dice).toEqual([{ v: 1, ok: false, was: 1 }, { v: 4, ok: true, was: 2 }, { v: 3, ok: true }])
  })

  it("scores extra hits and automatic wounds from a critical hit", () => {
    const by = side([unit("a", { w: [weapon({ A: 2, kw: { sus: 2, lethal: 1 } })] })])
    const on = side([unit("b", { models: 9 })])
    // a 6 is one wound without rolling and two extra hits; the 3 is a hit; three wound rolls
    const r = fight(by, on, [6, 3, /* wounds */ 1, 4, 1, /* saves */ 6, 6])
    expect(r.weapons[0].hit).toMatchObject({ hits: 4, extra: 2, lethal: 1 })
    expect(r.weapons[0].wound).toMatchObject({ wounds: 2, mortal: 0 })
  })

  it("sends Devastating Wounds past the save, after the rest, one model each", () => {
    const by = side([unit("a", { w: [weapon({ A: 3, D: 3, kw: { dev: 1 } })] })])
    const on = side([unit("b", { models: 4, stats: stats({ W: 2 }) })])
    const r = fight(by, on, [3, 3, 3, /* wounds */ 6, 4, 6, /* one save */ 1])
    expect(r.weapons[0].hurts.map((h) => [h.mortal, h.lost, h.killed])).toEqual([[false, 2, true], [true, 2, true], [true, 2, true]])
  })

  it("rolls Feel No Pain for each wound a model would lose", () => {
    const fnp = { f: rule({ nm: "Feel No Pain 5+", src: "Core" }) }
    const by = side([unit("a", { w: [weapon({ A: 1, D: 3 })] })])
    const on = side([unit("b", { models: 2, rules: ["f"], stats: stats({ W: 3 }) })], fnp)
    const r = fight(by, on, [3, 4, 1, /* three rolls */ 5, 2, 6])
    expect(r.weapons[0].hurts[0]).toMatchObject({ damage: 3, lost: 1, killed: false })
    expect(r.after).toEqual({ b: { dead: 0, hurt: 1 } })
  })

  it("rolls Feel No Pain for all the damage, even past the wounds a model has", () => {
    const fnp = { f: rule({ nm: "Feel No Pain 5+", src: "Core" }) }
    const by = side([unit("a", { w: [weapon({ A: 1, D: 2 })] })])
    const on = side([unit("b", { models: 2, rules: ["f"], stats: stats({ W: 1 }) })], fnp)
    const r = fight(by, on, [3, 4, 1, /* the first is ignored, the second isn't */ 6, 2])
    expect(r.weapons[0].hurts[0]).toMatchObject({ damage: 2, lost: 1, killed: true })
  })

  it("rolls dice for random attacks and damage", () => {
    const by = side([unit("a", { w: [weapon({ n: 2, A: "D6+1", D: "D3" })], models: 2 })])
    const on = side([unit("b", { stats: stats({ W: 9 }) })])
    const r = fight(by, on, [1, 2, /* 5 attacks */ 1, 1, 1, 3, 3, /* wounds */ 4, 4, /* saves */ 1, 2, /* damage */ 3, 1])
    expect(r.weapons[0].attackDice).toEqual([1, 2])
    expect(r.after).toEqual({ b: { dead: 0, hurt: 4 } })
  })

  it("doesn't roll a weapon once there is nobody left to hit", () => {
    const by = side([unit("a", { w: [weapon({ nm: "Axe", D: 3 }), weapon({ nm: "Fist" })] })])
    const r = fight(by, side([unit("b")]), [6, 6, 1])
    expect(r.weapons.map((w) => w.nm)).toEqual(["Axe"])
    expect(r.unused.map((a) => a.w.nm)).toEqual(["Fist"])
  })

  it("leaves over what there is nobody left to take", () => {
    const by = side([unit("a", { w: [weapon({ A: 3, D: 2 })] })])
    const r = fight(by, side([unit("b")]), [3, 3, 3, 4, 4, 4, 1, 1, 1])
    expect([r.killed, r.weapons[0].spare]).toEqual([1, 2])
  })
})

describe("who takes the wounds", () => {
  const leader = unit("boss", { kw: ["INFANTRY", "CHARACTER"], stats: stats({ T: 5, Sv: 2, W: 4, inv: 4 }) })
  const squad = unit("squad", { models: 2, stats: stats({ T: 3, Sv: 5, W: 1 }) })

  it("is the bodyguard, at its Toughness, and the Character only when it's gone", () => {
    const by = side([unit("a", { w: [weapon({ A: 4, S: 4 })] })])
    // S4 into the squad's T3 is a 3+, though the leader is T5. The saves rolled are 3, 2, 1 and 1, used from the lowest:
    // the 1s kill the squad on its 5+, and the leader makes the 2 and the 3 on a 2+
    const r = fight(by, side([leader, squad]), [3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 1, 1])
    expect(r.weapons[0].wound.need).toBe(3)
    expect(r.weapons[0].saves.map((s) => [s.body, s.need, s.dice.map((d) => d.v)])).toEqual([["squad", 5, [1, 1]], ["boss", 2, [2, 3]]])
    expect(r.after).toEqual({ squad: { dead: 2, hurt: 0 } })
  })

  it("changes Toughness between weapons once the bodyguard is gone", () => {
    const by = side([unit("a", { models: 2, w: [weapon({ nm: "Big", A: 2, D: 2, AP: 6 }), weapon({ nm: "Small", A: 1 })] })])
    const r = fight(by, side([leader, squad]), [3, 3, 3, 3, 1, 1, /* S4 into T5 */ 3, 4])
    expect(r.weapons.map((w) => w.wound.need)).toEqual([3, 5])
  })

  it("is the Character first when Precision picks it out", () => {
    const by = side([unit("a", { w: [weapon({ A: 1, AP: 3, D: 2, kw: { precision: 1 } })] })])
    const on = side([leader, squad])
    const r = ready({ by, on, action: "fight", settings: SETTINGS })!
    expect(choices(r).precision.map((b) => b.id)).toEqual(["boss"])
    const sniped = fight(by, on, [3, 3, 1], { precision: "boss" })
    expect(sniped.weapons[0].saves[0]).toMatchObject({ body: "boss", need: 4, inv: true })
    expect(sniped.after).toEqual({ boss: { dead: 0, hurt: 2 } })
  })

  it("counts an invulnerable save against shooting only where the datasheet says so", () => {
    const f = side([unit("b", { stats: stats({ inv: 5, invRangedOnly: true }) })])
    expect([bodiesOf(f, "shoot")[0].inv, bodiesOf(f, "charge")[0].inv]).toEqual([5, 0])
    // and what the players add is taken when it's better
    expect(bodiesOf(f, "shoot", { inv: 4, fnp: 6, dr: 1 })[0]).toMatchObject({ inv: 4, fnp: 6, dr: 1 })
  })
})

describe("a Waaagh!", () => {
  const rules = { waaagh: rule({ nm: "Waaagh!", txt: "(no text in the roster file)" }) }
  const mob = (riled: boolean, ids = ["waaagh"]): Fighter => ({
    ...side(
      [
        unit("boss", { kw: ["INFANTRY", "CHARACTER"], rules: ids, stats: stats({ inv: 4, W: 6 }) }),
        unit("nobz", { models: 10, rules: ids, stats: stats({ T: 5, Sv: 4, W: 3 }) })
      ],
      rules
    ),
    riled
  })
  const saves = (f: Fighter, inv = 0) => bodiesOf(f, "fight", { ...SETTINGS.guard, inv }).map((b) => [b.id, b.inv])

  it("gives the whole unit a 5+ invulnerable save, or the better one it has", () => {
    expect(saves(mob(false))).toEqual([["nobz", 0], ["boss", 4]])
    expect(saves(mob(true))).toEqual([["nobz", 5], ["boss", 4]])
    expect(saves(mob(true), 6)).toEqual([["nobz", 5], ["boss", 4]])
    // Sv4+ against AP3 would leave nothing to roll
    const by = side([unit("a", { w: [weapon({ AP: 3 })] })])
    expect(fight(by, mob(true), [6, 6, 5]).weapons[0].saves).toMatchObject([{ body: "nobz", need: 5, inv: true, dice: [{ v: 5, ok: true }] }])
  })

  it("does nothing for a unit without the ability, and lasts into its reply", () => {
    expect([canBeRiled(mob(true)), canBeRiled(mob(true, []))]).toEqual([true, false])
    expect(saves(mob(true, []))).toEqual([["nobz", 0], ["boss", 4]])
    const b: Battle = { you: side([unit("a", { w: [weapon()] })]), foe: mob(true), action: "charge", yours: SETTINGS, theirs: SETTINGS, fightBack: true }
    expect(theirReply(b)?.by.riled).toBe(true)
  })
})

describe("the attacker", () => {
  const squad = (w: Array<Weapon>, models = 5) => ({ models, w })

  it("loses the plainest weapons first", () => {
    const bolters = squad([weapon({ nm: "Boltgun", t: "r", n: 3 }), weapon({ nm: "Sniper", t: "r" }), weapon({ nm: "Missile", t: "r" }), weapon({ nm: "Knife", n: 5 })])
    expect(carried(bolters, 5)).toEqual([3, 1, 1, 5])
    expect(carried(bolters, 3)).toEqual([1, 1, 1, 3])
    expect(carried(bolters, 1).reduce((a, b) => a + b)).toBe(2)
    expect(carried(bolters, 0)).toEqual([0, 0, 0, 0])
  })

  it("counts a weapon's profiles as one weapon, and keeps both guns of a model that has two", () => {
    const pistols = squad([weapon({ t: "r", n: 1, alt: "p0:plasma" }), weapon({ t: "r", n: 1, alt: "p0:plasma" }), weapon({ t: "r", n: 5 })], 6)
    expect(carried(pistols, 3)).toEqual([1, 1, 2])
    expect(carried(squad([weapon({ t: "r", n: 4 })], 2), 1)).toEqual([2])
  })

  it("loses a leader's rules with the leader", () => {
    const rules = { buff: rule({ dmg: true, scope: "unit", fx: [{ hit: 1 }] }) }
    const boss = unit("boss", { kw: ["CHARACTER"], rules: ["buff"] })
    const men = unit("men", { models: 3, w: [weapon({ n: 3 })] })
    const on = side([unit("b")])
    const need = (by: Fighter) => rollAttack(ready({ by, on, action: "fight", settings: SETTINGS })!, seededDie(1)).weapons[0].hit.need
    expect(need(side([boss, men], rules))).toBe(2)
    expect(need(side([boss, men], rules, { boss: { dead: 1, hurt: 0 } }))).toBe(3)
  })

  it("swaps a weapon's profiles for each other", () => {
    const by = side([unit("a", { w: [weapon({ nm: "Standard", t: "r", alt: "p0:plasma" }), weapon({ nm: "Supercharge", t: "r", S: 8, AP: 3, D: 2, alt: "p0:plasma", kw: { hazardous: 1 } })] })])
    const attack: Attack = { by, on: side([unit("b")]), action: "shoot", settings: SETTINGS }
    const arms = ready(attack)!.arms
    expect(arms.map((x) => x.use)).toEqual([0, 1])
    expect(useWeapon(arms, arms[0].key, 1)).toEqual({ "a#0": 1, "a#1": 0 })
  })

  it("shares a weapon's profiles among the models left, however they were shared before", () => {
    const u = unit("a", { models: 6, w: [weapon({ nm: "Strike", n: 6, alt: "x" }), weapon({ nm: "Sweep", n: 6, alt: "x" })] })
    const use = { "a#0": 4, "a#1": 2 }
    const uses = (dead: number) =>
      ready({ by: side([u], {}, { a: { dead, hurt: 0 } }), on: side([unit("b")]), action: "fight", settings: { ...SETTINGS, use } })!.arms.map((x) => x.use)
    expect([uses(0), uses(1), uses(3)]).toEqual([[4, 2], [4, 1], [3, 0]])
  })

  it("is asked only about the marks that work in this phase", () => {
    const rules = {
      a: rule({ nm: "Shattered", mark: "shattered", global: true, fx: [{ phase: "ranged", ap: 1 }] }),
      b: rule({ nm: "Hunted", mark: "hunted", global: true, fx: [{ phase: "melee", ap: 1 }] })
    }
    const by = side([unit("a", { rules: ["a", "b"], w: [weapon(), weapon({ t: "r" })] })], rules)
    const asks = (action: Action) => choices(ready({ by, on: side([unit("b")]), action, settings: SETTINGS })!).switches.map((s) => s.key)
    expect([asks("charge"), asks("shoot")]).toEqual([["hunted"], ["shattered"]])
  })

  it("says which rules change nothing in this attack, and what they wait for", () => {
    const rules = {
      brawl: rule({ nm: "Might Is Right", dmg: true, cond: "charged", fx: [{ phase: "melee", a: 3 }] }),
      khan: rule({ nm: "For the Khan!", dmg: true, fx: [{ phase: "melee", grant: { lance: 1 } }] }),
      both: rule({ nm: "Lance and more", dmg: true, fx: [{ phase: "melee", grant: { lance: 1, lethal: 1 } }] }),
      hunter: rule({ nm: "Trophy Taker", dmg: true, fx: [{ when: "char", rrHit: "ones" }] }),
      tanks: rule({ nm: "Tank Hunters", dmg: true, fx: [{ vs: { only: ["VEHICLE"] }, hit: 1 }] }),
      always: rule({ nm: "Bladeguard", dmg: true, fx: [{ phase: "melee", hit: 1 }] })
    }
    const by = side([unit("a", { rules: Object.keys(rules), w: [weapon()] })], rules)
    const plain = side([unit("b")])
    const idle = (action: Action, on = plain, off: Settings["off"] = {}) =>
      Object.fromEntries(choices(ready({ by, on, action, settings: { ...SETTINGS, off } })!).rules.flatMap((x) => (x.idle ? [[x.id, x.idle]] : [])))
    expect(idle("fight")).toEqual({ brawl: ["charged"], khan: ["charged"], hunter: ["char"], tanks: [] })
    expect(idle("charge")).toEqual({ hunter: ["char"], tanks: [] })
    expect(idle("charge", side([unit("b", { kw: ["VEHICLE", "CHARACTER"] })]))).toEqual({})
    // one the players switched off can be switched on again
    expect(idle("charge", plain, { "a:brawl": true, "a:always": true })).toEqual({ hunter: ["char"], tanks: [] })
  })

  it("is riled up by a Waaagh!, which its own rules can wait for", () => {
    const rules = {
      waaagh: rule({ nm: "Waaagh!", txt: "(no text in the roster file)" }),
      dakka: rule({ nm: "Even More Dakka", dmg: true, cond: "riledUp", condNm: "Riled up", fx: [{ phase: "ranged", a: 1 }] })
    }
    const mek = (ids: Array<string>, riled: boolean): Fighter => ({ ...side([unit("mek", { rules: ids, w: [weapon({ t: "r" })] })], rules), riled })
    const shoot = (by: Fighter) => ready({ by, on: side([unit("b")]), action: "shoot", settings: SETTINGS })!
    const attacks = (by: Fighter) => rollAttack(shoot(by), seededDie(1)).weapons[0].attacks
    expect([attacks(mek(["waaagh", "dakka"], false)), attacks(mek(["waaagh", "dakka"], true))]).toEqual([1, 2])
    expect(choices(shoot(mek(["waaagh", "dakka"], false))).rules[0].idle).toEqual(["riledUp"])
    // its side has the switch, so it isn't asked again here
    expect(choices(shoot(mek(["waaagh", "dakka"], false))).switches).toEqual([])
    expect(choices(shoot(mek(["dakka"], false))).switches.map((s) => s.key)).toEqual(["riledUp"])
  })

  it("rolls for its own Hazardous weapons", () => {
    const by = side([unit("a", { w: [weapon({ t: "r", kw: { hazardous: 1 } })] })])
    const r = fight(by, side([unit("b")]), [1, /* hazard */ 2], {}, "shoot")
    expect(r.hazard).toMatchObject({ dice: [{ v: 2, ok: false }], hurts: [{ body: "a", lost: 1, mortal: true }] })
    expect(r.own).toEqual({ a: { dead: 0, hurt: 1 } })
  })

  it("is always shot at through cover when it has Stealth, whatever ignores cover", () => {
    const rules = { s: rule({ nm: "Stealth", src: "Core" }) }
    const gun = (kw: Weapon["kw"]) => side([unit("a", { w: [weapon({ t: "r", kw })] })])
    const need = (by: Fighter, on: Fighter, mod = MOD0) => rollAttack(ready({ by, on, action: "shoot", settings: { ...SETTINGS, mod } })!, seededDie(1)).weapons[0].hit.need
    const sneaky = side([unit("b", { rules: ["s"] })], rules)
    const plain = side([unit("b")])
    const cover = { ...MOD0, cover: true }
    expect([need(gun({}), plain), need(gun({}), plain, cover), need(gun({ ic: 1 }), plain, cover)]).toEqual([3, 4, 3])
    expect([need(gun({}), sneaky), need(gun({ ic: 1 }), sneaky)]).toEqual([4, 4])
  })

  it("lists what defends the target and isn't applied", () => {
    const rules = {
      a: rule({ nm: "Command Squad", txt: "Attacks that target this unit have -1 to wound rolls." }),
      b: rule({ nm: "Feel No Pain 5+", txt: "Each time a model with this ability would lose a wound…" }),
      c: rule({ nm: "Hailstrike", txt: "Friendly units’ ranged attacks that target that enemy unit have [IGNORES COVER]." }),
      d: rule({ nm: "Veiling Smoke", txt: "You can target this unit with the Smokescreen stratagem." })
    }
    expect(defences(side([unit("b", { rules: ["a", "b", "c", "d"] })], rules)).map((x) => x.rule.nm)).toEqual(["Command Squad"])
  })
})

// ---------- against the exact odds, on real lists ----------

const library: RuleBook = { ...seedData.rules, ...Object.fromEntries(LIBRARY_RULES.map((r) => [r.id, r.rule])) }
const ctx = { library, factionArmyRules: seedData.factionArmyRules, detachmentRules: seedData.detachmentRules, detachmentUnitGrants: seedData.detachmentUnitGrants }
const roster = (file: string) => {
  const { units, rules } = parseRosterSync(readFileSync(join("tests/fixtures/rosters", file), "utf8"), "", ctx)
  return { units, rules: { ...library, ...rules } }
}
const marines = roster("strike-force-cophasta.ros")
const custodes = roster("ten-thousand-and-no-more.ros")
const fightersOf = (list: ReturnType<typeof roster>) => attackerList(list.units, { combine: true }).map((u) => fighter(u, list))

describe("against the exact odds", () => {
  it("uses the weapons the matrix counts, for every unit of a list into every unit of another", () => {
    let pairs = 0
    for (const by of fightersOf(marines)) {
      for (const on of fightersOf(custodes)) {
        for (const action of ["charge", "shoot"] as const) {
          const r = ready({ by, on, action, settings: SETTINGS })
          if (!r) throw new Error(`${by.nm} into ${on.nm}: not ready`)
          // the engine, asked the same question as the list pages ask it
          const u = attackerList(by.units, { combine: true }).find((x) => x.nm === by.nm)!
          const rows = attackUnit(u, r.target, r.opts, { rules: by.rules, units: by.units }, action === "shoot" ? "ranged" : "melee").rows
          expect(r.arms.map((x) => x.use)).toEqual(rows.map((x) => (x.skipped ? 0 : x.w.n)))
          pairs++
        }
      }
    }
    expect(pairs).toBeGreaterThan(100)
  })

  it("never calls a rule idle that an attack's notes credit", () => {
    let credited = 0
    for (const [a, b] of [[marines, custodes], [custodes, marines]]) {
      for (const by of fightersOf(a)) {
        for (const on of fightersOf(b)) {
          for (const action of ["charge", "fight", "shoot"] as const) {
            const r = ready({ by, on, action, settings: SETTINGS })
            if (!r) continue
            const idle = new Set(choices(r).rules.flatMap((x) => (x.idle ? [x.r.nm] : [])))
            for (const { a } of r.armed) {
              for (const nm of planAttack(a, r.target, r.opts).profile.named) {
                credited++
                expect(idle.has(nm), `${nm}: ${by.nm} into ${on.nm}, ${action}`).toBe(false)
              }
            }
          }
        }
      }
    }
    expect(credited).toBeGreaterThan(100)
  })

  it("falls as the clear matrix says it will", () => {
    // every kind of attack there is in these lists, into single-profile units, which is what the exact odds can follow
    const into = fightersOf(custodes).filter((f) => f.members.length === 1)
    const from = fightersOf(marines)
    const times = 3000
    let worst = 0
    let checked = 0
    from.forEach((by, i) => {
      for (const action of ["charge", "shoot"] as const) {
        const on = into[(i * 2 + (action === "shoot" ? 1 : 0)) % into.length]
        const r = ready({ by, on, action, settings: SETTINGS })!
        if (!r.armed.length) continue
        const u = attackerList(by.units, { combine: true }).find((x) => x.nm === by.nm)!
        const rows = attackUnit(u, r.target, r.opts, { rules: by.rules, units: by.units }, r.opts.phase).rows
        const exact = leftOf(rows, r.target)
        const size = r.target.N * r.target.W
        const mean = exact.reduce((s, pr, left) => s + pr * (size - left), 0)
        const sd = Math.sqrt(exact.reduce((s, pr, left) => s + pr * (size - left - mean) ** 2, 0))
        const die = seededDie(1000 + i)
        const plans = new Map()
        let lost = 0
        let wiped = 0
        for (let k = 0; k < times; k++) {
          const report = rollAttack(r, die, plans)
          lost += report.woundsLost
          if (!modelsLeft({ ...on, lost: report.after })) wiped++
        }
        // within five standard errors: a fair roller misses that less than once in a million
        const err = (5 * Math.max(sd, 0.02)) / Math.sqrt(times)
        expect(Math.abs(lost / times - mean), `${by.nm} ${action} ${on.nm}: rolled ${lost / times}, exact ${mean}`).toBeLessThan(err)
        const p = exact[0]
        const perr = 5 * Math.sqrt(Math.max(p * (1 - p), 0.0005) / times)
        expect(Math.abs(wiped / times - p), `${by.nm} ${action} ${on.nm}: wiped ${wiped / times}, exact ${p}`).toBeLessThan(perr)
        worst = Math.max(worst, Math.abs(lost / times - mean) / (err / 5))
        checked++
      }
    })
    expect(checked).toBeGreaterThan(15)
    expect(worst).toBeLessThan(5)
  })
})

describe("a whole battle", () => {
  const battle = (over: Partial<Battle> = {}): Battle => ({
    you: side([unit("a", { models: 3, w: [weapon({ n: 3, A: 3, AP: 2, D: 2 })] })]),
    foe: side([unit("b", { models: 5, w: [weapon({ n: 5, A: 2 })] })]),
    action: "charge",
    yours: SETTINGS,
    theirs: SETTINGS,
    fightBack: true,
    ...over
  })

  it("has only the survivors fight back", () => {
    const roll = battleRoller(battle())!
    for (let seed = 1; seed <= 40; seed++) {
      const r = roll(seededDie(seed))
      const left = 5 - (r.foe.b?.dead ?? 0)
      expect(r.reply?.weapons[0].models ?? 0).toBe(left)
      expect(r.attack.action).toBe("charge")
      if (r.reply) expect(r.reply.action).toBe("fight")
    }
  })

  it("has nobody answer shooting, or when told not to", () => {
    const gun = side([unit("a", { w: [weapon({ t: "r" })] })])
    expect(battleRoller(battle({ you: gun, action: "shoot" }))!(seededDie(1)).reply).toBeNull()
    expect(battleRoller(battle({ fightBack: false }))!(seededDie(1)).reply).toBeNull()
  })

  it("starts from the losses a unit already has", () => {
    const lost = { b: { dead: 4, hurt: 1 } }
    const b = battle({ foe: { ...battle().foe, lost } })
    const r = battleRoller(b)!(seededDie(3))
    expect(outcome(b, r).foe).toBeLessThanOrEqual(1)
    expect(battleRoller(battle({ foe: { ...battle().foe, lost: { b: { dead: 5, hurt: 0 } } } }))).toBeNull()
  })

  it("forecasts what the dice usually do", () => {
    const b = battle()
    const f = forecast(b, 2000, seededDie(7))!
    expect([f.foe.counts, f.foe.of, f.you.of]).toEqual(["model", 5, 3])
    expect(f.foe.outcomes.reduce((s, o) => s + o.chance, 0)).toBeCloseTo(100, 6)
    const r = ready({ by: b.you, on: b.foe, action: "charge", settings: SETTINGS })!
    const rows = attackUnit(b.you.members[0], r.target, r.opts, { rules: {}, units: b.you.units }, "melee").rows
    const exact = leftOf(rows, r.target)
    const models = exact.reduce((s, pr, left) => s + pr * (5 - Math.ceil(left / 2)), 0)
    expect(Math.abs(f.foe.mean - models)).toBeLessThan(0.15)
  })

  it("rolls fair dice", () => {
    const n = 60_000
    const seen = [0, 0, 0, 0, 0, 0]
    for (let i = 0; i < n; i++) seen[fairDie(6) - 1]++
    // chi-squared with 5 degrees of freedom: over 40 is one in ten million
    expect(seen.reduce((s, x) => s + (x - n / 6) ** 2 / (n / 6), 0)).toBeLessThan(40)
  })
})
