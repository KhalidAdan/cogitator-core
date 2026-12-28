/** How an activation's results spread out: by hand, against the clear matrix, and against a simulation. */
import { describe, expect, it } from "vitest"
import { clearOf } from "~/domain/clear"
import { attackUnit } from "~/domain/engine"
import { attack, rows } from "~/domain/ledger"
import { defaultOpts } from "~/domain/options"
import type { RuleBook, Target, Unit, Weapon } from "~/domain/schema"
import { overkillOf, pickAttacker, spreadOf, spreadRows, swingiest } from "~/domain/spread"
import seed from "~/.server/seed/poc-seed.json"
import { pocBurningV2 } from "./helpers/poc"
import { simulate } from "./helpers/simulate"

// torrent hits every time and S12 into T2 wounds on a 2+, so each attack lands 5/6 of the time
const lands = 5 / 6
const weapon = (over: Partial<Weapon> = {}): Weapon => ({ nm: "Gun", t: "r", n: 1, A: 2, sk: 3, S: 12, AP: 0, D: 1, kw: { torrent: 1 }, ...over })
const target = (over: Partial<Target> = {}): Target => ({ id: "t", nm: "Target", pts: 100, T: 2, Sv: 7, inv: 0, W: 1, N: 1, fnp: 0, dr: 0, kw: "INFANTRY", cls: "inf", ...over })
const fire = (w: Array<Weapon>, t: Target) => {
  const u = { id: "u", nm: "Unit", pts: 100, models: 1, kw: [], rules: [], w } as unknown as Unit
  return attackUnit(u, t, defaultOpts(), { rules: {}, units: [] }).rows
}
const spread = (w: Array<Weapon>, t: Target) => spreadOf(fire(w, t), t)
const overkill = (w: Array<Weapon>, t: Target) => overkillOf(fire(w, t), t, spread(w, t))
/** Chance of `k` out of `n` attacks landing, as a percentage. */
const landing = (k: number, n: number) => {
  let pr = 100 * lands ** k * (1 - lands) ** (n - k)
  for (let i = 0; i < k; i++) pr = (pr * (n - i)) / (i + 1)
  return pr
}

describe("the spread of one matchup", () => {
  it("is the binomial when every attack is one model or none", () => {
    // 60 attacks into 100 W1 models: mean np, deviation √(np(1−p)), and a bell curve wide enough to read two of them off
    const s = spread([weapon({ A: 60 })], target({ N: 100 }))
    const sd = Math.sqrt(60 * lands * (1 - lands))
    expect(s.mean).toBeCloseTo(60 * lands, 8)
    expect(s.sd).toBeCloseTo(sd, 8)
    expect(Math.abs(s.wide.lo - (s.mean - 2 * sd))).toBeLessThan(1)
    expect(Math.abs(s.wide.hi - (s.mean + 2 * sd))).toBeLessThan(1)
    expect(Math.abs(s.usual.lo - (s.mean - sd))).toBeLessThan(1)
    expect(Math.abs(s.usual.hi - (s.mean + sd))).toBeLessThan(1)
  })

  it("gives each result its chance, and the chance of that or more", () => {
    const s = spread([weapon({ A: 2 })], target({ N: 2 }))
    expect(s.outcomes.map((o) => o.gone)).toEqual([0, 1, 2])
    expect(s.outcomes[0].chance).toBeCloseTo(100 * (1 - lands) ** 2, 8)
    expect(s.outcomes[1].chance).toBeCloseTo(100 * 2 * lands * (1 - lands), 8)
    expect(s.outcomes[2].chance).toBeCloseTo(100 * lands ** 2, 8)
    expect(s.outcomes[0].orMore).toBe(100)
    expect(s.outcomes[1].orMore).toBeCloseTo(100 * (1 - (1 - lands) ** 2), 8)
    expect(s.wipe).toBe(s.outcomes[2].chance)
  })

  it("counts a squad by models and a single model by wounds", () => {
    const squad = spread([weapon({ A: 3 })], target({ N: 2, W: 3 }))
    expect([squad.counts, squad.of]).toEqual(["model", 2])
    // one of two W3 models dies only if all three land
    expect(squad.outcomes[1].chance).toBeCloseTo(100 * lands ** 3, 8)
    const one = spread([weapon({ A: 3 })], target({ N: 1, W: 6 }))
    expect([one.counts, one.of]).toEqual(["wound", 6])
    expect(one.mean).toBeCloseTo(3 * lands, 8)
  })

  it("never runs a range below nothing or past a wipe", () => {
    // average 1.67 of 2, deviation 0.53: two of them either side would be 0.6 to 2.7 models
    const sure = spread([weapon({ A: 2 })], target({ N: 2 }))
    expect(sure.mean + 2 * sure.sd).toBeGreaterThan(2)
    expect(sure.wide).toEqual({ lo: 0, hi: 2 })
    const nothing = spread([], target({ N: 5 }))
    expect(nothing.wide).toEqual({ lo: 0, hi: 0 })
    expect([nothing.mean, nothing.sd, nothing.wipe]).toEqual([0, 0, 0])
    const overkill = spread([weapon({ A: 200 })], target({ N: 5 }))
    expect(overkill.wide).toEqual({ lo: 5, hi: 5 })
  })
})

