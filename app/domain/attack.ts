/**
 * One weapon against one target: the attack sequence.
 *
 * 1. **resolve**: everything that changes the attack, added up into one
 *    Profile. The modifier bar, the rules that reach the attacker and the core
 *    abilities that work as modifiers (Heavy, Lance, Twin-linked) are all
 *    effect clauses, read through the vocabulary in fx.ts, so they combine by
 *    the same rules: hit and wound modifiers capped at ±1, the strongest
 *    re-roll, the best of a granted ability.
 * 2. **plan**: what every roll needs: how many attacks, hits on a 3+, wounds on
 *    a 4+, the AP, the damage. Arithmetic on the weapon, the target and the
 *    profile; no words, and no dice yet.
 * 3. **the averages**: what those rolls come to, as means and chances, for the
 *    matrix, the clear matrix and the dice spread.
 * 4. **explain**: the notes on the breakdown, from the plan.
 *
 * The plan is what the whole app shares. Everything here averages it; battle.ts
 * rolls it, one dice at a time.
 */
import type { EffectiveRule, ResolvedMod } from "./engine"
import { clause, type ClauseCtx, kwCond, type Profile, startProfile } from "./fx"
import { antiCond, antiOf } from "./keywords"
import type { Dice, Fx, Opts, Reroll, Target, Weapon } from "./schema"

// ---------- dice ----------

const DICE = /^(\d*)D(\d+)(?:\+(\d+))?$/

/** Dice expressions are few and repeat on every target, so their mean and distribution are kept. */
const means = new Map<Dice, number>()
const dists = new Map<Dice, ReadonlyArray<readonly [number, number]>>()

/** Mean of a dice expression (`"2D6+1"` → 8). */
export function avgDice(x: Dice): number {
  let m = means.get(x)
  if (m === undefined) means.set(x, (m = mean(x)))
  return m
}

/** Exact distribution of a dice expression as `[value, probability]` pairs. */
export function diceDist(x: Dice): ReadonlyArray<readonly [number, number]> {
  let d = dists.get(x)
  if (!d) dists.set(x, (d = distribution(x)))
  return d
}

function mean(x: Dice): number {
  if (typeof x === "number") return x
  const m = String(x).trim().toUpperCase().match(DICE)
  if (m) {
    const k = m[1] ? +m[1] : 1
    const f = +m[2]
    const add = m[3] ? +m[3] : 0
    return (k * (f + 1)) / 2 + add
  }
  const n = parseFloat(x)
  return Number.isNaN(n) ? 0 : n
}

function distribution(x: Dice): Array<[number, number]> {
  if (typeof x === "number") return [[x, 1]]
  const m = String(x).trim().toUpperCase().match(DICE)
  if (!m) {
    const n = parseFloat(x)
    return [[Number.isNaN(n) ? 0 : n, 1]]
  }
  const k = m[1] ? +m[1] : 1
  const f = +m[2]
  const add = m[3] ? +m[3] : 0
  let dist = new Map<number, number>([[0, 1]])
  for (let i = 0; i < k; i++) {
    const nd = new Map<number, number>()
    for (const [v, p] of dist) for (let r = 1; r <= f; r++) nd.set(v + r, (nd.get(v + r) || 0) + p / f)
    dist = nd
  }
  return [...dist].map(([v, p]) => [v + add, p])
}

/** A die: a whole number from 1 to `sides`. */
export type Roller = (sides: number) => number

/** Roll a dice expression: what it comes to, and the faces when there were dice to roll. */
export function rollDice(x: Dice, die: Roller): { readonly total: number; readonly faces: ReadonlyArray<number> } {
  const m = typeof x === "number" ? null : x.trim().toUpperCase().match(DICE)
  if (!m) return { total: avgDice(x), faces: [] }
  const faces = Array.from({ length: m[1] ? +m[1] : 1 }, () => die(+m[2]))
  return { total: faces.reduce((a, b) => a + b, 0) + (m[3] ? +m[3] : 0), faces }
}

