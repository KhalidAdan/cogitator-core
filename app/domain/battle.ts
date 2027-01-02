/**
 * Battle mode: one unit attacks another and the dice are rolled, hit by hit
 * and save by save, as the two players would at the table.
 *
 * Nothing about an attack is worked out here. What a weapon needs to hit, to
 * wound and to get through (the rules that reach it, its abilities, the
 * modifiers) is the same `AttackPlan` the matrix averages (attack.ts). This
 * adds the other half, which the matrix never needed: a target that is a real
 * unit from a list, with Characters in it, models already lost, and a turn to
 * hit back.
 *
 * Who takes a wound follows the core rules (05.03, 05.04, 06.02, 19.02): the
 * bodyguard's Toughness while any of it is left; saves from the lowest roll up;
 * the wounded model first, Characters last, unless Precision picks one out;
 * mortal wounds after the rest.
 */
import { type Armed, type AttackPlan, damageOn, explain, planAttack, rerollBelow, rollDice, type Roller, saveTest, scoreWeapon, situationOf } from "./attack"
import { armedWeapons, attackUnit, combineUnits, effectiveRules, type EffectiveRule, type EngineContext, HALF_RANGE, MOD0, ruleKey } from "./engine"
import { ABILITY_WAITS, CLAUSE, clause, type ClauseCtx, isWhen } from "./fx"
import { availableMarks, availableOrders, type OrderInfo, situations } from "./ledger"
import { defaultOpts } from "./options"
import type { Fx, Mod, Opts, Reroll, Rule, RuleBook, Target, Unit, Weapon } from "./schema"
import { type Spread, spreadFrom } from "./spread"

// ---------- the two sides ----------

/** What a part of a unit has lost: models destroyed, and the wounds its damaged model is down. */
export interface Loss {
  readonly dead: number
  readonly hurt: number
}
/** Losses by datasheet, for the parts of a unit that have any. */
export type Casualties = Readonly<Record<string, Loss>>
export const UNHURT: Loss = { dead: 0, hurt: 0 }

/** A unit in a battle: its datasheets (a leader is one, the unit it joined another) and the list they come from. */
export interface Fighter {
  readonly nm: string
  readonly members: ReadonlyArray<Unit>
  readonly units: ReadonlyArray<Unit>
  readonly rules: RuleBook
  readonly lost: Casualties
  /** Orks: the Waaagh! has been called, or something else has riled this unit up. Nothing to a unit that can't be. */
  readonly riled: boolean
}

/** A unit of a list as a fighter. `unit` may be one datasheet or an attached unit (`attackerList`). */
export function fighter(
  unit: Unit,
  list: { readonly units: ReadonlyArray<Unit>; readonly rules: RuleBook },
  lost: Casualties = {},
  riled = false
): Fighter {
  const members = unit.combined ? list.units.filter((u) => unit.members?.includes(u.id)) : [unit]
  return { nm: unit.nm, members, units: list.units, rules: list.rules, lost, riled }
}

/** Models of a datasheet still standing. */
export const standing = (u: Pick<Unit, "id" | "models">, lost: Casualties): number => Math.max(0, u.models - (lost[u.id]?.dead ?? 0))
const alive = (f: Fighter): Array<Unit> => f.members.filter((u) => standing(u, f.lost) > 0)
export const modelsLeft = (f: Fighter): number => f.members.reduce((s, u) => s + standing(u, f.lost), 0)

/** "charge": it charged this turn. "fight": a combat already under way, or the other side hitting back. */
export type Action = "charge" | "fight" | "shoot"
const phaseOf = (action: Action) => (action === "shoot" ? "ranged" : "melee")

/** What the players say about one side's attack. */
export interface Settings {
  /** Situations and marks that are on, by key. */
  readonly flags: Readonly<Record<string, boolean>>
  /** Rules left out, by `ruleKey`. */
  readonly off: Readonly<Record<string, boolean>>
  /** The same modifiers as the modifier bar. */
  readonly mod: Mod
  /** Models using each weapon, by `Arm.key`, where it isn't what the app would pick. */
  readonly use: Readonly<Record<string, number>>
  /** The datasheet of the Character that Precision attacks are aimed at; "" for none. */
  readonly precision: string
  /** What the target has that its datasheet's numbers don't say: 0 leaves it as it is. */
  readonly guard: { readonly inv: number; readonly fnp: number; readonly dr: number }
}
export const SETTINGS: Settings = { flags: {}, off: {}, mod: MOD0, use: {}, precision: "", guard: { inv: 0, fnp: 0, dr: 0 } }

