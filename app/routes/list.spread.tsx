/** How the dice can fall: the range one unit's results land in against each benchmark target, and the chance of every result against one. */
import { useMemo, useRef } from "react"
import { Link, useNavigate, useSearchParams } from "react-router"
import { chance, f1, plural, useLedger } from "~/components/ledger"
import { phaseLabel, rows, unitSub } from "~/domain/ledger"
import type { Unit } from "~/domain/schema"
import { type Outcome, overkillOf, pickAttacker, type Range, type Spread, spreadRows, type SpreadRow, swingiest, within } from "~/domain/spread"

export default function SpreadView() {
  const ledger = useLedger()
  const { opts, action } = ledger
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const panel = useRef<HTMLElement>(null)
  const units = useMemo(() => rows(ledger), [ledger])
  const u = pickAttacker(units, search.get("unit"))
  const results = useMemo(() => (u ? spreadRows(ledger, u) : []), [ledger, u])
  if (!u) return <p className="empty">There are no units in this list.</p>
  if (!results.length) return <p className="empty">There are no benchmark targets to attack.</p>

  // where the page is one column the odds sit under the whole list of targets, so choosing one goes to them
  const reveal = () => {
    if (window.matchMedia("(max-width: 900px)").matches) panel.current?.scrollIntoView()
  }
  const asked = search.get("vs")
  const swingy = swingiest(results)
  const sel = results.find((r) => r.target.id === asked) ?? swingy
  const strips = (infantry: boolean) =>
    results
      .filter((r) => (r.target.cls === "inf") === infantry)
      .map((r) => <Strip key={r.target.id} row={r} to={`?${new URLSearchParams({ unit: u.id, vs: r.target.id })}`} selected={r === sel} onPick={reveal} />)

  return (
    <>
      <div className="legend">
        <div className="eq">
          How the dice can fall, <em>if you rolled it a million times</em>
        </div>
        <div className="keyrow">
          <span>
            <span className="sw spk usual" />
            two results in three
          </span>
          <span>
            <span className="sw spk wide" />
            19 in 20
          </span>
          <span>
            <span className="spk avg" />
            average
          </span>
        </div>
        <div className="keyrow">
          <span>
            {phaseLabel(opts.phase)}, one full activation into a full-strength target. Squads count by models, single models by wounds. On a bell curve the
            two ranges are one and two standard deviations. Dice results are lopsided, so these are read off the real odds, and never run below nothing or
            past a wipe.
          </span>
        </div>
      </div>
      <div className="searchbar">
        <label className="field">
          Your unit
          <select
            value={u.id}
            onChange={(e) =>
              navigate(`?${new URLSearchParams({ unit: e.target.value, ...(asked ? { vs: asked } : {}) })}`, { replace: true, preventScrollReset: true })
            }
          >
            {units.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nm}
              </option>
            ))}
          </select>
        </label>
        <span className="hint">
          {unitSub(u, opts)}. <Link to={`${action}/units/${u.id}?vs=${sel.target.id}`}>Open its dossier</Link>
        </span>
      </div>
      <div className="dgrid">
        <section>
          <h3 className="sh">
            Every target <span>share of it destroyed</span>
          </h3>
          <ul className="spreads">
            <li className="axis" aria-hidden="true">
              <span />
              <span className="ends">
                <i>none</i>
                <i>half</i>
                <i>all of it</i>
              </span>
              <span />
            </li>
            <li className="cls">Infantry and beasts</li>
            {strips(true)}
            <li className="cls">Vehicles and monsters</li>
            {strips(false)}
          </ul>
        </section>
        <section ref={panel} className="matchup">
          <h3 className="sh">
            {u.nm}{" "}
            <span>
              into {sel.target.nm}
              {sel === swingy ? ", the matchup luck decides most" : ""}
            </span>
          </h3>
          <Matchup u={u} row={sel} />
        </section>
      </div>
    </>
  )
}

const span = (r: Range, to = "–") => (r.lo === r.hi ? `${r.lo}` : `${r.lo}${to}${r.hi}`)
/** What's counted, for `n` of them: "models", "wound". */
const counted = (s: Spread, n = s.of) => plural(n, s.counts)

