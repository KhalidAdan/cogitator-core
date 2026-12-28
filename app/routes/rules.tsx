/**
 * The core rules, for the people with an account: a short summary of every
 * rule in the current online rules, set against the printed book, each linked
 * to its official text, and marked when that text has changed since.
 *
 * The server sends the whole set once. Choosing a chapter and searching happen
 * in the browser, so they keep working at a table with a bad signal; the URL
 * still says what's shown, so it can be shared.
 */
import { useEffect, useMemo, useState } from "react"
import { Link, type ShouldRevalidateFunctionArgs, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router"
import { requireViewer } from "~/.server/access"
import { currentCoreRules } from "~/.server/core-rules/summaries"
import { run } from "~/.server/runtime"
import { CopyText } from "~/components/controls"
import { plural } from "~/components/ledger"
import { type CoreRule, type CoreRules, countInBook, type Hit, type InBook, officialUrl, rulesWhere, searchCoreRules, updateRequest } from "~/domain/core-rules"
import { isOwner, useViewer } from "~/viewer"
import type { Route } from "./+types/rules"

export async function loader({ context, request }: Route.LoaderArgs) {
  requireViewer(context, request)
  return run(currentCoreRules)
}

/** Another chapter or search is the same data. */
export const shouldRevalidate = ({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) =>
  formMethod && formMethod !== "GET" ? defaultShouldRevalidate : currentUrl.pathname !== nextUrl.pathname

export const meta: Route.MetaFunction = () => [{ title: "Core rules · Cogitator Core" }]

const VIEWS: ReadonlyArray<{ kind: InBook; label: string; title: string; about: string }> = [
  { kind: "changed", label: "Changed", title: "Changed since the book", about: "The June 2026 book has these, but the live rule is different or says more." },
  { kind: "new", label: "Not in the book", title: "Not in the book", about: "The live rules have these. The June 2026 book doesn’t." },
  { kind: "same", label: "Same", title: "Same as the book", about: "The June 2026 book is still right on these. The FAQs are extra." }
]

export default function CoreRulesPage({ loaderData }: Route.ComponentProps) {
  const { chapters, covers, comparedOn, added, behind } = loaderData
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { key: locationKey } = useLocation()
  const navigationType = useNavigationType()

  // The box's own state, so typing never waits for the URL to catch up.
  const [q, setQ] = useState(params.get("q") ?? "")
  useEffect(() => {
    if (navigationType === "POP") setQ(params.get("q") ?? "")
  }, [locationKey])
  const type = (value: string) => {
    setQ(value)
    const next = new URLSearchParams(params)
    if (value.trim()) next.set("q", value.trim())
    else next.delete("q")
    navigate({ search: next.toString() }, { replace: true, preventScrollReset: true })
  }

  const query = q.trim()
  const at = chapters.findIndex((c) => c.id === params.get("ch"))
  const chapter = at >= 0 ? chapters[at] : null
  const outdated = !chapter && behind && params.get("show") === "outdated"
  const view = VIEWS.find((v) => v.kind === params.get("show")) ?? VIEWS[0]
  const counts = useMemo(() => countInBook(chapters), [chapters])
  const stale = useMemo(() => rulesWhere(chapters, (r) => r.stale !== null), [chapters])
  const staleCount = added.length + stale.reduce((n, c) => n + c.hits.reduce((m, h) => m + (h.main ? 1 : 0) + h.subs.length, 0), 0)
  const hits = useMemo(() => (query ? searchCoreRules(chapters, query) : []), [chapters, query])

  // What starts open: the short lists and search results. "Open all" flips it until another view is chosen.
  const showing = query ? "search" : chapter ? `ch${chapter.id}` : outdated ? "outdated" : view.kind
  const [flipped, setFlipped] = useState<string | null>(null)
  const startsOpen = showing === "search" || showing === "changed" || showing === "outdated"
  const open = flipped === showing ? !startsOpen : startsOpen
  const [menu, setMenu] = useState(false)
  const chose = () => {
    setQ("")
    setMenu(false)
  }

  let title: string
  let about: string
  let sections: Array<{ id: string; name: string | null; hits: ReadonlyArray<Hit> }>
  if (query) {
    const n = hits.reduce((t, h) => t + (h.main ? 1 : 0) + h.subs.length, 0)
    title = `“${query}”`
    about = n ? `${n} ${plural(n, "rule matches", "rules match")}.` : "Nothing matches. Try a shorter word, or a rule number such as 05.03."
    sections = [{ id: "search", name: null, hits }]
  } else if (chapter) {
    const n = countInBook([chapter])
    title = chapter.name
    about = `${n.new + n.changed + n.same} rules: ${n.new} not in the book, ${n.changed} changed.`
    sections = [{ id: chapter.id, name: null, hits: chapter.rules.map((rule) => ({ rule, main: true, subs: rule.subs })) }]
  } else {
    title = outdated ? "Out of date here" : view.title
    about = outdated ? "Games Workshop has changed these since they were summarised. Open the official rule until the summary catches up." : view.about
    sections = (outdated ? stale : rulesWhere(chapters, (r) => r.inBook === view.kind)).map((s) => ({ id: s.chapter.id, name: s.chapter.name, hits: s.hits }))
  }
  const foldable = sections.some((s) => s.hits.some((h) => h.subs.length > 0 || (h.main && h.rule.faq.length > 0)))
  const tabs = [
    ...VIEWS.map((v) => ({ kind: v.kind as string, to: v.kind === "changed" ? "/rules" : `?show=${v.kind}`, label: v.label, n: counts[v.kind] })),
    ...(behind ? [{ kind: "outdated", to: "?show=outdated", label: "Out of date here", n: staleCount }] : [])
  ]

  return (
    <main>
      <div className="dhead crhead">
        <div>
          <div className="tool">Core rules, {covers}</div>
          <h2>{title}</h2>
          <div className="meta" aria-live="polite">
            {about}
          </div>
        </div>
        <input
          className="crsearch"
          type="search"
          value={q}
          onChange={(e) => type(e.target.value)}
          placeholder="Search: 13.11, cover, fall back"
          aria-label="Search the core rules"
          autoComplete="off"
        />
        <div className="crtabs">
          <button className="crmenu" type="button" aria-expanded={menu} aria-controls="crchapters" onClick={() => setMenu(!menu)}>
            Chapters
          </button>
          {tabs.map((t) => (
            <Link key={t.kind} to={t.to} onClick={chose} aria-current={showing === t.kind ? "true" : undefined}>
              {t.label} <span>{t.n}</span>
            </Link>
          ))}
          {foldable ? (
            <button type="button" className="crall" onClick={() => setFlipped(flipped === showing ? null : showing)}>
              {open ? "Close all" : "Open all"}
            </button>
          ) : null}
        </div>
      </div>
      {behind ? <Behind rules={loaderData} count={staleCount} /> : null}

      <div className="crgrid">
        <nav id="crchapters" className={"crnav" + (menu ? " open" : "")} aria-label="Chapters">
          {chapters.map((c) => (
            <Link key={c.id} to={`?ch=${c.id}`} onClick={chose} aria-current={showing === `ch${c.id}` ? "true" : undefined}>
              <b>{c.id}</b> {c.name}
            </Link>
          ))}
        </nav>
        <div>
          {/* the key: details opened or closed by hand go back to how they start in another view, or after "Open all" */}
          <div key={`${showing}|${open}`}>
            {outdated && added.length ? (
              <section>
                <h3 className="crsec">New rules, not summarised yet</h3>
                <ul className="cradded">
                  {added.map((r) => (
                    <li key={r.num}>
                      <span className="num ok">{r.num}</span>{" "}
                      <a href={officialUrl(r.num)} target="_blank" rel="noreferrer">
                        {r.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {sections.map((s) => (
              <section key={s.id}>
                {s.name ? <h3 className="crsec">{s.name}</h3> : null}
                {s.hits.map((h) => (
                  <Rule key={h.rule.num} hit={h} open={open} query={query} />
                ))}
              </section>
            ))}
          </div>
          {chapter && !query ? (
            <div className="presets crnext">
              {[chapters[at - 1], chapters[at + 1]].map((c, i) =>
                c ? (
                  <Link key={c.id} className="btn" to={`?ch=${c.id}`}>
                    {i ? "Next" : "Previous"}: {c.name}
                  </Link>
                ) : null
              )}
            </div>
          ) : null}
        </div>
      </div>
      <p className="hint crnote">
        These are short summaries, not the rules text; to settle a dispute, open the official rule. They were compared with the June 2026
        book by eye on {comparedOn}, so a small wording change could have been missed. An unofficial fan reference, not connected with or
        approved by Games Workshop.
      </p>
    </main>
  )
}

/** The official rules have moved on: how far, and for the owner, how to catch up. */
function Behind({ rules: { version, covers }, count }: { rules: CoreRules; count: number }) {
  const owner = isOwner(useViewer())
  return (
    <div className="note warn">
      <b>{version && version !== covers ? `The live rules are now ${version}.` : "The live rules have changed."}</b> {count}{" "}
      {plural(count, "rule here is", "rules here are")} behind them and marked out of date.{" "}
      <Link to="?show=outdated">See {plural(count, "it", "them")}</Link>.
      {owner ? (
        <details>
          <summary>Have your connected agent update {plural(count, "it", "them")}</summary>
          <p>Paste this into an assistant connected to Cogitator Core’s MCP. Each new summary shows here as soon as it’s saved.</p>
          <CopyText text={updateRequest} />
        </details>
      ) : null}
    </div>
  )
}

/** The rule's colour: red for changed, green for not in the book. */
const tone = (rule: CoreRule) => (rule.inBook === "new" ? " ok" : rule.inBook === "changed" ? " warn" : "")

const Num = ({ rule, plain = false }: { rule: CoreRule; plain?: boolean }) => (
  <span className={"num" + (plain ? "" : tone(rule))}>{/[a-z]$/.test(rule.num) ? "Update" : rule.num}</span>
)

/** One rule: its label on the left; its summary, the rules under it and its FAQs on the right. */
function Rule({ hit: { rule, main, subs }, open, query }: { hit: Hit; open: boolean; query: string }) {
  return (
    <article className="crrow">
      <div className="crlab">
        <Num rule={rule} plain={!main} />
        <h4>
          <Marked text={rule.title} query={query} />
        </h4>
        {main ? <Status rule={rule} /> : null}
        <Official num={rule.num} />
      </div>
      <div className="panel">
        {main ? <Body rule={rule} query={query} /> : null}
        {subs.map((s) => (
          <details key={s.num} open={open}>
            <summary>
              <Num rule={s} />
              <strong>
                <Marked text={s.title} query={query} />
              </strong>
              <Status rule={s} />
            </summary>
            <div className="in">
              <Body rule={s} query={query} />
              {s.faq.length ? <Faq rule={s} query={query} /> : null}
              <Official num={s.num} />
            </div>
          </details>
        ))}
        {main && rule.faq.length ? (
          <details open={open}>
            <summary>
              <span className="num">FAQ</span>
              <strong>
                {rule.faq.length} {plural(rule.faq.length, "question")}
              </strong>
            </summary>
            <div className="in">
              <Faq rule={rule} query={query} />
            </div>
          </details>
        ) : null}
      </div>
    </article>
  )
}

const Official = ({ num }: { num: string }) => (
  <a className="croff" href={officialUrl(num)} target="_blank" rel="noreferrer">
    Official rule
  </a>
)

const Status = ({ rule }: { rule: CoreRule }) => (
  <span className={"st" + tone(rule)}>
    {rule.inBook === "new" ? "Not in book" : `${rule.inBook === "changed" ? "Changed, p" : "Book p"}${rule.page}`}
    {rule.stale ? <span className="pill warn">out of date</span> : null}
  </span>
)

const Body = ({ rule, query }: { rule: CoreRule; query: string }) => (
  <>
    {rule.stale ? (
      <p className="crdiff">
        <b>{rule.stale === "removed" ? "No longer in the official rules" : "The official rule has changed since this was written"}</b>
      </p>
    ) : null}
    {rule.diff ? (
      <p className="crdiff">
        <b>What’s different</b>
        <Marked text={rule.diff} query={query} />
      </p>
    ) : null}
    <p>
      <Marked text={rule.text} query={query} />
    </p>
  </>
)

const Faq = ({ rule, query }: { rule: CoreRule; query: string }) => (
  <dl>
    {rule.faq.map((f) => (
      <div key={f.q}>
        <dt>
          <Marked text={f.q} query={query} />
        </dt>
        <dd>
          <Marked text={f.a} query={query} />
        </dd>
      </div>
    ))}
  </dl>
)

/** Text with the words searched for marked. */
function Marked({ text, query }: { text: string; query: string }) {
  const words = query.split(/[\s-]+/).filter((w) => w.length > 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  if (!words.length) return text
  return text.split(new RegExp(`(${words.join("|")})`, "gi")).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
}
