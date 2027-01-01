/**
 * What the dice said: how the fight came out for each side, then every weapon's
 * hits, wounds, saves and damage, a row of dice for each step.
 */
import {
  type Arm,
  type AttackReport,
  type Battle,
  type BattleReport,
  bodiesOf,
  type Casualties,
  type Die,
  type Fighter,
  type Forecast,
  type Hurt,
  modelsLeft,
  outcome,
  standing,
  UNHURT,
  type WeaponReport
} from "~/domain/battle"
import type { Range, Spread } from "~/domain/spread"
import { chance, f1, plural } from "./ledger"

/** "3", or "2 to 5". */
export const span = (r: Range) => (r.lo === r.hi ? `${r.lo}` : `${r.lo} to ${r.hi}`)
/** A chance counted from practice rolls: one that never came up in them is still only very unlikely. */
const seldom = (pc: number) => chance(Math.max(pc, 0.1))
/** What a spread counts: "of 10 models", "of 12 wounds". */
export const ofAll = (s: Spread) => `of ${s.of} ${plural(s.of, s.counts)}`
const sum = (ns: ReadonlyArray<number>) => ns.reduce((a, b) => a + b, 0)

// ---------- how it came out ----------

/** Each part of a unit, and what is left of it. */
export function Left({ f, action }: { f: Fighter; action: Battle["action"] }) {
  const bodies = bodiesOf(f, action)
  return (
    <ul className="bt-left">
      {f.members.map((u) => {
        const n = standing(u, f.lost)
        const hurt = (f.lost[u.id] ?? UNHURT).hurt
        const W = bodies.find((b) => b.id === u.id)?.W ?? 0
        return (
          <li key={u.id} className={n ? undefined : "gone"}>
            <span>{u.nm}</span>
            <b>{!n ? "destroyed" : u.models > 1 ? `${n} of ${u.models}` : hurt ? "" : "unhurt"}</b>
            {n && hurt ? (
              <small>
                {u.models > 1 ? "one on " : ""}
                {W - hurt} of {W} wounds
              </small>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

function Outcome({ who, f, lost, gone, odds, battle }: { who: "You" | "Them"; f: Fighter; lost: Casualties; gone: number; odds: Spread; battle: Battle }) {
  const after = { ...f, lost }
  const wiped = modelsLeft(after) === 0
  // a squad can lose wounds and no models
  const hurt = f.members.some((u) => (lost[u.id]?.hurt ?? 0) !== (f.lost[u.id]?.hurt ?? 0))
  const none = hurt && odds.counts === "model" ? "No models lost" : "Nothing lost"
  const what = odds.counts === "model" ? "destroyed" : `${plural(odds.of, "wound")} lost`
  return (
    <div className={"card" + (wiped ? (who === "Them" ? " won" : " lost") : "")}>
      <small className="who">
        {who}: {f.nm}
      </small>
      <div className="big">{wiped ? "Destroyed" : gone ? `${gone} of ${odds.of} ${what}` : none}</div>
      <small>
        {gone && gone < odds.of ? "That many or more" : "That"} happens {seldom(gone ? odds.outcomes[gone].orMore : odds.outcomes[0].chance)} of the time; the average is{" "}
        {f1(odds.mean)}.
      </small>
      <Left f={after} action={battle.action} />
    </div>
  )
}

// ---------- the dice ----------

function DieFace({ d, i }: { d: Die; i: number }) {
  const look = [`die v${d.v}`, d.crit ? "crit" : d.ok ? "" : "no", d.was ? "again" : ""].filter(Boolean).join(" ")
  return <i className={look} style={{ "--i": Math.min(i, 24) } as React.CSSProperties} title={d.was ? `${d.v}, re-rolled from a ${d.was}` : undefined} />
}

/** A row of dice, best first. */
function Dice({ dice }: { dice: ReadonlyArray<Die> }) {
  const sorted = [...dice].sort((a, b) => b.v - a.v)
  return (
    <span className="dice" role="img" aria-label={`Rolled ${sorted.map((d) => d.v).join(", ")}`}>
      {sorted.map((d, i) => (
        <DieFace key={i} d={d} i={i} />
      ))}
    </span>
  )
}

/** Dice rolled for a number, like D6 attacks: nothing to pass or fail. */
const faces = (vs: ReadonlyArray<number>): Array<Die> => vs.map((v) => ({ v, ok: true }))

/** One step: what it is, what it needed, the dice, and what came of them. */
function Step({ nm, need, dice, n, children }: { nm: string; need?: React.ReactNode; dice?: ReadonlyArray<Die>; n: number; children: React.ReactNode }) {
  const again = dice?.filter((d) => d.was).length ?? 0
  return (
    <div className="bt-step" style={{ "--step": n } as React.CSSProperties}>
      <span className="nm">
        {nm}
        {need ? <b>{need}</b> : null}
      </span>
      {dice?.length ? <Dice dice={dice} /> : null}
      <span className="so">
        {children}
        {again ? <small> {again} re-rolled.</small> : null}
      </span>
    </div>
  )
}

/** "3 destroyed, 1 more wound lost": what a list of wounds came to. */
function came(hurts: ReadonlyArray<Hurt>): string {
  const killed = hurts.filter((h) => h.killed).length
  // wounds a model lost and lived with: the ones since the last model fell
  let on = 0
  for (const h of hurts) on = h.killed ? 0 : on + h.lost
  const parts = [killed ? `${killed} destroyed` : "", on ? `${on} ${killed ? "more " : ""}${plural(on, "wound")} lost` : ""].filter(Boolean)
  return parts.join(", ") || "no wounds lost"
}

/** "5 wounds at 2 damage each", or what each one rolled. */
function damages(hurts: ReadonlyArray<Hurt>): string {
  const all = hurts.map((h) => h.damage)
  if (all.every((d) => d === all[0])) return all.length === 1 ? `${all[0]} damage` : `${all.length} wounds at ${all[0]} damage each`
  return `${all.join(", ")} damage`
}

function Weapon({ w, parts }: { w: WeaponReport; parts: number }) {
  const { hit, wound } = w
  const through = w.hurts.filter((h) => !h.mortal)
  const mortal = w.hurts.filter((h) => h.mortal)
  const fnp = w.hurts.flatMap((h) => h.fnp)
  const bodies = [...new Set(w.hurts.map((h) => h.body))]
  const notRolled = hit.lethal ? `${hit.lethal} ${plural(hit.lethal, "wounds", "wound")} without rolling` : ""
  return (
    <li className="bt-weapon">
      <div className="bt-whead">
        <span>
          <b>{w.nm}</b>
          {w.models > 1 ? ` ×${w.models}` : ""} <small>{w.ownerNm}</small>
        </span>
        <span className={"came" + (w.hurts.some((h) => h.lost) ? "" : " none")}>{came(w.hurts)}</span>
      </div>
      {w.notes.length ? <p className="bt-notes">{w.notes.join(", ")}</p> : null}
      {w.attackDice.length ? (
        <Step nm="Attacks" dice={faces(w.attackDice)} n={0}>
          {w.attacks} {plural(w.attacks, "attack")}
        </Step>
      ) : null}
      <Step nm="Hit" need={hit.auto ? undefined : `${hit.need}+`} dice={hit.dice} n={1}>
        {hit.auto ? `All ${w.attacks} hit.` : `${hit.hits - hit.extra} of ${w.attacks} ${plural(w.attacks, "hits", "hit")}.`}
        {hit.extra ? ` ${hit.extra} extra from Sustained Hits.` : ""}
        {notRolled ? ` ${notRolled}.` : ""}
      </Step>
      {hit.hits ? (
        <Step nm="Wound" need={wound.dice.length ? `${wound.need}+` : undefined} dice={wound.dice} n={2}>
          {wound.wounds + wound.mortal} {plural(wound.wounds + wound.mortal, "wound")}.{wound.mortal ? ` ${wound.mortal} with no save (Devastating Wounds).` : ""}
        </Step>
      ) : null}
      {w.saves.map((s) => {
        const saved = s.dice.filter((d) => d.ok).length
        const none = s.need > 6
        return (
          <Step key={s.body} nm="Save" need={none ? undefined : `${s.need}+${s.inv ? " inv" : ""}`} dice={none ? undefined : s.dice} n={3}>
            {parts > 1 ? `${s.nm}: ` : ""}
            {none ? `no save to make, ${s.dice.length} ${plural(s.dice.length, "goes", "go")} through.` : `${saved} saved, ${s.dice.length - saved} failed.`}
          </Step>
        )
      })}
      {w.hurts.length ? (
        <Step nm="Damage" dice={faces(w.hurts.flatMap((h) => h.faces))} n={4}>
          {[through.length ? damages(through) : "", mortal.length ? `${damages(mortal)} from Devastating Wounds` : ""].filter(Boolean).join(", then ")}.
          {bodies.length > 1
            ? ` ${bodies
                .map((id) => {
                  const own = w.hurts.filter((h) => h.body === id)
                  return `${own[0].nm}: ${came(own)}`
                })
                .join("; ")}.`
            : ""}
          {w.spare ? ` ${w.spare} ${plural(w.spare, "wound")} left over, with nobody left to take ${plural(w.spare, "it", "them")}.` : ""}
        </Step>
      ) : null}
      {fnp.length ? (
        <Step nm="Feel No Pain" dice={fnp} n={5}>
          {fnp.filter((d) => d.ok).length} of {fnp.length} {plural(fnp.length, "wound")} ignored.
        </Step>
      ) : null}
    </li>
  )
}

const names = (arms: ReadonlyArray<Arm>) => arms.map((a) => a.w.nm).join(", ")

function AttackRolls({ title, report, parts }: { title: string; report: AttackReport; parts: number }) {
  const { hazard, unused } = report
  return (
    <section>
      <h3 className="sh">
        {title}{" "}
        <span>
          {report.by} into {report.on}
        </span>
      </h3>
      <ul className="bt-weapons">
        {report.weapons.map((w) => (
          <Weapon key={w.key} w={w} parts={parts} />
        ))}
        {hazard ? (
          <li className="bt-weapon">
            <div className="bt-whead">
              <span>
                <b>Hazardous</b> <small>the weapons turn on {report.by}</small>
              </span>
              <span className={"came" + (hazard.hurts.length ? " bad" : " none")}>{hazard.hurts.length ? came(hazard.hurts) : "no harm done"}</span>
            </div>
            <Step nm="Hazard" need="3+" dice={hazard.dice} n={5}>
              {sum(hazard.dice.map((d) => +!d.ok))} failed.
            </Step>
          </li>
        ) : null}
      </ul>
      {unused.length ? <p className="hint">Not rolled, as nobody was left to attack: {names(unused)}.</p> : null}
    </section>
  )
}

export function BattleResult({ battle, report, odds }: { battle: Battle; report: BattleReport; odds: Forecast }) {
  const gone = outcome(battle, report)
  const { attack, reply } = report
  const wiped = !modelsLeft({ ...battle.foe, lost: attack.after })
  return (
    <>
      <div className="cards bt-cards" aria-live="polite">
        <Outcome who="Them" f={battle.foe} lost={report.foe} gone={gone.foe} odds={odds.foe} battle={battle} />
        <Outcome who="You" f={battle.you} lost={report.you} gone={gone.you} odds={odds.you} battle={battle} />
      </div>
      <p className="bt-key">
        <span>
          <i className="die v5" /> made it
        </span>
        <span>
          <i className="die v2 no" /> didn’t
        </span>
        <span>
          <i className="die v6 crit" /> critical
        </span>
        <span>
          <i className="die v4 again" /> re-rolled
        </span>
      </p>
      <AttackRolls title="Your attack" report={attack} parts={battle.foe.members.length} />
      {reply ? (
        <AttackRolls title="They fight back" report={reply} parts={battle.you.members.length} />
      ) : battle.action !== "shoot" && battle.fightBack ? (
        <p className="hint">{wiped ? "Nobody is left to fight back." : "They have nothing to fight back with."}</p>
      ) : null}
    </>
  )
}