describe("overkill", () => {
  it("opens up the wipe into the curve it was cut from", () => {
    // 20 attacks into 14 W1 models: 14 to 20 all land on "all of it" until there is more to lose
    const guns = [weapon({ A: 20 })]
    const t = target({ N: 14 })
    const over = overkill(guns, t)!
    expect(over.exact).toBeCloseTo(landing(14, 20), 8)
    expect(over.outcomes.map((o) => o.gone)).toEqual([15, 16, 17, 18, 19, 20])
    for (const o of over.outcomes) expect(o.chance).toBeCloseTo(landing(o.gone, 20), 8)
    expect(over.rest).toBeUndefined()
    expect(over.exact + over.outcomes[0].orMore).toBeCloseTo(spread(guns, t).wipe, 8)
  })

  it("adds wounds to a single model and models to a squad", () => {
    // three D2 hits do 6 to a lone W4 model, but in a W4 squad they kill one and damage the next
    const guns = [weapon({ A: 3, D: 2 })]
    const one = overkill(guns, target({ W: 4 }))!
    expect(one.outcomes.map((o) => o.gone)).toEqual([5, 6])
    expect(one.outcomes[0].chance).toBe(0)
    expect(one.outcomes[1].chance).toBeCloseTo(landing(3, 3), 8)
    expect(overkill(guns, target({ N: 2, W: 2 }))!.outcomes.map((o) => o.gone)).toEqual([3])
  })

  it("folds the unlikely end of the curve into one result", () => {
    const over = overkill([weapon({ A: 60 })], target({ N: 45 }))!
    const last = over.outcomes[over.outcomes.length - 1]
    expect(last.orMore).toBeGreaterThanOrEqual(1)
    expect(over.rest!.gone).toBe(last.gone + 1)
    expect(over.rest!.chance).toBeLessThan(1)
    expect(last.chance + over.rest!.chance).toBeCloseTo(last.orMore, 8)
  })

  it("is left out where there's next to none", () => {
    expect(overkill([], target({ N: 5 }))).toBeUndefined()
    // enough to wipe it, and never more
    expect(overkill([weapon({ A: 2 })], target({ N: 2 }))).toBeUndefined()
    // six in a row to wipe it, about one time in three, and D1 hits stop there
    expect(overkill([weapon({ A: 6 })], target({ W: 6 }))).toBeUndefined()
  })
})

