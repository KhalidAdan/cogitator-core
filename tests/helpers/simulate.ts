/** A target attacked over and over with random dice, in the order `leftOf` uses: what the exact odds are checked against. */
import type { AttackChances, AttackRow } from "~/domain/attack"
import type { Target } from "~/domain/schema"

/** Share of `trials` that left the target with each number of wounds, by wounds left. */
export function simulate(rows: ReadonlyArray<AttackRow>, t: Target, trials: number): Float64Array {
  const pick = (dist: ReadonlyArray<readonly [number, number]>) => {
    let r = Math.random()
    for (const [v, p] of dist) {
      if ((r -= p) < 0) return v
    }
    return dist[dist.length - 1][0]
  }
  const order = rows
    .filter((r) => !r.skipped && r.chances && r.dealt)
    .sort((a, b) => (a.w.t === b.w.t ? (b.dmg ?? 0) - (a.dmg ?? 0) : a.w.t === "r" ? -1 : 1))
  const out = new Float64Array(t.N * t.W + 1)
  for (let i = 0; i < trials; i++) {
    let left = t.N * t.W
    const strike = (c: AttackChances, damage: number) => {
      const onModel = ((left - 1) % t.W) + 1
      let d = 0
      for (let i = 0; i < damage; i++) if (Math.random() < c.fnp) d++
      left = d >= onModel ? left - onModel : left - d
    }
    const toSave = (c: AttackChances) => {
      if (left && Math.random() < c.unsaved) strike(c, pick(c.damage))
    }
    const toWound = (c: AttackChances) => {
      const r = Math.random()
      if (r < c.mortal) strike(c, pick(c.mortalDamage))
      else if (r < c.mortal + c.wound) toSave(c)
    }
    for (const row of order) {
      const c = row.chances!
      for (let m = 0; m < row.w.n; m++) {
        const attacks = pick(c.perModel)
        for (let a = 0; a < attacks && left; a++) {
          const r = Math.random()
          if (r < c.crit) {
            if (c.lethal) toSave(c)
            else toWound(c)
            for (let s = 0; s < c.sus && left; s++) toWound(c)
          } else if (r < c.crit + c.normal) toWound(c)
        }
      }
    }
    out[left] += 1 / trials
  }
  return out
}