export interface Attack {
  readonly by: Fighter
  readonly on: Fighter
  readonly action: Action
  readonly settings: Settings
}

// ---------- the target ----------

/** Models that take wounds as one: a datasheet of the target unit. */
export interface Body {
  readonly id: string
  readonly nm: string
  readonly character: boolean
  readonly T: number
  readonly Sv: number
  readonly inv: number
  readonly W: number
  readonly fnp: number
  readonly dr: number
  /** At full strength. */
  readonly models: number
}

const ruleNames = (u: Unit, rules: RuleBook) => u.rules.flatMap((id) => (rules[id] ? [rules[id].nm] : []))
const isCharacter = (u: Unit) => !!u.kw?.includes("CHARACTER")
const better = (a: number, b: number) => (a && b ? Math.min(a, b) : a || b)

/** The Feel No Pain a datasheet always has ("Feel No Pain 5+"). One that only sometimes works is the players' to set. */
const feelNoPain = (u: Unit, rules: RuleBook) =>
  ruleNames(u, rules).reduce((best, nm) => better(best, +(nm.match(/^feel no pain (\d)\+?$/i)?.[1] ?? 0)), 0)

/** Every model left has Stealth, so the unit is always in cover against ranged attacks (24.33). */
const hasStealth = (f: Fighter) => alive(f).length > 0 && alive(f).every((u) => ruleNames(u, f.rules).some((nm) => /^stealth$/i.test(nm)))

/** The switch the library's rules wait for when they need a unit riled up (Even More Dakka). */
const RILED_UP = "riledUp"
/** The invulnerable save a riled up unit has. */
const RILED_SAVE = 5
/** Only units with the Waaagh! ability can be riled up. Rosters often print it without its text, so it goes by name. */
export const canBeRiled = (f: Pick<Fighter, "members" | "rules">) => f.members.some((u) => ruleNames(u, f.rules).some((nm) => /^waaagh!?$/i.test(nm)))

/** What a fighter takes wounds with, Characters last. A datasheet whose profile the roster didn't have isn't here. */
export function bodiesOf(f: Fighter, action: Action, guard: Settings["guard"] = SETTINGS.guard): Array<Body> {
  const given = better(guard.inv, f.riled && canBeRiled(f) ? RILED_SAVE : 0)
  return f.members
    .flatMap((u): Array<Body> => {
      const s = u.stats
      if (!s || !s.T || !s.W) return []
      return [
        {
          id: u.id,
          nm: u.nm,
          character: isCharacter(u),
          T: s.T,
          Sv: s.Sv,
          inv: better(s.invRangedOnly && action !== "shoot" ? 0 : (s.inv ?? 0), given),
          W: s.W,
          fnp: better(feelNoPain(u, f.rules), guard.fnp),
          dr: guard.dr,
          models: u.models
        }
      ]
    })
    .sort((a, b) => +a.character - +b.character)
}

const lossOf = (b: Pick<Body, "id">, lost: Casualties) => lost[b.id] ?? UNHURT
const left = (b: Body, lost: Casualties) => b.models - lossOf(b, lost).dead

/** The Toughness an attack is rolled against: the highest in the bodyguard, or among its Characters once they're alone. */
function toughness(bodies: ReadonlyArray<Body>, lost: Casualties): number {
  const up = bodies.filter((b) => left(b, lost) > 0)
  const guard = up.filter((b) => !b.character)
  return Math.max(1, ...(guard.length ? guard : up).map((b) => b.T))
}

