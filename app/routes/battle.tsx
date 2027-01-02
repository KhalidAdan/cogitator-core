/**
 * Battle: a unit from one list attacks a unit from another, and the dice are
 * rolled here instead of on the table.
 *
 * One person drives both sides: both lists are ones they imported (or opened by
 * link). The lists, units and what you're doing are in the address, so a
 * matchup can be kept or sent to someone; what you set about the attack stays
 * on the page, and losses you keep stay in this browser. Nothing is saved to a list.
 */
import { Effect } from "effect"
import { useEffect, useMemo, useRef, useState } from "react"
import { data, Link, type ShouldRevalidateFunctionArgs, useNavigate, useNavigation, useSearchParams } from "react-router"
import { viewerOf } from "~/.server/access"
import { readActiveList, readBattleLists, writeBattleLists } from "~/.server/cookies"
import { Lists } from "~/.server/repos/Lists"
import { Rules } from "~/.server/repos/Rules"
import { run } from "~/.server/runtime"
import { BattleResult, ofAll, span } from "~/components/battle-report"
import { MOD_GROUPS, modSummary, PickSeg } from "~/components/controls"
import { chance, f1, plural } from "~/components/ledger"
import {
  type Action,
  type Arm,
  type Battle,
  battleRoller,
  type BattleReport,
  bodiesOf,
  canBeRiled,
  type Casualties,
  choices,
  defences,
  fairDie,
  type Fighter,
  fighter,
  type Forecast,
  forecast,
  type Loss,
  modelsLeft,
  type Ready,
  ready,
  seededDie,
  SETTINGS,
  type Settings,
  standing,
  theirReply,
  UNHURT,
  useWeapon,
  yourAttack
} from "~/domain/battle"
import { listRuleBook } from "~/domain/book"
import { attackerList } from "~/domain/engine"
import { describeRule } from "~/domain/fx"
import { keywordText } from "~/domain/keywords"
import { CONDITIONS } from "~/domain/options"
import type { ArmyList, Mod, RuleBook, Unit } from "~/domain/schema"
import { canEditList } from "~/viewer"
import type { Route } from "./+types/battle"

const sideOf = (l: ArmyList) => ({ id: l.id, name: l.meta.name, units: l.units, rules: l.rules })

export async function loader({ request, context }: Route.LoaderArgs) {
  const viewer = viewerOf(context)
  const asked = new URL(request.url).searchParams
  const [last, active] = [await readBattleLists(request), await readActiveList(request)]
  const loaded = await run(Effect.gen(function*() {
    const lists = yield* Lists
    const all = yield* lists.all
    const mine = all.filter((l) => canEditList(viewer, l))
    // a list remembered from before may have been deleted since; one that was asked for and isn't there is a 404
    const there = (id?: string | null) => (id && all.some((l) => l.id === id) ? id : undefined)
    const youId = asked.get("you") ?? there(last.you) ?? there(active) ?? mine[0]?.id
    const others = mine.filter((l) => l.id !== youId)
    const foeId = asked.get("foe") ?? (asked.has("you") ? undefined : there(last.foe)) ?? (others.length === 1 ? others[0].id : undefined)
    return {
      mine: mine.map(({ id, name }) => ({ id, name })),
      you: youId ? sideOf(yield* lists.get(youId)) : null,
      foe: foeId ? sideOf(yield* lists.get(foeId)) : null,
      book: yield* (yield* Rules).book
    }
  }))
  const { you, foe } = loaded
  return data({ ...loaded, signedIn: !!viewer }, you && foe ? { headers: { "Set-Cookie": await writeBattleLists(request, you.id, foe.id) } } : undefined)
}