export function woundNeed(S: number, T: number): number {
  if (S >= 2 * T) return 2
  if (S > T) return 3
  if (S === T) return 4
  if (2 * S <= T) return 6
  return 5
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

export interface AttackRow {
  readonly w: Weapon
  /** Why the row is not counted (pistol rule, the other profile was better…). */
  skipped?: string
  models?: number
  attacks?: number
  /** Hits per attack, sustained hits included. */
  hit?: number
  /** Chance one attack hits. */
  hitChance?: number
  /** Extra hits per attack from Sustained Hits. */
  susExtra?: number
  lethalShare?: number
  /** Wounds per hit. */
  wound?: number
  /** Share of wounds that get past the save. */
  fail?: number
  /** Damage per unsaved wound. */
  dmg?: number
  dealt?: number
  notes?: Array<string>
  /** The same rolls as chances, for following the weapon attack by attack (clear.ts). */
  chances?: AttackChances
}

type Dist = ReadonlyArray<readonly [number, number]>

/** One weapon's rolls as chances, where the rest of a row holds averages. */
export interface AttackChances {
  /** Attacks from each model carrying it, as `[attacks, chance]` pairs. */
  readonly perModel: Dist
  /** Chance one attack hits, and hits critically. */
  readonly normal: number
  readonly crit: number
  /** Extra hits from a critical hit, and whether a critical hit wounds without rolling. */
  readonly sus: number
  readonly lethal: boolean
  /** Chance one wound roll goes to a save, and that it's a mortal wound. */
  readonly wound: number
  readonly mortal: number
  /** Chance a wound gets past the save. */
  readonly unsaved: number
  /** What gets through one wound and one mortal wound, spill-over already lost, as `[damage, chance]` pairs. */
  readonly damage: Dist
  readonly mortalDamage: Dist
  /** Share of damage that gets past Feel No Pain. */
  readonly fnp: number
}

/** One weapon of an attacker, with what reaches it whatever the target (engine.ts prepares these). */
export interface Armed {
  readonly w: Weapon
  /** The modifier bar's settings for this weapon. */
  readonly md: ResolvedMod
  /** The rules that reach it, list-wide marks included. */
  readonly rules: ReadonlyArray<EffectiveRule>
  /** Keywords of the unit making the attack, for effects that only reach some attackers. */
  readonly attackerKw: string
  /** The weapon's name, lower case, without an attached unit's "Member: " prefix. */
  readonly name: string
  /** Situation switches as this weapon's unit sees them: the list's, plus what the modifier bar sets for it ("order", "halfrange"). */
  readonly flags: Readonly<Record<string, boolean>>
}

/** One weapon against one target, ready to roll: what each step of the attack sequence needs. */
export interface AttackPlan {
  readonly volley: Volley
  readonly hit: HitTest
  readonly wound: WoundTest
  /** The attack's AP, as a positive number: what it takes off an armour save. */
  readonly ap: number
  readonly damage: DamageTest
  /** What the rules, the modifier bar and the core abilities added up to, for the notes. */
  readonly profile: Profile
}

/** What a rule's clauses are checked against when this weapon attacks this target. */
export function situationOf({ w, md, flags, attackerKw, name }: Armed, tgt: Target, opts: Opts): ClauseCtx {
  return { ranged: w.t === "r", flags, targetKw: targetKeywords(tgt, opts), attackerKw, weaponName: name, weaponKw: w.kw ?? {}, cover: md.cover }
}

export function planAttack(a: Armed, tgt: Target, opts: Opts): AttackPlan {
  const { w, md } = a
  const c = situationOf(a, tgt, opts)
  const { ranged, targetKw } = c
  const p = resolve(abilitiesAgainst(w, targetKw), md, a.rules, c)
  return {
    volley: volleyOf(w, p, tgt, ranged, md.half),
    hit: hitTest(w, p, ranged, md.cover, !!tgt.stealth),
    wound: woundTest(w, p, tgt, targetKw),
    ap: Math.max(0, (w.AP || 0) + p.ap),
    damage: damageTest(w, p, md.half),
    profile: p
  }
}

export function scoreWeapon(a: Armed, tgt: Target, opts: Opts): Omit<AttackRow, "w"> {
  const { w } = a
  const plan = planAttack(a, tgt, opts)
  const { extra } = plan.volley

  const attacks = w.n * (avgDice(w.A) + extra)
  const hit = hitChances(plan.hit)
  const wound = woundChances(plan.wound, hit)
  const pass = saveFails(saveTest(plan.ap, tgt))
  const damage = damageChances(plan.damage, tgt)

  const unsavedPerAttack = wound.normal * pass + wound.mortal
  const dealt = attacks * (wound.normal * pass * damage.normal + wound.mortal * damage.mortal) * damage.fnp
  const perHit = hit.perAttack ? wound.perAttack / hit.perAttack : 0
  const fail = wound.perAttack ? unsavedPerAttack / wound.perAttack : 0
  const denom = attacks * hit.perAttack * perHit * fail
  return {
    models: w.n,
    attacks,
    hit: hit.perAttack,
    hitChance: hit.normal + hit.crit,
    susExtra: hit.crit * plan.hit.sus,
    lethalShare: hit.perAttack ? hit.autoWounds / hit.perAttack : 0,
    wound: perHit,
    fail,
    dmg: denom ? dealt / denom : damage.normal * damage.fnp,
    dealt,
    notes: explain(a, plan),
    chances: {
      perModel: diceDist(w.A).map(([v, pr]) => [v + extra, pr] as const),
      normal: hit.normal,
      crit: hit.crit,
      sus: plan.hit.sus,
      lethal: plan.hit.lethal,
      wound: wound.rollSaves,
      mortal: wound.rollMortal,
      unsaved: pass,
      damage: damage.dist,
      mortalDamage: damage.mortalDist,
      fnp: damage.fnp
    }
  }
}

// ---------- 1. resolve ----------

/** The core abilities that work as modifiers. They are checked after the rules, which can grant them. */
const CORE = [
  { ability: "heavy", name: "Heavy", fx: { phase: "ranged", when: "stationary", hit: 1 } },
  { ability: "lance", name: "Lance", fx: { phase: "melee", when: "charged", wound: 1 } },
  { ability: "tl", name: "Twin-linked", fx: { rrWound: "all" } }
].map((k) => ({ ...k, clause: clause(k.fx as Fx) }))

const BAR_REROLL = { off: undefined, "1s": "ones", full: "all" } as const

/**
 * The modifier bar, as a clause; null when nothing in it changes the attack.
 * Cover and half range describe the table, not the attack, so they stay situations.
 * The engine hands over the same settings object for every target, so it is worked out once.
 */
const bars = new WeakMap<ResolvedMod, Fx | null>()
function barFor(md: ResolvedMod): Fx | null {
  let out = bars.get(md)
  if (out === undefined) bars.set(md, (out = barClause(md)))
  return out
}

function barClause(md: ResolvedMod): Fx | null {
  if (!md.hit && !md.wound && !md.ap && !md.s && !md.a && !md.d && !md.sus && !md.lethal && !md.rf && md.rrHit === "off" && md.rrWound === "off") {
    return null
  }
  const grant: Record<string, number> = {}
  if (md.sus) grant.sus = 1
  if (md.lethal) grant.lethal = 1
  if (md.rf) grant.rf = md.rf
  return {
    hit: md.hit,
    wound: md.wound,
    s: md.s,
    ap: md.ap,
    a: md.a,
    d: md.d,
    rrHit: BAR_REROLL[md.rrHit],
    rrWound: BAR_REROLL[md.rrWound],
    grant
  }
}

function resolve(kw: Record<string, any>, md: ResolvedMod, rules: ReadonlyArray<EffectiveRule>, c: ClauseCtx): Profile {
  const p = startProfile(kw)
  const bar = barFor(md)
  if (bar) clause(bar).addTo(p, "Modifier bar", true, c)
  for (const x of rules) {
    if (!x.r.fx) continue
    let named = false
    for (const e of x.r.fx) {
      const k = clause(e)
      if (k.reaches(c) && k.addTo(p, x.r.nm, false, c)) named = true
    }
    if (named) p.named.push(x.r.nm)
  }
  for (const k of CORE) {
    if (p.kw[k.ability] && k.clause.reaches(c)) {
      k.clause.addTo(p, k.name, false, c)
      p.core.push(k.name)
    }
  }
  return p
}

/** The target's keywords, with CHARACTER when the "Target is a Character unit" switch is on. */
function targetKeywords(tgt: Target, opts: Opts): string {
  let k = String(tgt.kw || "").toUpperCase()
  if (opts.flags.char && !/CHARACTER/.test(k)) k += " CHARACTER"
  return k
}

/** The weapon's abilities, minus any whose keyword condition the target doesn't meet. */
function abilitiesAgainst(w: Weapon, targetKw: string): Record<string, any> {
  const kw: Record<string, any> = { ...(w.kw || {}) }
  if (kw.when) for (const k of Object.keys(kw.when)) if (!kwCond(kw.when[k], targetKw)) delete kw[k]
  return kw
}

// ---------- 2. plan ----------

interface Volley {
  /** Attacks from each model on top of the weapon's own Attacks (which may be dice): rules, Blast, Cleave and Rapid Fire. */
  readonly extra: number
  readonly blast: number
  readonly cleave: number
  readonly rapidFire: number
}

function volleyOf(w: Weapon, p: Profile, tgt: Target, ranged: boolean, half: boolean): Volley {
  const perFive = (x: unknown) => Math.floor(tgt.N / 5) * (+(x as number) || 1)
  const blast = p.kw.blast ? perFive(p.kw.blast) : 0
  const cleave = p.kw.cleave && !ranged ? perFive(p.kw.cleave) : 0
  const rapidFire = ranged && half ? p.kw.rf || 0 : 0
  return { extra: p.a + blast + cleave + rapidFire, blast, cleave, rapidFire }
}

/** How cover played out: ignored by the weapon, ignored by a rule, or worsening BS. */
type CoverOutcome = "ic" | "rule" | "applied" | null

interface HitTest {
  /** Hits without rolling (Torrent), so never critically. */
  readonly auto: boolean
  /** Hits on this or better, with every modifier already in it. */
  readonly need: number
  /** Critical hits on this or better. */
  readonly critOn: number
  readonly reroll: Reroll | null
  /** Extra hits from a critical hit; an average where the ability rolls for it (Sustained Hits D3). */
  readonly sus: number
  /** A critical hit wounds without rolling. */
  readonly lethal: boolean
  readonly cover: CoverOutcome
}

function hitTest(w: Weapon, p: Profile, ranged: boolean, cover: boolean, stealth: boolean): HitTest {
  const abilities = { sus: p.kw.sus || 0, lethal: !!p.kw.lethal }
  if (p.kw.torrent) return { auto: true, need: 1, critOn: p.critHit, reroll: null, cover: null, ...abilities }
  const ignorePenalty = p.ignoresPenalties.length > 0
  const hitMod = clamp(p.hitPlus + (ignorePenalty ? 0 : p.hitMinus), -1, 1)
  let bs = w.sk - p.skill
  let outcome: CoverOutcome = null
  if (ranged && (cover || stealth)) {
    // Ignores Cover doesn't work on Stealth (core rules 24.18)
    if (p.kw.ic && !stealth) outcome = "ic"
    else if (ignorePenalty) outcome = "rule"
    else {
      // 11th edition: cover worsens BS, a characteristic change rather than a modifier
      bs += 1
      outcome = "applied"
    }
  }
  return { auto: false, need: Math.min(clamp(bs - hitMod, 2, 6), p.critHit), critOn: p.critHit, reroll: p.rrHit, cover: outcome, ...abilities }
}

interface WoundTest {
  readonly need: number
  /** Critical wounds on this or better: 6, or what an Anti ability makes it. */
  readonly critOn: number
  readonly reroll: Reroll | null
  /** A critical wound is a mortal wound (Devastating Wounds). */
  readonly dev: boolean
  /** The Anti- ability that met this target, if any. */
  readonly anti: readonly [string, number] | null
}

function woundTest(w: Weapon, p: Profile, tgt: Target, targetKw: string): WoundTest {
  const need = clamp(woundNeed(w.S + p.s, tgt.T) - clamp(p.wound, -1, 1), 2, 6)
  // the best of the weapon's Anti abilities that this target has the keyword for (or, for Anti-non-X, lacks it)
  let anti: readonly [string, number] | null = null
  if (p.kw.anti) {
    for (const [k, n] of Object.entries(antiOf(p.kw.anti))) if (kwCond(antiCond(k), targetKw) && (!anti || n < anti[1])) anti = [k, n]
  }
  const critOn = anti ? Math.min(6, anti[1]) : 6
  return { need: Math.min(need, critOn), critOn, reroll: p.rrWound, dev: !!p.kw.dev, anti }
}

export interface SaveTest {
  /** Saved on this or better; 7 or more can't be. */
  readonly need: number
  /** The invulnerable save is the better of the two. */
  readonly inv: boolean
}

/** The save a model makes against an attack: its armour after AP, or its invulnerable save when that's better. */
export function saveTest(ap: number, on: Pick<Target, "Sv" | "inv">): SaveTest {
  const sv = on.Sv + ap
  return on.inv && on.inv < sv ? { need: on.inv, inv: true } : { need: sv, inv: false }
}

interface DamageTest {
  /** The weapon's Damage, which may be dice. */
  readonly D: Dice
  /** Added to it: Melta and the rules. */
  readonly add: number
  readonly melta: number
  readonly reroll: boolean
}

function damageTest(w: Weapon, p: Profile, half: boolean): DamageTest {
  const melta = p.kw.melta && half ? p.kw.melta : 0
  return { D: w.D, add: melta + p.d, melta, reroll: p.rrDmg && diceDist(w.D).length > 1 }
}

/**
 * What a damage roll of `v` does to one model: its damage reduction taken off (but not off a mortal wound), and nothing
 * past the wounds it has, since damage doesn't spill over.
 */
export function damageOn(d: DamageTest, on: Pick<Target, "W" | "dr">, v: number, mortal: boolean): number {
  return Math.min(!mortal && on.dr ? Math.max(1, v + d.add - on.dr) : v + d.add, on.W)
}

/** The damage below which a roll is worth re-rolling: the first roll's mean. Null when it can't be. */
export function rerollBelow(d: DamageTest, on: Pick<Target, "W" | "dr">, mortal: boolean): number | null {
  return d.reroll ? diceDist(d.D).reduce((s, [v, pr]) => s + damageOn(d, on, v, mortal) * pr, 0) : null
}

// ---------- 3. the averages ----------

interface HitChances {
  /** Chance of a normal hit and of a critical one, per attack. */
  readonly normal: number
  readonly crit: number
  /** Hits per attack, sustained hits included. */
  readonly perAttack: number
  /** Hits that go on to roll to wound, per attack; lethal hits skip it. */
  readonly toWound: number
  readonly autoWounds: number
}

const reroll = (rr: Reroll | null, success: number, crit: number): [number, number] => {
  if (rr === "all") return [success + (1 - success) * success, crit + (1 - success) * crit]
  if (rr === "ones") return [success + success / 6, crit + crit / 6]
  return [success, crit]
}

function hitChances(t: HitTest): HitChances {
  const [success, crit] = t.auto ? [1, 0] : reroll(t.reroll, (7 - t.need) / 6, (7 - t.critOn) / 6)
  const normal = success - crit
  return {
    normal,
    crit,
    perAttack: normal + crit * (1 + t.sus),
    toWound: normal + crit * t.sus + (t.lethal ? 0 : crit),
    autoWounds: t.lethal ? crit : 0
  }
}

interface WoundChances {
  /** Wounds per attack that go to saves, and mortal wounds from Devastating Wounds. */
  readonly normal: number
  readonly mortal: number
  readonly perAttack: number
  /** The same two, per wound roll. */
  readonly rollSaves: number
  readonly rollMortal: number
}

function woundChances(t: WoundTest, hit: HitChances): WoundChances {
  const [success, crit] = reroll(t.reroll, (7 - t.need) / 6, (7 - t.critOn) / 6)
  const rolled = hit.toWound * success
  const crits = hit.toWound * crit
  return {
    normal: (t.dev ? rolled - crits : rolled) + hit.autoWounds,
    mortal: t.dev ? crits : 0,
    perAttack: rolled + hit.autoWounds,
    rollSaves: t.dev ? success - crit : success,
    rollMortal: t.dev ? crit : 0
  }
}

/** Chance a wound gets past the save. */
const saveFails = (t: SaveTest): number => (t.need >= 7 ? 1 : clamp((t.need - 1) / 6, 0, 1))

interface DamageChances {
  /** Expected damage per unsaved wound, and per mortal wound. */
  readonly normal: number
  readonly mortal: number
  /** Share of damage that gets past Feel No Pain. */
  readonly fnp: number
  /** The same two as `[damage, chance]` pairs. */
  readonly dist: Dist
  readonly mortalDist: Dist
}

function damageChances(d: DamageTest, tgt: Target): DamageChances {
  const rolls = diceDist(d.D)
  const spread = (mortal: boolean): Dist => {
    const below = rerollBelow(d, tgt, mortal)
    const on = (v: number) => damageOn(d, tgt, v, mortal)
    const out = new Map<number, number>()
    const add = (v: number, pr: number) => out.set(v, (out.get(v) ?? 0) + pr)
    const again = below === null ? 0 : rolls.reduce((s, [v, pr]) => (on(v) < below ? s + pr : s), 0)
    for (const [v, pr] of rolls) {
      if (below === null || on(v) >= below) add(on(v), pr)
      add(on(v), again * pr)
    }
    return [...out].filter(([, pr]) => pr > 0)
  }
  const mean = (dist: Dist) => dist.reduce((s, [v, pr]) => s + v * pr, 0)
  const dist = spread(false)
  const mortalDist = spread(true)
  return { normal: mean(dist), mortal: mean(mortalDist), fnp: tgt.fnp ? (tgt.fnp - 1) / 6 : 1, dist, mortalDist }
}

// ---------- 4. explain ----------

/** The modifier bar in a few words, when it is set for this weapon. */
function barNote(md: ResolvedMod, baseRf: number, ranged: boolean): string | null {
  const mn: Array<string> = []
  if (md.hit) mn.push(`${md.hit > 0 ? "+" : "−"}${Math.abs(md.hit)} hit`)
  if (md.wound) mn.push(`${md.wound > 0 ? "+" : "−"}${Math.abs(md.wound)} wound`)
  if (md.ap) mn.push(`${md.ap > 0 ? "+" : "−"}${Math.abs(md.ap)} AP`)
  if (md.s) mn.push(`${md.s > 0 ? "+" : "−"}${Math.abs(md.s)} S`)
  if (md.a) mn.push(`${md.a > 0 ? "+" : "−"}${Math.abs(md.a)} A`)
  if (md.d) mn.push(`${md.d > 0 ? "+" : "−"}${Math.abs(md.d)} D`)
  if (md.sus) mn.push("Sustained 1")
  if (md.lethal) mn.push("Lethal")
  if (md.rrHit !== "off") mn.push(`re-roll hits ${md.rrHit === "1s" ? "of 1" : "(full)"}`)
  if (md.rrWound !== "off") mn.push(`re-roll wounds ${md.rrWound === "1s" ? "of 1" : "(full)"}`)
  if (md.rf && ranged && md.rf > baseRf && !md.half) mn.push(`Rapid Fire ${md.rf} (idle: not within half range)`)
  return mn.length ? "Modifier: " + mn.join(", ") : null
}

/** The breakdown's notes, in the order of the attack sequence. */
export function explain(a: Armed, r: AttackPlan): Array<string> {
  const p = r.profile
  const notes: Array<string> = []
  // the weapon's own Rapid Fire, which a rule or the bar may have raised
  const bar = barNote(a.md, a.w.kw?.rf || 0, a.w.t === "r")
  if (bar) notes.push(bar)
  notes.push(...p.named)

  if (p.shown.a) notes.push(`+${p.shown.a} A`)
  if (r.volley.blast) notes.push(`Blast +${r.volley.blast}`)
  if (r.volley.cleave) notes.push(`Cleave +${r.volley.cleave}`)
  if (r.volley.rapidFire) notes.push(`Rapid Fire +${r.volley.rapidFire}`)

  const ignoring = p.ignoresPenalties[0]
  if (p.core.includes("Heavy")) notes.push("Heavy")
  if (p.shown.skill) notes.push(`${p.shown.skill > 0 ? "+" : "−"}${Math.abs(p.shown.skill)} BS/WS`)
  if (ignoring && p.hitMinus < 0 && !r.hit.auto) notes.push(`${ignoring}: ignores the penalty to hit`)
  if (r.hit.auto) notes.push("Torrent")
  else {
    if (r.hit.cover === "ic") notes.push("Ignores cover")
    else if (r.hit.cover === "rule") notes.push(`${ignoring}: ignores the cover penalty`)
    else if (r.hit.cover === "applied") notes.push("Cover −1 BS")
    if (p.critHit < 6) notes.push(`Critical hits on ${p.critHit}+`)
  }
  if (r.hit.sus && !r.hit.auto) notes.push(`Sustained ${r.hit.sus}`)
  if (r.hit.lethal && !r.hit.auto) notes.push("Lethal Hits")

  if (p.shown.s) notes.push(`+${p.shown.s} S`)
  if (p.core.includes("Lance")) notes.push("Lance")
  if (r.wound.anti) notes.push(`Anti-${String(r.wound.anti[0]).toLowerCase()} ${r.wound.anti[1]}+`)
  if (p.rrWound === "all" && p.kw.tl) notes.push("Twin-linked")
  if (r.wound.dev) notes.push("Devastating")

  if (p.shown.ap) notes.push(`+${p.shown.ap} AP`)
  if (r.damage.melta) notes.push(`Melta +${r.damage.melta}`)
  if (p.shown.d) notes.push(`+${p.shown.d} D`)
  if (p.kw.oneshot) notes.push("One Shot: once per battle")
  return notes
}
