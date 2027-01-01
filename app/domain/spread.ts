/**
 * How one activation's results spread out: the chance of every result, and the
 * range most of them fall in.
 *
 * The same question as rolling the fight a million times and plotting it, but
 * worked out instead of rolled: clear.ts already keeps a chance for every state
 * the target can be left in, and this reads the spread off those chances. So
 * it's what the million would settle on, with no luck left in it, for a few
 * milliseconds in the browser.
 *
 * Results count as the clear matrix counts them: a squad by its models, a
 * single model by its wounds.
 */
import { leftOf } from "./clear"
import type { AttackRow } from "./attack"
import { attack, type Ledger } from "./ledger"
import type { Target, Unit } from "./schema"

/** One possible result: this many models (or wounds) gone. Chances are percentages. */
export interface Outcome {
  readonly gone: number
  readonly chance: number
  /** Chance of this many or more. */
  readonly orMore: number
}

/** The results from `lo` to `hi`, both included. */
export interface Range {
  readonly lo: number
  readonly hi: number
}

export interface Spread {
  /** What is counted: a squad's models, or a single model's wounds. */
  readonly counts: "model" | "wound"
  /** How many of them the target has. */
  readonly of: number
  /** One per result, from none to all of them. */
  readonly outcomes: ReadonlyArray<Outcome>
  readonly mean: number
  /** Standard deviation, in models or wounds. */
  readonly sd: number
  /** The middle 68% of results or a little more: one standard deviation either side, on a bell curve. */
  readonly usual: Range
  /** The middle 95% or a little more: two standard deviations. */
  readonly wide: Range
  /** Chance none of it is left. */
  readonly wipe: number
}

/** Percentage of results left off each end of the two ranges. */
const USUAL_TAIL = 16
const WIDE_TAIL = 2.5

/**
 * The middle of the results, dropping no more than `tail` percent off each end.
 *
 * Not the mean give or take so many standard deviations: results pile up at
 * "none" and "all of it", so that range runs below zero or past a wipe. Where
 * the results do make a bell curve, the two agree.
 */
function middle(chances: ReadonlyArray<number>, tail: number): Range {
  let lo = 0
  let hi = chances.length - 1
  for (let cut = chances[lo]; cut <= tail && lo < hi; cut += chances[lo]) lo++
  for (let cut = chances[hi]; cut <= tail && hi > lo; cut += chances[hi]) hi--
  return { lo, hi }
}

/** The chance of each result, by how many models (or wounds) are gone. */
function tally(weapons: ReadonlyArray<AttackRow>, t: Pick<Target, "N" | "W">): Array<number> {
  const squad = t.N > 1
  const of = squad ? t.N : t.W
  const chances = new Array<number>(of + 1).fill(0)
  leftOf(weapons, t).forEach((pr, wounds) => {
    chances[of - (squad ? Math.ceil(wounds / t.W) : wounds)] += pr * 100
  })
  return chances
}

export const spreadOf = (weapons: ReadonlyArray<AttackRow>, t: Pick<Target, "N" | "W">): Spread => spreadFrom(tally(weapons, t), t.N > 1 ? "model" : "wound")

/** The spread of any results, from the percentage chance of each: none gone, one, two, up to all of them. */
export function spreadFrom(chances: ReadonlyArray<number>, counts: Spread["counts"]): Spread {
  const of = chances.length - 1
  const outcomes: Array<Outcome> = []
  let orMore = 0
  for (let gone = of; gone >= 0; gone--) {
    orMore += chances[gone]
    // everything is none or more; the sum can miss 100 by a rounding error
    outcomes.unshift({ gone, chance: chances[gone], orMore: gone ? orMore : 100 })
  }
  const mean = chances.reduce((s, c, gone) => s + (c / 100) * gone, 0)
  return {
    counts,
    of,
    outcomes,
    mean,
    sd: Math.sqrt(chances.reduce((s, c, gone) => s + (c / 100) * (gone - mean) ** 2, 0)),
    usual: middle(chances, USUAL_TAIL),
    wide: middle(chances, WIDE_TAIL),
    wipe: chances[of]
  }
}

/** What a wipe is made of: the results that just do it, and the ones with something to spare. */
export interface Overkill {
  /** Chance of destroying exactly all of it. */
  readonly exact: number
  /** One per result past that, had the target had more to lose. With `exact` and `rest` they add up to the wipe. */
  readonly outcomes: ReadonlyArray<Outcome>
  /** The end of the curve, too unlikely to go through one by one: this many or more. */
  readonly rest?: Outcome
}

/** Percentage of results at which the overkill is cut short. */
const OVERKILL_TAIL = 1

/**
 * Where the curve goes past a wipe, or nothing if it hardly does.
 *
 * A target can't lose more than it has, so every result that would have done
 * more lands on "all of it", and a wipe towers over the curve it belongs to.
 * Here the same attacks go on into a target with more models, or one model with
 * more wounds. Up to the wipe nothing changes. A single hit still counts for no
 * more than the real model's wounds.
 */
export function overkillOf(weapons: ReadonlyArray<AttackRow>, t: Pick<Target, "N" | "W">, s: Spread): Overkill | undefined {
  if (s.wipe < OVERKILL_TAIL) return undefined
  let chances: Array<number>
  let room = 1
  do {
    room *= 2
    chances = tally(weapons, t.N > 1 ? { N: t.N * room, W: t.W } : { N: 1, W: t.W * room })
  } while (chances[chances.length - 1] >= OVERKILL_TAIL)
  const past: Array<Outcome> = []
  let rest: Outcome | undefined
  let orMore = 0
  for (let gone = chances.length - 1; gone > s.of; gone--) {
    orMore += chances[gone]
    if (orMore >= OVERKILL_TAIL) past.unshift({ gone, chance: chances[gone], orMore })
    else if (orMore > 0) rest = { gone, chance: orMore, orMore }
  }
  return past.length ? { exact: chances[s.of], outcomes: past, rest } : undefined
}

export const within = (n: number, r: Range): boolean => n >= r.lo && n <= r.hi

// ---------- the view ----------

export interface SpreadRow {
  readonly target: Target
  readonly weapons: ReadonlyArray<AttackRow>
  readonly spread: Spread
}

/** One unit into every benchmark target, the ones it clears the most of first. */
export const spreadRows = (l: Ledger, u: Unit): Array<SpreadRow> =>
  l.targets
    .map((target) => {
      const weapons = attack(l, u, target).rows
      return { target, weapons, spread: spreadOf(weapons, target) }
    })
    .sort((a, b) => b.spread.mean / b.spread.of - a.spread.mean / a.spread.of)

/** The matchup the dice decide the most: the widest standard deviation, as a share of the target. */
export const swingiest = (rows: ReadonlyArray<SpreadRow>): SpreadRow =>
  rows.reduce((a, b) => (b.spread.sd / b.spread.of > a.spread.sd / a.spread.of ? b : a))

/**
 * The attacker a link asks for, among the rows on show. Switching "attached units" swaps a leader and its squad for
 * one row or back, so either finds the other.
 */
export const pickAttacker = (units: ReadonlyArray<Unit>, id: string | null): Unit | undefined =>
  units.find((u) => u.id === id) ?? units.find((u) => !!id && (u.members?.includes(id) || `grp-${u.grp}` === id)) ?? units[0]