/** Choosing units or what to do changes nothing the server sent; only another list does. */
export function shouldRevalidate({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (formMethod && formMethod !== "GET") return defaultShouldRevalidate
  const lists = (u: URL) => `${u.searchParams.get("you")} ${u.searchParams.get("foe")}`
  return lists(currentUrl) !== lists(nextUrl) && nextUrl.searchParams.has("you")
}

export const meta: Route.MetaFunction = () => [{ title: "Battle · Cogitator Core" }]

type SideList = ReturnType<typeof sideOf>

const ACTIONS: ReadonlyArray<readonly [Action, string]> = [
  ["charge", "Charge"],
  ["fight", "Fight"],
  ["shoot", "Shoot"]
]
const DOING: Record<Action, string> = {
  charge: "You charged this turn, so you fight first.",
  fight: "A fight already under way, with nobody charging.",
  shoot: "Ranged weapons, and nobody answers."
}
/** Practice rolls behind the forecast: enough that it's right to a percent or two. */
const PRACTICE = 1000

// ---------- losses, kept in the browser ----------

type Losses = Readonly<Record<string, Casualties>>
const NO_LOSSES: Losses = {}
const NONE: Casualties = {}

/** What each side of this pair of lists has lost so far, by side. */
function useLosses(game: string) {
  const [held, setHeld] = useState({ game: "", losses: NO_LOSSES })
  useEffect(() => {
    let losses = NO_LOSSES
    try {
      losses = JSON.parse(localStorage.getItem(game) ?? "{}")
    } catch {
      // storage is off, or holds something else: start with everyone standing
    }
    setHeld({ game, losses })
  }, [game])
  const keep = (losses: Losses) => {
    setHeld({ game, losses })
    try {
      localStorage.setItem(game, JSON.stringify(losses))
    } catch {
      // storage is off or full: they last as long as the page is open
    }
  }
  return [held.game === game ? held.losses : NO_LOSSES, keep] as const
}

// ---------- the page ----------

interface Rolled {
  /** The matchup it was rolled for, so it goes when another is chosen. */
  readonly matchup: string
  readonly n: number
  readonly battle: Battle
  readonly report: BattleReport
  readonly odds: Forecast
  readonly kept: boolean
}

const unitsOf = (l: SideList | null) => (l ? attackerList(l.units, { combine: true }) : [])
const pick = (units: ReadonlyArray<Unit>, id: string | null) => units.find((u) => u.id === id) ?? units[0]

export default function BattlePage({ loaderData }: Route.ComponentProps) {
  const { mine, you, foe, book, signedIn } = loaderData
  const [params] = useSearchParams()
  const navigate = useNavigate()

  const action = ACTIONS.find(([a]) => a === params.get("do"))?.[0] ?? "charge"
  const yourUnits = useMemo(() => unitsOf(you), [you])
  const theirUnits = useMemo(() => unitsOf(foe), [foe])
  const yourUnit = pick(yourUnits, params.get("unit"))
  const theirUnit = pick(theirUnits, params.get("target"))

  const go = (over: Record<string, string | undefined>) => {
    const next = { you: you?.id, unit: yourUnit?.id, foe: foe?.id, target: theirUnit?.id, do: action, ...over }
    const given = Object.entries(next).flatMap(([k, v]) => (v ? [[k, v]] : []))
    void navigate(`?${new URLSearchParams(given)}`, { replace: true, preventScrollReset: true })
  }

  // a list fighting itself still has two sides to lose models
  const mirror = you?.id === foe?.id
  const [yourKey, theirKey] = mirror ? ["you", "foe"] : [you?.id ?? "you", foe?.id ?? "foe"]
  const [losses, keepLosses] = useLosses(`battle:${[you?.id, foe?.id].sort().join("+")}`)
  const yourLosses = losses[yourKey] ?? NONE
  const theirLosses = losses[theirKey] ?? NONE

  // a Waaagh! riles up the whole army, so it's set for the side and stays on when you pick another of its units
  const [riled, setRiled] = useState<Readonly<Record<string, boolean>>>({})
  const [yourRiled, theirRiled] = [!!riled[yourKey], !!riled[theirKey]]

  const yourSide = useMemo(() => you && yourUnit && fighterOf(you, yourUnit, book, yourLosses, yourRiled), [you, yourUnit, book, yourLosses, yourRiled])
  const theirSide = useMemo(
    () => foe && theirUnit && fighterOf(foe, theirUnit, book, theirLosses, theirRiled),
    [foe, theirUnit, book, theirLosses, theirRiled]
  )

  // what's set belongs to one unit attacking another, so it's still there after swapping sides or trying another unit
  const [settings, setSettings] = useState<Readonly<Record<string, Settings>>>({})
  const phase = action === "shoot" ? "shoot" : "melee"
  const [yourSettings, theirSettings] = [
    `${yourKey}/${yourUnit?.id} ${theirKey}/${theirUnit?.id} ${phase}`,
    `${theirKey}/${theirUnit?.id} ${yourKey}/${yourUnit?.id} ${phase}`
  ]
  const yours = settings[yourSettings] ?? SETTINGS
  const theirs = settings[theirSettings] ?? SETTINGS
  const [fightBack, setFightBack] = useState(true)

  const battle = useMemo<Battle | null>(
    () => (yourSide && theirSide ? { you: yourSide, foe: theirSide, action, yours, theirs, fightBack } : null),
    [yourSide, theirSide, action, yours, theirs, fightBack]
  )
  const attack = useMemo(() => battle && ready(yourAttack(battle)), [battle])
  const reply = useMemo(() => {
    const a = battle && theirReply(battle)
    return a && ready(a)
  }, [battle])

  // the forecast is a thousand rolls, so it waits until the page has been drawn, and only the browser works it out
  const [odds, setOdds] = useState<{ battle: Battle; forecast: Forecast } | null>(null)
  useEffect(() => {
    const t = setTimeout(() => {
      const f = battle && forecast(battle, PRACTICE, seededDie(1))
      setOdds(f ? { battle, forecast: f } : null)
    }, 30)
    return () => clearTimeout(t)
  }, [battle])

  const matchup = `${yourSettings} ${action}`
  const [rolled, setRolled] = useState<Rolled | null>(null)
  const shown = rolled?.matchup === matchup ? rolled : null
  const roll = () => {
    const roller = battle && battleRoller(battle)
    const f = odds && odds.battle === battle ? odds.forecast : battle && forecast(battle, PRACTICE, seededDie(1))
    if (roller && f) setRolled((r) => ({ matchup, n: (r?.n ?? 0) + 1, battle, report: roller(fairDie), odds: f, kept: false }))
  }
  const keep = (r: Rolled) => {
    keepLosses({ ...losses, [yourKey]: { ...yourLosses, ...r.report.you }, [theirKey]: { ...theirLosses, ...r.report.foe } })
    setRolled({ ...r, kept: true })
  }

  // on a small screen the result lands below the fold: go to it
  const result = useRef<HTMLElement>(null)
  const times = shown?.n
  useEffect(() => {
    const el = result.current
    if (!times || !el || el.getBoundingClientRect().top < window.innerHeight * 0.55) return
    el.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
  }, [times])

  const swap = () => {
    if (mirror) {
      keepLosses({ you: theirLosses, foe: yourLosses })
      setRiled({ you: theirRiled, foe: yourRiled })
    }
    go({ you: foe?.id, unit: theirUnit?.id, foe: you?.id, target: yourUnit?.id })
  }

  const anyLost = [yourLosses, theirLosses].some((c) => Object.values(c).some((l) => l.dead || l.hurt))
  const stuck = battle && whyNot(battle, attack)

  if (!you && !signedIn) {
    return (
      <main>
        <Head />
        <p className="empty">
          Battles are fought with lists you’ve imported. <Link to="/sign-in?back=/battle">Sign in</Link> to choose yours.
        </p>
      </main>
    )
  }
  return (
    <main className="battle">
      <Head />
      <div className="bt-sides">
        <Side
          title="You"
          lists={mine}
          list={you}
          units={yourUnits}
          unit={yourUnit}
          f={yourSide}
          action={action}
          param="you"
          losses={yourLosses}
          onList={(id) => go({ you: id, unit: undefined })}
          onUnit={(id) => go({ unit: id })}
          onLoss={(id, l) => keepLosses({ ...losses, [yourKey]: { ...yourLosses, [id]: l } })}
          onRiled={(on) => setRiled({ ...riled, [yourKey]: on })}
        />
        <button type="button" className="btn bt-swap" onClick={swap} disabled={!foe}>
          Swap sides
        </button>
        <Side
          title="Them"
          lists={mine}
          list={foe}
          units={theirUnits}
          unit={theirUnit}
          f={theirSide}
          action={action}
          param="foe"
          losses={theirLosses}
          onList={(id) => go({ foe: id, target: undefined })}
          onUnit={(id) => go({ target: id })}
          onLoss={(id, l) => keepLosses({ ...losses, [theirKey]: { ...theirLosses, [id]: l } })}
          onRiled={(on) => setRiled({ ...riled, [theirKey]: on })}
        />
      </div>

      {battle ? (
        <>
          <div className="controls bt-do">
            <PickSeg label="What you’re doing" value={action} options={ACTIONS} onPick={(a) => go({ do: a })} />
            {action === "shoot" ? null : (
              <label className="tog">
                <input type="checkbox" checked={fightBack} onChange={(e) => setFightBack(e.target.checked)} />
                <span>They fight back</span>
              </label>
            )}
            <span className="hint">{DOING[action]}</span>
            {attack ? (
              <AttackOptions title="Your attack" r={attack} settings={yours} onChange={(s) => setSettings({ ...settings, [yourSettings]: s })} />
            ) : null}
            {reply ? (
              <AttackOptions title="Their reply" r={reply} settings={theirs} onChange={(s) => setSettings({ ...settings, [theirSettings]: s })} />
            ) : null}
          </div>

          <div className="bt-roll">
            <button type="button" className="btn primary" onClick={roll} disabled={!!stuck}>
              {shown ? "Roll again" : "Roll the dice"}
            </button>
            <div className="bt-odds">{stuck ? <p>{stuck}</p> : odds ? <Usually f={odds.forecast} reply={!!reply?.armed.length} /> : <p>Working out the odds…</p>}</div>
          </div>
        </>
      ) : (
        <p className="empty">
          {foe || !you ? "That list has no units." : "Choose the list you’re facing."} Not here yet? <Link to="/lists/import">Import it</Link>, then come back.
        </p>
      )}

      {shown ? (
        <section ref={result} className="bt-result" key={shown.n}>
          <h3 className="sh">
            Result{" "}
            <span>
              {shown.battle.you.nm} into {shown.battle.foe.nm}
            </span>
          </h3>
          <BattleResult battle={shown.battle} report={shown.report} odds={shown.odds} />
          <div className="presets">
            <button type="button" className="btn primary" onClick={() => keep(shown)} disabled={shown.kept}>
              {shown.kept ? "Losses kept" : "Keep these losses"}
            </button>
            <button type="button" className="btn" onClick={roll} disabled={!!stuck}>
              Roll again
            </button>
          </div>
          <p className="hint">
            {shown.kept
              ? "Both units start the next fight with who they have left."
              : "Keeping them carries both units’ losses into the next fight. Rolling again starts this one over."}
          </p>
        </section>
      ) : null}

      {anyLost ? (
        <p className="bt-reset">
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              if (window.confirm("Clear the losses on both lists and start with everyone standing?")) keepLosses(NO_LOSSES)
            }}
          >
            New game: clear the losses on both lists
          </button>
        </p>
      ) : null}
      <p className="hint bt-small">
        Rolled with fair dice in your browser, by the same rules as the damage matrix. It doesn’t roll the charge, spend Command points or use Stratagems,
        and it takes off the plainest models first. Nothing here changes either list.
      </p>
    </main>
  )
}