function Strip({ row: { target: t, spread: s }, to, selected, onPick }: { row: SpreadRow; to: string; selected: boolean; onPick: () => void }) {
  const at = (n: number) => (n / s.of) * 100
  // each end sits on its own number, with a few pixels around it so a range of one still shows
  const band = (r: Range) => ({ left: `calc(${at(r.lo)}% - 4px)`, width: `calc(${at(r.hi) - at(r.lo)}% + 8px)` })
  const words = `${t.nm}: ${span(s.wide, " to ")} of ${s.of} ${counted(s)} 19 times in 20, ${span(s.usual, " to ")} two times in three, ${f1(s.mean)} on average, ${chance(s.wipe)} chance to wipe`
  return (
    <li className={selected ? "sel" : ""}>
      <Link to={to} replace preventScrollReset onClick={onPick} title={words} aria-label={words} aria-current={selected ? "true" : undefined}>
        <span className="sn">{t.nm}</span>
        <span className="strip">
          <span className="wide" style={band(s.wide)} />
          <span className="usual" style={band(s.usual)} />
          <span className="avg" style={{ left: `${at(s.mean)}%` }} />
        </span>
        <span className="sr">
          {span(s.wide)}
          <small>
            of {s.of} {counted(s)}
          </small>
        </span>
      </Link>
    </li>
  )
}

function Matchup({ u, row }: { u: Unit; row: SpreadRow }) {
  const { target: t, spread: s } = row
  const over = useMemo(() => overkillOf(row.weapons, row.target, row.spread), [row])
  // with the overkill drawn past it, the wipe's own bar is only the results that just manage it
  const upTo = over ? s.outcomes.map((o) => (o.gone === s.of ? { ...o, chance: over.exact } : o)) : s.outcomes
  const peak = Math.max(...[...upTo, ...(over?.outcomes ?? [])].map((o) => o.chance))
  const name = (gone: number) => (gone === 0 ? "None" : gone === s.of ? `All ${s.of}` : String(gone))
  const result = (o: Outcome, label: string, look?: string) => (
    <tr key={o.gone} className={look}>
      <th scope="row">{label}</th>
      <td className="bar">
        <span style={{ width: `${(o.chance / peak) * 100}%` }} />
      </td>
      <td className="r">{chance(o.chance)}</td>
      <td className="r more">{chance(o.orMore)}</td>
    </tr>
  )
  return (
    <>
      <div className="cards spread">
        <div className="card">
          <div className="big">{span(s.wide, " to ")}</div>
          <small>
            {counted(s, s.wide.hi)} of {s.of}, at least 19 times in 20
          </small>
        </div>
        <div className="card">
          <div className="big">{f1(s.mean)}</div>
          <small>on average, with a standard deviation of {f1(s.sd)}</small>
        </div>
        <div className="card">
          <div className="big">{chance(s.wipe)}</div>
          <small>chance of a wipe</small>
        </div>
      </div>
      <table className="odds">
        <caption>
          Chance of each result when {u.nm} {u.combined ? "attack" : "attacks"} {t.nm}. Pale bars are the results outside 19 in 20.
          {over ? " Outlined bars are overkill, and count towards the wipe." : ""}
        </caption>
        <thead>
          <tr>
            <th scope="col">{s.counts === "model" ? "Models destroyed" : "Wounds dealt"}</th>
            <th scope="col" className="r" colSpan={2}>
              Chance
            </th>
            <th scope="col" className="r">
              This or more
            </th>
          </tr>
        </thead>
        <tbody>
          {upTo.map((o) => result(o, name(o.gone), within(o.gone, s.wide) ? undefined : "out"))}
        </tbody>
        {over && (
          <tbody className="over">
            <tr>
              <th scope="rowgroup" colSpan={4}>
                Overkill, if it had more {counted(s, 2)} to lose
              </th>
            </tr>
            {over.outcomes.map((o) => result(o, String(o.gone)))}
            {over.rest && result(over.rest, `${over.rest.gone} or more`)}
          </tbody>
        )}
      </table>
    </>
  )
}