/** Who takes the next wound: the one Precision picked, then the wounded before the whole, and Characters last. */
function takes(bodies: ReadonlyArray<Body>, lost: Casualties, first: string): Body | undefined {
  const rank = (b: Body) => (b.id === first ? -1 : (b.character ? 2 : 0) + (lossOf(b, lost).hurt ? 0 : 1))
  return bodies.filter((b) => left(b, lost) > 0).sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * A fighter as the engine's target: how many models there are for Blast, the keywords of everyone in it for Anti, and
 * the profile of whoever takes the first wound.
 */
export function targetOf(f: Fighter, action: Action, guard?: Settings["guard"]): Target | null {
  const bodies = bodiesOf(f, action, guard)
  const first = takes(bodies, f.lost, "")
  if (!first) return null
  const kw = [...new Set(alive(f).flatMap((u) => u.kw ?? []))]
  return {
    id: first.id,
    nm: f.nm,
    pts: f.members.reduce((s, u) => s + u.pts, 0),
    T: toughness(bodies, f.lost),
    Sv: first.Sv,
    inv: first.inv,
    W: first.W,
    N: modelsLeft(f),
    fnp: first.fnp,
    dr: first.dr,
    kw: kw.join(" ").toUpperCase(),
    cls: kw.includes("VEHICLE") || kw.includes("MONSTER") ? "veh" : "inf",
    stealth: hasStealth(f)
  }
}

// ---------- the attacker ----------

/**
 * How many of each weapon the survivors still have. The roster doesn't say which model carries what, so the plainest go
 * first, as most players would have it: a squad down to two keeps its sergeant's pistol and its missile launcher.
 */
export function carried(u: Pick<Unit, "models" | "w">, models: number): Array<number> {
  const all = u.models
  if (models >= all) return u.w.map((w) => w.n)
  if (models <= 0) return u.w.map(() => 0)
  // what every model has goes with the model; the rest can't outnumber the models
  const out = u.w.map((w) => (w.n >= all ? Math.floor((w.n * models) / all) : Math.min(w.n, models)))
  for (const t of ["r", "m"] as const) {
    // weapons only some models have, a weapon's profiles counting once
    const slots = new Map<string, Array<number>>()
    u.w.forEach((w, i) => {
      if (w.t !== t || w.n >= all || w.kw.extra) return
      const k = w.alt || `#${i}`
      slots.set(k, [...(slots.get(k) ?? []), i])
    })
    const size = (s: ReadonlyArray<number>) => u.w[s[0]].n
    const have = [...slots.values()].reduce((s, x) => s + size(x), 0)
    // some models have two of them, so there's no telling whose went
    if (have > all) continue
    const now = [...slots.values()].map((s) => ({ s, n: size(s) }))
    for (let over = have - models; over > 0; over--) now.reduce((a, b) => (b.n > a.n ? b : a)).n--
    for (const { s, n } of now) for (const i of s) out[i] = n
  }
  return out
}

/** One weapon the attacker could use. */
export interface Arm {
  readonly key: string
  /** The datasheet carrying it. */
  readonly owner: string
  readonly ownerNm: string
  readonly w: Weapon
  /** How many the survivors have. */
  readonly have: number
  /** How many are used: the players' number, or the app's pick. */
  readonly use: number
  /** Why the app wouldn't use it. */
  readonly why?: string
}

/** An attack worked out as far as it can be before any dice: weapons chosen, target known, options settled. */
export interface Ready {
  readonly attack: Attack
  readonly arms: ReadonlyArray<Arm>
  readonly target: Target
  readonly bodies: ReadonlyArray<Body>
  /** The weapons being used, hardest hitting first, as the clear matrix has them. */
  readonly armed: ReadonlyArray<{ readonly arm: Arm; readonly a: Armed }>
  readonly opts: Opts
}

const optsFor = (a: Attack, target: Target): Opts => ({
  ...defaultOpts(),
  phase: phaseOf(a.action),
  flags: {
    ...a.settings.flags,
    ...(canBeRiled(a.by) ? { [RILED_UP]: a.by.riled } : {}),
    charged: a.action === "charge",
    char: /CHARACTER/.test(target.kw)
  },
  off: a.settings.off,
  mods: { all: a.settings.mod }
})

/** Everything about an attack but the dice. Null when there is nobody left on one side, or the roster has no profile for the target. */
export function ready(attack: Attack): Ready | null {
  const { by, on, action, settings } = attack
  const target = targetOf(on, action, settings.guard)
  const members = alive(by)
  if (!target || !members.length) return null
  const t = action === "shoot" ? "r" : "m"
  const opts = optsFor(attack, target)

  const slots = members.flatMap((u) => {
    const have = carried(u, standing(u, by.lost))
    return u.w.flatMap((w, i) => (w.t === t && have[i] > 0 ? [{ key: `${u.id}#${i}`, u, w, have: have[i] }] : []))
  })
  /** The attacker with these weapons, in the order of `slots`. */
  const unitWith = (weapons: ReadonlyArray<{ readonly u: Unit; readonly w: Weapon }>) => {
    const units = members.map((u) => ({ ...u, w: weapons.filter((x) => x.u.id === u.id).map((x) => x.w) }))
    const ctx: EngineContext = { rules: by.rules, units }
    return { unit: combineUnits("battle", units), ctx }
  }

  // the app's pick is the engine's: the best profile into this target, the pistol rule, Hunter profiles on what they can hit
  const all = unitWith(slots.map((s) => ({ u: s.u, w: { ...s.w, n: s.have } })))
  const picked = attackUnit(all.unit, target, opts, all.ctx).rows
  // a weapon's profiles are shared among the models left, who may be fewer than when the players shared them out
  const free = new Map<string, number>()
  const arms = slots.map((s, i): Arm => {
    const why = picked[i].skipped
    const asked = settings.use[s.key]
    const weapon = s.w.alt ? `${s.u.id}:${s.w.alt}` : s.key
    const room = free.get(weapon) ?? s.have
    const use = asked === undefined ? (why ? 0 : room) : Math.max(0, Math.min(room, Math.trunc(asked) || 0))
    free.set(weapon, room - use)
    return {
      key: s.key,
      owner: s.u.id,
      ownerNm: s.u.nm,
      w: s.w,
      have: s.have,
      use,
      ...(why ? { why } : {})
    }
  })

  const using = arms.flatMap((arm, i) => (arm.use ? [{ arm, u: slots[i].u, w: { ...arm.w, n: arm.use, alt: undefined, off: undefined } }] : []))
  const now = unitWith(using)
  const armed = armedWeapons(now.unit, opts, now.ctx)
    .map((a, i) => ({ arm: using[i].arm, a, hits: scoreWeapon(a, target, opts).dmg ?? 0 }))
    .sort((x, y) => y.hits - x.hits)
  return { attack, arms, target, bodies: bodiesOf(on, action, settings.guard), armed, opts }
}

/** `n` models on one weapon. Where it's one of several a model picks from, the others give up what it takes. */
export function useWeapon(arms: ReadonlyArray<Arm>, key: string, n: number): Record<string, number> {
  const arm = arms.find((x) => x.key === key)
  if (!arm) return {}
  const out: Record<string, number> = { [key]: Math.max(0, Math.min(arm.have, Math.trunc(n) || 0)) }
  if (!arm.w.alt) return out
  let free = arm.have - out[key]
  for (const x of arms) {
    if (x === arm || x.owner !== arm.owner || x.w.alt !== arm.w.alt) continue
    out[x.key] = Math.min(x.use, free)
    free -= out[x.key]
  }
  return out
}

// ---------- what the players can set ----------

export interface Switch {
  readonly key: string
  readonly label: string
  readonly hint: string
}

/** A rule that reaches the attacker. */
export interface Reaching extends EffectiveRule {
  readonly key: string
  /** Set when it changes nothing in this attack: the switches it waits for, by key, if that's why. */
  readonly idle?: ReadonlyArray<string>
}

/** What changes this attack: the rules that reach it, and the situations, marks and Orders worth asking about. */
export interface Choices {
  readonly rules: ReadonlyArray<Reaching>
  readonly switches: ReadonlyArray<Switch>
  readonly orders: ReadonlyArray<OrderInfo>
  /** Something here works within half range. */
  readonly half: boolean
  /** Characters in the target that a Precision weapon could pick out. */
  readonly precision: ReadonlyArray<Body>
  /** Rules that read like they change damage and aren't modelled. */
  readonly missing: ReadonlyArray<Rule>
}

/** What a clause still needs before it changes an attack: the switches it waits for. Null when it changes it already. */
function needs(e: Fx, c: ClauseCtx): ReadonlyArray<string> | null {
  const off = (k: string | undefined) => !!k && !c.flags[k]
  const does = (Object.keys(e) as Array<keyof Fx>).filter((k) => e[k] && CLAUSE[k] && !isWhen(CLAUSE[k]))
  // Lance without a charge is an ability the weapon has and can't use
  const abilities = does.every((k) => k === "grant") ? Object.keys(e.grant ?? {}) : []
  const dormant = abilities.length > 0 && abilities.every((k) => off(ABILITY_WAITS[k]))
  const keys = [...(e.when && off(e.when) ? [e.when] : []), ...(dormant ? abilities.map((k) => ABILITY_WAITS[k]) : [])]
  return !keys.length && clause(e).reaches(c) ? null : keys
}

/** Why a rule changes nothing in this attack, as `Reaching.idle`. Switched off by the players doesn't count as a reason. */
function idleIn(r: Ready, x: EffectiveRule, armed: ReadonlyArray<Armed>): ReadonlyArray<string> | undefined {
  if (x.r.cond && !r.opts.flags[x.r.cond] && !armed.some((a) => a.flags[x.r.cond!])) return [x.r.cond]
  const phase = phaseOf(r.attack.action)
  const mine = armed.filter((a) => a.rules.some((y) => y.id === x.id && y.owner === x.owner))
  const waiting = (x.r.fx ?? []).filter((e) => !e.phase || e.phase === phase).flatMap((e) => mine.map((a) => needs(e, situationOf(a, r.target, r.opts))))
  return waiting.includes(null) ? undefined : [...new Set(waiting.flatMap((w) => w ?? []))]
}

export function choices(r: Ready): Choices {
  const { attack: a, arms } = r
  const { by } = a
  const phase = phaseOf(a.action)
  const members = alive(by)
  const unit = combineUnits("battle", members)
  const inPhase = (x: Rule) => !x.fx?.length || x.fx.some((e) => !e.phase || e.phase === phase)
  const reach = effectiveRules(unit, members, by.rules).filter(({ r }) => inPhase(r))
  const marks = availableMarks(by.units, by.rules)
  const listWide = Object.values(by.rules).filter((x) => x.mark && x.global && !x.lib && inPhase(x) && marks.some((m) => m.key === x.mark))

  const waits = new Set<string>()
  for (const x of [...reach.map((e) => e.r), ...listWide]) {
    if (x.mark) waits.add(x.mark)
    if (x.cond) waits.add(x.cond)
    for (const s of x.switches ?? []) waits.add(s.key)
    for (const e of x.fx ?? []) {
      if (e.phase && e.phase !== phase) continue
      if (e.when) waits.add(e.when)
      if (e.whenNot) waits.add(e.whenNot)
      if (e.grant?.heavy) waits.add("stationary")
    }
  }
  if (phase === "ranged" && arms.some((x) => x.w.kw.heavy)) waits.add("stationary")
  // the action and the target's own keywords settle these two
  waits.delete("charged")
  waits.delete("char")
  // and the unit's own side says whether it's riled up
  if (canBeRiled(by)) waits.delete(RILED_UP)

  // every weapon they could use, with nothing switched off, to see which rules would change something
  const units = members.map((u) => ({ ...u, w: arms.filter((x) => x.owner === u.id).map((x) => x.w) }))
  const armed = armedWeapons(combineUnits("battle", units), { ...r.opts, off: {} }, { rules: by.rules, units })

  const mine = [...situations(by.units, by.rules), ...marks]
  return {
    rules: reach.filter(({ r }) => r.fx?.length && !r.mark).map((e) => ({ ...e, key: ruleKey(e.owner, e.id), idle: idleIn(r, e, armed) })),
    switches: mine.filter((s, i) => waits.has(s.key) && mine.findIndex((x) => x.key === s.key) === i).map(({ key, label, hint }) => ({ key, label, hint })),
    orders: availableOrders(by.units, by.rules),
    half: waits.has(HALF_RANGE) || (phase === "ranged" && (!!a.settings.mod.rf || arms.some((x) => x.w.kw.melta || x.w.kw.rf))),
    precision: arms.some((x) => x.w.kw.precision && x.use) ? r.bodies.filter((b) => b.character && left(b, a.on.lost) > 0) : [],
    missing: members.flatMap((u) => u.rules.flatMap((id) => (by.rules[id]?.todo ? [by.rules[id]] : [])))
  }
}

/** Reads like it changes what attacks do to the unit that has it. */
const DEFENDS = /attacks?\b[^.]{0,60}\b(targets?|allocated to)\b[^.]{0,30}\b(this|its|the bearer|a model in)|invulnerable save|feel no pain|save rolls?|to be hit|ranged attacks with strength|damage set to 0/i

/** Rules the target has that may change what it suffers, for the players to apply: the engine only models attacking ones. */
export function defences(f: Fighter): Array<{ readonly rule: Rule; readonly by: string }> {
  return alive(f).flatMap((u) =>
    u.rules.flatMap((id) => {
      const rule = f.rules[id]
      if (!rule || !DEFENDS.test(rule.txt) || /^(stealth|feel no pain \d\+?)$/i.test(rule.nm)) return []
      return [{ rule, by: u.nm }]
    })
  )
}

// ---------- the dice ----------

/** One D6 on the table. */
export interface Die {
  readonly v: number
  /** What it showed before it was re-rolled. */
  readonly was?: number
  readonly ok: boolean
  readonly crit?: boolean
}

/** Saves one part of the target made against a weapon. */
export interface Saves {
  readonly body: string
  readonly nm: string
  /** 7 or more: there was no save to roll. */
  readonly need: number
  readonly inv: boolean
  readonly dice: ReadonlyArray<Die>
}

/** One wound that got through, and what it did. */
export interface Hurt {
  readonly body: string
  readonly nm: string
  readonly mortal: boolean
  /** Dice rolled for its damage, after any re-roll. */
  readonly faces: ReadonlyArray<number>
  /** What the attack did before Feel No Pain. */
  readonly damage: number
  /** Feel No Pain rolls, one for each wound the model would have lost. */
  readonly fnp: ReadonlyArray<Die>
  /** Wounds the model lost. */
  readonly lost: number
  readonly killed: boolean
}

export interface WeaponReport {
  readonly key: string
  readonly nm: string
  readonly ownerNm: string
  readonly models: number
  readonly attacks: number
  /** Dice rolled for the number of attacks. */
  readonly attackDice: ReadonlyArray<number>
  /** `hits`: what goes on, extra hits included. `lethal`: how many of those wound without rolling. */
  readonly hit: { readonly auto: boolean; readonly need: number; readonly dice: ReadonlyArray<Die>; readonly hits: number; readonly extra: number; readonly lethal: number }
  /** `wounds` go to saves, `mortal` straight through (Devastating Wounds). */
  readonly wound: { readonly need: number; readonly dice: ReadonlyArray<Die>; readonly wounds: number; readonly mortal: number }
  readonly saves: ReadonlyArray<Saves>
  readonly hurts: ReadonlyArray<Hurt>
  /** Wounds left over when there was nobody left to take them. */
  readonly spare: number
  readonly killed: number
  readonly notes: ReadonlyArray<string>
}

export interface AttackReport {
  readonly by: string
  readonly on: string
  readonly action: Action
  readonly weapons: ReadonlyArray<WeaponReport>
  /** Weapons whose turn came with nobody left to attack, so they weren't rolled. */
  readonly unused: ReadonlyArray<Arm>
  /** Hazard rolls for the attacker's own Hazardous weapons, and what they did to it. */
  readonly hazard: { readonly dice: ReadonlyArray<Die>; readonly hurts: ReadonlyArray<Hurt> } | null
  readonly killed: number
  readonly woundsLost: number
  /** The target's losses after it, and the attacker's own. */
  readonly after: Casualties
  readonly own: Casualties
}

/** Roll `n` dice needing `need`, each re-rolled at most once, before modifiers (01.05.02): `need` already has them in it. */
function test(n: number, need: number, critOn: number, reroll: Reroll | null, die: Roller): Array<Die> {
  return Array.from({ length: n }, () => {
    const first = die(6)
    const again = reroll === "all" ? first < need : reroll === "ones" && first === 1
    const v = again ? die(6) : first
    return { v, ok: v >= need, ...(v >= critOn ? { crit: true } : {}), ...(again ? { was: first } : {}) }
  })
}

const count = <A>(list: ReadonlyArray<A>, f: (a: A) => boolean | undefined) => list.reduce((s, x) => s + (f(x) ? 1 : 0), 0)

/** One model of `b` takes `damage`: Feel No Pain for each wound it would lose, and nothing left over for the next. */
function suffer(b: Body, lost: Record<string, Loss>, damage: number, how: Pick<Hurt, "mortal" | "faces">, die: Roller): Hurt {
  const was = lossOf(b, lost)
  const room = b.W - was.hurt
  const fnp: Array<Die> = []
  let gone = 0
  for (let i = 0; i < damage && gone < room; i++) {
    if (b.fnp) {
      const v = die(6)
      fnp.push({ v, ok: v >= b.fnp })
      if (v >= b.fnp) continue
    }
    gone++
  }
  const killed = gone >= room
  lost[b.id] = killed ? { dead: was.dead + 1, hurt: 0 } : { dead: was.dead, hurt: was.hurt + gone }
  return { body: b.id, nm: b.nm, damage, fnp, lost: gone, killed, ...how }
}

function rollWeapon(r: Ready, arm: Arm, a: Armed, lost: Record<string, Loss>, plans: Map<string, AttackPlan>, die: Roller): WeaponReport {
  const { bodies, opts } = r
  // the plan only changes with the Toughness, once the bodyguard is gone
  const T = toughness(bodies, lost)
  const id = `${arm.key}:${T}`
  let plan = plans.get(id)
  if (!plan) plans.set(id, (plan = planAttack(a, { ...r.target, T }, opts)))
  const first = a.w.kw.precision || plan.profile.kw.precision ? r.attack.settings.precision : ""

  const attackDice: Array<number> = []
  let attacks = 0
  for (let m = 0; m < a.w.n; m++) {
    const { total, faces } = rollDice(a.w.A, die)
    attackDice.push(...faces)
    attacks += Math.max(0, total + plan.volley.extra)
  }

  const { hit, wound } = plan
  const hitDice = hit.auto ? [] : test(attacks, hit.need, hit.critOn, hit.reroll, die)
  const crits = count(hitDice, (d) => d.crit)
  // Sustained Hits D6 is kept as its average, 3.5: three extra hits, and a fourth half the time
  let extra = 0
  for (let i = 0; i < crits; i++) extra += Math.floor(hit.sus) + (hit.sus % 1 && die(2) === 2 ? 1 : 0)
  const hits = (hit.auto ? attacks : count(hitDice, (d) => d.ok)) + extra
  const lethal = hit.lethal ? crits : 0

  const woundDice = test(hits - lethal, wound.need, wound.critOn, wound.reroll, die)
  const mortal = wound.dev ? count(woundDice, (d) => d.crit) : 0
  const wounds = count(woundDice, (d) => d.ok) - mortal + lethal

  const hurts: Array<Hurt> = []
  const roll = (b: Body, isMortal: boolean) => {
    const below = rerollBelow(plan.damage, b, isMortal)
    let d = rollDice(plan.damage.D, die)
    if (below !== null && damageOn(plan.damage, b, d.total, isMortal) < below) d = rollDice(plan.damage.D, die)
    // all of it, where the averages stop at the model's wounds: Feel No Pain is rolled for every point
    const damage = damageOn(plan.damage, { W: Infinity, dr: b.dr }, d.total, isMortal)
    hurts.push(suffer(b, lost, damage, { mortal: isMortal, faces: d.faces }, die))
  }

  // one save for each wound, all rolled together and used from the lowest up
  const saves = new Map<string, { test: ReturnType<typeof saveTest>; nm: string; dice: Array<Die> }>()
  const saveDice = Array.from({ length: wounds }, () => die(6)).sort((x, y) => x - y)
  let spare = 0
  for (const v of saveDice) {
    const b = takes(bodies, lost, first)
    if (!b) {
      spare++
      continue
    }
    let s = saves.get(b.id)
    if (!s) saves.set(b.id, (s = { test: saveTest(plan.ap, b), nm: b.nm, dice: [] }))
    const ok = v >= s.test.need
    s.dice.push({ v, ok })
    if (!ok) roll(b, false)
  }
  for (let i = 0; i < mortal; i++) {
    const b = takes(bodies, lost, first)
    if (b) roll(b, true)
    else spare++
  }

  return {
    key: arm.key,
    nm: arm.w.nm,
    ownerNm: arm.ownerNm,
    models: a.w.n,
    attacks,
    attackDice,
    hit: { auto: hit.auto, need: hit.need, dice: hitDice, hits, extra, lethal },
    wound: { need: wound.need, dice: woundDice, wounds, mortal },
    saves: [...saves].map(([body, s]) => ({ body, nm: s.nm, need: s.test.need, inv: s.test.inv, dice: s.dice })),
    hurts,
    spare,
    killed: count(hurts, (h) => h.killed),
    notes: explain(a, plan)
  }
}

/** Hazard rolls (06.03): one for each Hazardous weapon used, a mortal wound on a 1 or 2, or three when it's all Monsters and Vehicles. */
function hazards(r: Ready, die: Roller): { hazard: AttackReport["hazard"]; own: Casualties } {
  const { by, action } = r.attack
  const n = r.armed.reduce((s, { a }) => s + (a.w.kw.hazardous ? a.w.n : 0), 0)
  if (!n) return { hazard: null, own: by.lost }
  const own: Record<string, Loss> = { ...by.lost }
  const bodies = bodiesOf(by, action)
  const big = alive(by).every((u) => u.kw?.includes("MONSTER") || u.kw?.includes("VEHICLE"))
  const dice = test(n, 3, 7, null, die)
  const hurts: Array<Hurt> = []
  for (let i = count(dice, (d) => !d.ok) * (big ? 3 : 1); i > 0; i--) {
    const b = takes(bodies, own, "")
    if (b) hurts.push(suffer(b, own, 1, { mortal: true, faces: [] }, die))
  }
  return { hazard: { dice, hurts }, own }
}

/** Roll an attack, weapon by weapon. `plans` can be shared between rolls of the same attack. */
export function rollAttack(r: Ready, die: Roller, plans: Map<string, AttackPlan> = new Map()): AttackReport {
  const { by, on, action } = r.attack
  const lost: Record<string, Loss> = { ...on.lost }
  const weapons: Array<WeaponReport> = []
  const unused: Array<Arm> = []
  for (const { arm, a } of r.armed) {
    if (takes(r.bodies, lost, "")) weapons.push(rollWeapon(r, arm, a, lost, plans, die))
    else unused.push(arm)
  }
  const hurts = weapons.flatMap((w) => w.hurts)
  return {
    by: by.nm,
    on: on.nm,
    action,
    weapons,
    unused,
    ...hazards(r, die),
    killed: count(hurts, (h) => h.killed),
    woundsLost: hurts.reduce((s, h) => s + h.lost, 0),
    after: lost
  }
}

// ---------- the whole exchange ----------

export interface Battle {
  readonly you: Fighter
  readonly foe: Fighter
  readonly action: Action
  readonly yours: Settings
  readonly theirs: Settings
  /** In melee, whoever is left of the other unit fights back. */
  readonly fightBack: boolean
}

export interface BattleReport {
  readonly attack: AttackReport
  readonly reply: AttackReport | null
  /** Both sides' losses at the end of it. */
  readonly you: Casualties
  readonly foe: Casualties
}

export const yourAttack = (b: Battle): Attack => ({ by: b.you, on: b.foe, action: b.action, settings: b.yours })
/** The answer to it, from whoever is left. Nobody answers shooting. */
export const theirReply = (b: Battle, you: Casualties = b.you.lost, foe: Casualties = b.foe.lost): Attack | null =>
  b.action === "shoot" || !b.fightBack ? null : { by: { ...b.foe, lost: foe }, on: { ...b.you, lost: you }, action: "fight", settings: b.theirs }

/**
 * A battle ready to be rolled as often as you like. The reply depends on who is left to make it, so each strength it
 * is made at is worked out once and kept.
 */
export function battleRoller(b: Battle): ((die: Roller) => BattleReport) | null {
  const first = ready(yourAttack(b))
  if (!first) return null
  const plans = new Map<string, AttackPlan>()
  const replies = new Map<string, { r: Ready | null; plans: Map<string, AttackPlan> }>()
  return (die) => {
    const attack = rollAttack(first, die, plans)
    const key = JSON.stringify([attack.own, attack.after])
    let back = replies.get(key)
    if (!back) {
      const a = theirReply(b, attack.own, attack.after)
      replies.set(key, (back = { r: a && ready(a), plans: new Map() }))
    }
    const reply = back.r?.armed.length ? rollAttack(back.r, die, back.plans) : null
    return { attack, reply, you: reply?.after ?? attack.own, foe: reply?.own ?? attack.after }
  }
}

/** What a unit has lost between two counts: models, or wounds when it's a single model. */
function goneOf(f: Fighter, action: Action) {
  const models = modelsLeft(f)
  const only = models === 1 ? bodiesOf(f, action).find((b) => standing(b, f.lost) > 0) : undefined
  const from = only ? only.W - lossOf(only, f.lost).hurt : models
  return {
    of: from,
    counts: only ? ("wound" as const) : ("model" as const),
    gone: (lost: Casualties) => {
      const now = { ...f, lost }
      if (!only) return models - modelsLeft(now)
      return modelsLeft(now) ? lossOf(only, lost).hurt - lossOf(only, f.lost).hurt : from
    }
  }
}

/** How a battle usually goes, from rolling it over and over. */
export interface Forecast {
  readonly foe: Spread
  readonly you: Spread
}

/** What one report comes to on the forecast's scale: how much each side lost. */
export const outcome = (b: Battle, r: Pick<BattleReport, "you" | "foe">) => ({
  foe: goneOf(b.foe, b.action).gone(r.foe),
  you: goneOf(b.you, b.action).gone(r.you)
})

export function forecast(b: Battle, times: number, die: Roller): Forecast | null {
  const roll = battleRoller(b)
  if (!roll) return null
  const tally = (f: Fighter) => {
    const g = goneOf(f, b.action)
    const chances = new Array<number>(g.of + 1).fill(0)
    return { add: (lost: Casualties) => (chances[g.gone(lost)] += 100 / times), spread: () => spreadFrom(chances, g.counts) }
  }
  const foe = tally(b.foe)
  const you = tally(b.you)
  for (let i = 0; i < times; i++) {
    const r = roll(die)
    foe.add(r.foe)
    you.add(r.you)
  }
  return { foe: foe.spread(), you: you.spread() }
}

// ---------- dice to roll with ----------

/** Fair dice, from the browser's cryptographic randomness: nobody at the table can say they're loaded. */
export const fairDie: Roller = (sides) => {
  const limit = 256 - (256 % sides)
  const byte = new Uint8Array(1)
  do crypto.getRandomValues(byte)
  while (byte[0] >= limit)
  return (byte[0] % sides) + 1
}

/** The same dice every time for the same seed (mulberry32), for the forecast and the tests. */
export function seededDie(seed: number): Roller {
  let s = seed >>> 0
  return (sides) => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), s | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * sides) + 1
  }
}