const fighterOf = (l: SideList, u: Unit, book: RuleBook, lost: Casualties, riled: boolean): Fighter =>
  fighter(u, { units: l.units, rules: listRuleBook(book, l.rules) }, lost, riled)

/** Why there's nothing to roll, if there isn't. */
function whyNot(b: Battle, r: Ready | null): string | null {
  for (const f of [b.you, b.foe]) if (!modelsLeft(f)) return `${f.nm} ${f.members.length > 1 ? "have" : "has"} nobody left.`
  if (!r) return `The roster has no profile for ${b.foe.nm}, so there’s nothing to roll against.`
  if (r.armed.length) return null
  const kind = b.action === "shoot" ? "ranged" : "melee"
  return r.arms.length ? `Every ${kind} weapon is set to 0.` : `${b.you.nm} ${b.you.members.length > 1 ? "have" : "has"} no ${kind} weapons.`
}

const Head = () => (
  <div className="dhead">
    <div>
      <h2>Battle</h2>
      <div className="meta">Pick a unit from your list and one from theirs, and roll the whole fight at once: hits, wounds, saves and damage.</div>
    </div>
  </div>
)

// ---------- a side ----------

function Side({
  title,
  lists,
  list,
  units,
  unit,
  f,
  action,
  param,
  losses,
  onList,
  onUnit,
  onLoss,
  onRiled
}: {
  title: string
  lists: ReadonlyArray<{ readonly id: string; readonly name: string }>
  list: SideList | null
  units: ReadonlyArray<Unit>
  unit: Unit | undefined
  f: Fighter | null | undefined
  action: Action
  param: "you" | "foe"
  losses: Casualties
  onList: (id: string) => void
  onUnit: (id: string) => void
  onLoss: (id: string, l: Loss) => void
  onRiled: (on: boolean) => void
}) {
  // the list just chosen, while it loads
  const coming = useNavigation().location?.search
  const listId = (coming && new URLSearchParams(coming).get(param)) || list?.id || ""
  const options = list && !lists.some((l) => l.id === list.id) ? [...lists, list] : lists
  const bodies = f ? bodiesOf(f, action) : []
  return (
    <section className="bt-side">
      <h3 className="sh">{title}</h3>
      <label className="field">
        List
        <select value={listId} onChange={(e) => onList(e.target.value)}>
          {list ? null : <option value="">Choose a list…</option>}
          {options.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      {f ? (
        <label className="field">
          Unit
          <select value={unit?.id} onChange={(e) => onUnit(e.target.value)}>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {unitName(u, units)}
                {list && !modelsLeft(fighter(u, list, losses)) ? ", destroyed" : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {f?.members.map((u) => (
        <Part key={u.id} u={u} body={bodies.find((b) => b.id === u.id)} left={standing(u, f.lost)} loss={f.lost[u.id] ?? UNHURT} onLoss={(l) => onLoss(u.id, l)} />
      ))}
      {f && canBeRiled(f) ? (
        <Check on={f.riled} onChange={onRiled} hint="Riled up: a 5+ invulnerable save, and any of its rules that need it.">
          Waaagh!
        </Check>
      ) : null}
    </section>
  )
}

/** A unit as the menu names it: two of the same datasheet are numbered, in list order. */
function unitName(u: Unit, units: ReadonlyArray<Unit>): string {
  const nm = u.sub ? `${u.nm} (${u.sub})` : u.nm
  const same = units.filter((x) => x.nm === u.nm && x.sub === u.sub)
  return same.length > 1 ? `${nm}, ${same.indexOf(u) + 1} of ${same.length}` : nm
}

/** One datasheet of the unit: its profile, and who is left of it. */
function Part({ u, body, left, loss, onLoss }: { u: Unit; body?: ReturnType<typeof bodiesOf>[number]; left: number; loss: Loss; onLoss: (l: Loss) => void }) {
  const clamp = (v: string, max: number) => Math.max(0, Math.min(max, Math.trunc(+v) || 0))
  return (
    <div className={"bt-part" + (left ? "" : " gone")}>
      <span className="nm">
        {u.nm}
        <small>
          {body
            ? `T${body.T}, Sv ${body.Sv}+${body.inv ? `, ${body.inv}+ invulnerable` : ""}, W${body.W}${body.fnp ? `, Feel No Pain ${body.fnp}+` : ""}`
            : "No profile in the roster"}
        </small>
      </span>
      <span className="count">
        {body && body.W > 1 && left ? (
          <label>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={body.W - 1}
              value={loss.hurt}
              aria-label={`${u.nm}: wounds lost`}
              onChange={(e) => onLoss({ dead: loss.dead, hurt: clamp(e.target.value, body.W - 1) })}
            />{" "}
            {plural(loss.hurt, "wound")} lost
          </label>
        ) : null}
        <label>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={u.models}
            value={left}
            aria-label={`${u.nm}: models left`}
            onChange={(e) => onLoss({ dead: u.models - clamp(e.target.value, u.models), hurt: 0 })}
          />{" "}
          of {u.models}
        </label>
      </span>
    </div>
  )
}

// ---------- the forecast ----------

function Usually({ f, reply }: { f: Forecast; reply: boolean }) {
  const { foe, you } = f
  const lose = (s: Forecast["foe"]) => `${span(s.usual)} ${ofAll(s)}`
  return (
    <>
      <p>
        {/* two results in three, as on the dice spread */}
        Usually <b>{lose(foe)}</b> {foe.counts === "model" ? "destroyed" : "lost"}, {f1(foe.mean)} on average
        {foe.wipe ? `, and ${foe.of > 1 && foe.counts === "model" ? "a wipe" : "destroyed"} ${chance(foe.wipe)} of the time` : ""}.
      </p>
      {reply || you.mean > 0 ? (
        <p>
          {reply ? "You" : "Your own Hazardous weapons"} usually {reply ? "lose" : "cost you"} <b>{you.usual.hi ? lose(you) : "nothing"}</b>
          {you.usual.hi || you.mean >= 0.05 ? `, ${f1(you.mean)} on average` : ""}.
        </p>
      ) : null}
    </>
  )
}

// ---------- what's set about an attack ----------

const INV = [2, 3, 4, 5, 6]
const MODS = MOD_GROUPS.flat()
/** AP as a datasheet prints it. */
const sign = (n: number) => (n ? `−${n}` : "0")

function AttackOptions({ title, r, settings, onChange }: { title: string; r: Ready; settings: Settings; onChange: (s: Settings) => void }) {
  const { by, on, action } = r.attack
  const shooting = action === "shoot"
  const c = useMemo(() => choices(r), [r])
  const guards = useMemo(() => defences(on), [on])
  const { mod, guard } = settings
  const set = (over: Partial<Settings>) => onChange({ ...settings, ...over })
  const setMod = (over: Partial<Mod>) => set({ mod: { ...mod, ...over } })

  // a rule's summary names what it waits for by key: “char” is “target is a Character unit” to the players
  const labels = new Map([
    ...CONDITIONS.map(([key, label]) => [key, label] as const),
    ...c.rules.flatMap(({ r }) => (r.cond && r.condNm ? [[r.cond, r.condNm] as const] : [])),
    ...c.switches.map((s) => [s.key, s.label] as const)
  ])
  const says = (txt: string) => txt.replace(/“([^”]+)”/g, (all, key: string) => labels.get(key)?.replace(/^./, (x) => x.toLowerCase()) ?? all)
  const why = (idle: ReadonlyArray<string>) => `. Not counted here${idle.length ? `: it needs ${idle.map((k) => `“${labels.get(k) ?? k}”`).join(" or ")}` : ""}.`

  const using = r.arms.filter((a) => a.use).map((a) => `${a.w.nm}${a.use > 1 ? ` ×${a.use}` : ""}`)
  const extras = [
    ...c.switches.filter((s) => settings.flags[s.key]).map((s) => s.label.toLowerCase()),
    modSummary(mod, c.orders),
    guard.inv ? `${guard.inv}+ invulnerable` : "",
    guard.fnp ? `Feel No Pain ${guard.fnp}+` : "",
    guard.dr ? "1 less damage" : ""
  ].filter(Boolean)
  const check = guards.length + c.missing.length
  const where = r.target.nm
  return (
    <details className="assume">
      <summary>
        <span>
          <b>{title}:</b> {using.join(", ") || "no weapons"}.{extras.length ? ` With ${extras.join(", ")}.` : ""}{" "}
          {check ? (
            <span className="pill gold">
              {check} {plural(check, "rule")} to check
            </span>
          ) : null}
        </span>
      </summary>
      <div className="assume-grid">
        <div className="bt-arms">
          <h3>
            Weapons <span className="hint">models using each</span>
          </h3>
          {r.arms.length ? null : <p className="hint">Nothing to {shooting ? "shoot" : "fight"} with.</p>}
          {by.members.map((u) => {
            const own = r.arms.filter((a) => a.owner === u.id)
            return own.length ? (
              <div key={u.id}>
                {by.members.length > 1 ? <p className="hint">{u.nm}</p> : null}
                {own.map((a) => (
                  <ArmRow key={a.key} a={a} onUse={(n) => set({ use: { ...settings.use, ...useWeapon(r.arms, a.key, n) } })} />
                ))}
              </div>
            ) : null
          })}
        </div>
        <div>
          <h3>Rules counted</h3>
          {c.rules.length ? null : <p className="hint">None that change this attack.</p>}
          {c.rules.map((x) => (
            <Check
              key={x.key}
              on={!x.idle && !settings.off[x.key]}
              disabled={!!x.idle}
              onChange={(v) => set({ off: { ...settings.off, [x.key]: !v } })}
              hint={says(describeRule(x.r)) + (x.idle ? why(x.idle) : "")}
            >
              {x.r.nm}
            </Check>
          ))}
          {c.missing.map((m) => (
            <p key={m.nm} className="bt-rule">
              <b>{m.nm}</b> isn’t worked out yet, so it’s left out. {m.txt}
            </p>
          ))}
        </div>
        <div>
          <h3>Situation</h3>
          {c.switches.map((s) => (
            <Check key={s.key} on={!!settings.flags[s.key]} onChange={(v) => set({ flags: { ...settings.flags, [s.key]: v } })} hint={s.hint}>
              {s.label}
            </Check>
          ))}
          {shooting ? (
            <Check on={mod.cover} onChange={(v) => setMod({ cover: v })} hint={r.target.stealth ? "Stealth already gives it cover." : "1 worse to hit."}>
              {where} {on.members.length > 1 ? "are" : "is"} in cover
            </Check>
          ) : null}
          {c.half ? (
            <Check on={mod.half} onChange={(v) => setMod({ half: v })} hint="Melta, Rapid Fire and rules like Bladestorm.">
              Within half range
            </Check>
          ) : null}
          {c.orders.length ? (
            <label className="field">
              Order
              <select value={mod.order ?? ""} onChange={(e) => setMod({ order: e.target.value })}>
                <option value="">None</option>
                {c.orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {c.precision.length ? (
            <label className="field">
              Precision attacks go for
              <select value={settings.precision} onChange={(e) => set({ precision: e.target.value })}>
                <option value="">Whoever is in front</option>
                {c.precision.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nm}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!c.switches.length && !shooting && !c.half && !c.orders.length && !c.precision.length ? <p className="hint">Nothing here depends on it.</p> : null}
        </div>
        <div>
          <h3>
            Defence <span className="hint">{where}</span>
          </h3>
          <label className="field">
            Invulnerable save
            <select value={guard.inv} onChange={(e) => set({ guard: { ...guard, inv: +e.target.value } })}>
              <option value={0}>As its datasheet</option>
              {INV.map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Feel No Pain
            <select value={guard.fnp} onChange={(e) => set({ guard: { ...guard, fnp: +e.target.value } })}>
              <option value={0}>As its datasheet</option>
              {INV.map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </label>
          <Check on={!!guard.dr} onChange={(v) => set({ guard: { ...guard, dr: v ? 1 : 0 } })} hint="Each attack does 1 less, to a minimum of 1.">
            Takes 1 less damage
          </Check>
          {guards.length ? (
            <>
              <p className="hint">These may protect it. They aren’t applied for you: set what they do here, or under modifiers.</p>
              {guards.map((g) => (
                <p key={`${g.by} ${g.rule.nm}`} className="bt-rule">
                  <b>{g.rule.nm}</b> {g.rule.txt}
                </p>
              ))}
            </>
          ) : null}
        </div>
      </div>
      <div className="modbar" role="group" aria-label={`Modifiers: ${title}`}>
        {MODS.filter(([k]) => k !== "cover" && k !== "half" && (k !== "rf" || shooting)).map(([k, l, options]) => (
          <div className="mg" key={k}>
            <span className="ml">{l}</span>
            <PickSeg small label={l} value={(mod[k] ?? 0) as string | number | boolean} options={options} onPick={(v) => setMod({ [k]: v })} />
          </div>
        ))}
      </div>
    </details>
  )
}

function ArmRow({ a, onUse }: { a: Arm; onUse: (n: number) => void }) {
  const { w } = a
  const kw = keywordText({ ...w, alt: undefined })
  return (
    <label className={"bt-arm" + (a.use ? "" : " unused")}>
      <input type="number" inputMode="numeric" min={0} max={a.have} value={a.use} onChange={(e) => onUse(+e.target.value)} />
      <span>
        {w.nm} <small className="of">of {a.have}</small>
        <small>
          A{w.A}, {w.kw.torrent ? "" : `${w.sk}+, `}S{w.S}, AP{sign(w.AP)}, D{w.D}
          {kw ? `, ${kw}` : ""}
        </small>
        {a.why && !a.use ? <small className="why">{a.why}</small> : null}
      </span>
    </label>
  )
}

function Check({
  on,
  onChange,
  hint,
  disabled,
  children
}: {
  on: boolean
  onChange: (v: boolean) => void
  hint?: string
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <label className={"tog" + (disabled ? " idle" : "")}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {children}
        {hint ? <small>{hint}</small> : null}
      </span>
    </label>
  )
}