describe("the view, on the reference list", () => {
  const list = pocBurningV2() as unknown as { units: Array<Unit>; rules: RuleBook; groups: Record<string, { nm: string; short: string }> }
  const targets = seed.targets as unknown as Array<Target>
  const ledger = { units: list.units, rules: { ...(seed.rules as unknown as RuleBook), ...list.rules }, groups: list.groups, targets, opts: defaultOpts() }
  const units = rows(ledger)
  const yriel = units.find((u) => u.nm === "Yriel + Voidscarred")!

  it("agrees with the clear matrix, holds what it says it holds, and adds up", () => {
    for (const u of units) {
      for (const { target: t, spread: s } of spreadRows(ledger, u)) {
        const c = clearOf(attack(ledger, u, t).rows, t)
        expect((s.mean / s.of) * 100).toBeCloseTo(c.cleared, 6)
        expect(s.wipe).toBeCloseTo(c.wipe, 8)
        expect(s.outcomes.reduce((sum, o) => sum + o.chance, 0)).toBeCloseTo(100, 6)
        const held = (r: { lo: number; hi: number }) => s.outcomes.slice(r.lo, r.hi + 1).reduce((sum, o) => sum + o.chance, 0)
        expect(held(s.wide)).toBeGreaterThanOrEqual(95 - 1e-6)
        expect(held(s.usual)).toBeGreaterThanOrEqual(68 - 1e-6)
        expect(s.wide.lo).toBeLessThanOrEqual(s.usual.lo)
        expect(s.wide.hi).toBeGreaterThanOrEqual(s.usual.hi)
      }
    }
  })

  it("splits every wipe into overkill without changing it", () => {
    let split = 0
    for (const u of units) {
      for (const { target: t, weapons, spread: s } of spreadRows(ledger, u)) {
        const over = overkillOf(weapons, t, s)
        if (!over) continue
        split++
        const parts = [...over.outcomes, ...(over.rest ? [over.rest] : [])]
        expect(over.exact + parts.reduce((sum, o) => sum + o.chance, 0)).toBeCloseTo(s.wipe, 6)
        expect(parts.map((o) => o.gone)).toEqual(parts.map((_, i) => s.of + 1 + i))
      }
    }
    expect(split).toBeGreaterThan(50)
  })

  for (const id of ["predator", "terminators", "mutalith"]) {
    it(`matches a simulation past the wipe of ${id}`, () => {
      const t = targets.find((x) => x.id.includes(id))!
      const weapons = attack(ledger, yriel, t).rows
      const over = overkillOf(weapons, t, spreadOf(weapons, t))!
      const more = t.N > 1 ? { ...t, N: t.N * 8 } : { ...t, W: t.W * 8 }
      const of = t.N > 1 ? more.N : more.W
      const rolled = new Array<number>(of + 1).fill(0)
      simulate(weapons, more, 200_000).forEach((share, wounds) => (rolled[of - (t.N > 1 ? Math.ceil(wounds / t.W) : wounds)] += share * 100))
      expect(Math.abs(over.exact - rolled[t.N > 1 ? t.N : t.W])).toBeLessThan(0.6)
      for (const o of over.outcomes) expect(Math.abs(o.chance - rolled[o.gone])).toBeLessThan(0.6)
    })
  }

  for (const id of ["terminators", "assault-terminators", "cadians"]) {
    it(`matches a simulation of Yriel and his Voidscarred into ${id}, result by result`, () => {
      const t = targets.find((x) => x.id === id)!
      const weapons = attack(ledger, yriel, t).rows
      const s = spreadOf(weapons, t)
      const rolled = new Array<number>(t.N + 1).fill(0)
      simulate(weapons, t, 200_000).forEach((share, wounds) => (rolled[t.N - Math.ceil(wounds / t.W)] += share * 100))
      for (const o of s.outcomes) expect(Math.abs(o.chance - rolled[o.gone])).toBeLessThan(0.6)
      const mean = rolled.reduce((sum, c, n) => sum + (c / 100) * n, 0)
      const sd = Math.sqrt(rolled.reduce((sum, c, n) => sum + (c / 100) * (n - mean) ** 2, 0))
      expect(Math.abs(s.sd - sd)).toBeLessThan(0.02)
    })
  }

  it("opens on the matchup the dice decide most", () => {
    const all = spreadRows(ledger, yriel)
    const top = swingiest(all)
    for (const r of all) expect(r.spread.sd / r.spread.of).toBeLessThanOrEqual(top.spread.sd / top.spread.of)
  })

  it("keeps the unit when attached units are split or joined", () => {
    const split = rows({ ...ledger, opts: { ...ledger.opts, combine: false } })
    const member = yriel.members![0]
    expect(pickAttacker(units, member)).toBe(yriel)
    expect(pickAttacker(split, yriel.id)?.grp).toBe(yriel.grp)
    expect(pickAttacker(split, member)?.id).toBe(member)
    expect(pickAttacker(units, "gone")).toBe(units[0])
    expect(pickAttacker([], null)).toBeUndefined()
  })
})
