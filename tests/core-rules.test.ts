/** The Core rules page: the summaries read whole, search, spotting official changes, and that it's only for people with an account. */
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { RouterContextProvider } from "react-router"
import { describe, expect, it } from "vitest"
import { coreRules, COVERS, parseCoreRules } from "~/.server/core-rules/book"
import { checkOfficialRules, readOfficialPage, writtenFrom } from "~/.server/core-rules/official"
import { coreRulesNews, currentCoreRules, flatten, MAX_SUMMARY, saveSummary } from "~/.server/core-rules/summaries"
import { layerAt } from "~/.server/db/Db"
import { Settings } from "~/.server/repos/Settings"
import { countInBook, isLater, officialAnchor, officialUrl, rulesWhere, searchCoreRules } from "~/domain/core-rules"
import { loader } from "~/routes/rules"
import { viewerContext } from "~/viewer"

const { chapters } = coreRules
const all = chapters.flatMap((c) => c.rules.flatMap((r) => [r, ...r.subs]))
const found = (q: string) => searchCoreRules(chapters, q).flatMap((h) => [...(h.main ? [h.rule.num] : []), ...h.subs.map((s) => s.num)])

describe("the summaries", () => {
  it("are all there, each number once", () => {
    expect(chapters).toHaveLength(26)
    expect(all).toHaveLength(285)
    expect(new Set(all.map((r) => r.num)).size).toBe(285)
    expect(all.reduce((n, r) => n + r.faq.length, 0)).toBe(80)
    const n = countInBook(chapters)
    expect(n.same + n.changed + n.new).toBe(285)
  })

  it("list the changed rules under their chapters", () => {
    const changed = rulesWhere(chapters, (r) => r.inBook === "changed")
    const nums = changed.flatMap((c) => c.hits.flatMap((h) => [...(h.main ? [h.rule.num] : []), ...h.subs.map((s) => s.num)]))
    expect(nums).toHaveLength(countInBook(chapters).changed)
    expect(nums).toContain("13.09")
    // a changed rule under an unchanged one comes without its parent's summary
    expect(changed[0].hits[0]).toMatchObject({ main: false, rule: { num: "01.02" }, subs: [{ num: "01.02.03" }] })
  })

  it("each know the official text they were written from", () => {
    expect(all.filter((r) => !writtenFrom[officialAnchor(r.num)]).map((r) => r.num)).toEqual([])
  })

  it("won't load with a mistake in them", () => {
    expect(() => parseCoreRules("#01|One\n=|01.01|Title||Summary")).toThrow(/line 2.*page/)
    expect(() => parseCoreRules("#01|One\n!|01.01|Title|8|Summary")).toThrow(/different/)
    expect(() => parseCoreRules("#01|One\n=|02.01|Title|8|Summary")).toThrow(/chapter/)
    expect(() => parseCoreRules("#01|One\n=|01.01|Title|8|Summary\n+|01.02.01|Sub||Summary")).toThrow(/isn’t under/)
  })
})

describe("search", () => {
  it("finds a rule by its number, with those under it", () => {
    expect(found("13.11")).toEqual(["13.11", "13.11.01"])
    expect(found("3.1")).toEqual(found("03.1"))
    expect(found("03.01.02")).toEqual(["03.01.02"])
  })

  it("puts titles first, and doesn't mind hyphens, case or word order", () => {
    expect(found("solid")[0]).toBe("13.11")
    expect(found("Fall back")).toContain("09.07")
    expect(found("fall-back")).toEqual(found("fall back"))
    expect(found("wounds devastating")).toContain("24.10")
    expect(found("feel no pain")[0]).toBe("24.12")
    expect(found("zzz")).toEqual([])
    expect(found("  ")).toEqual([])
  })
})

describe("official links", () => {
  it("go to the rule itself, or to its parent where the page has no anchor for it", () => {
    expect(officialUrl("13.11.01")).toMatch(/\/en\/core-rules#13\.11\.01$/)
    expect(officialUrl("09.07.02")).toMatch(/#09\.07$/)
    expect(officialUrl("26.a")).toMatch(/#26$/)
  })
})

describe("the official page", () => {
  it("is read rule by rule, without its scripts and footer", () => {
    const page = readOfficialPage(
      `<h2 class="x">v1.8</h2><main><div id="13"><h1>13. Terrain</h1></div><div id="13.11"><h2>13.11 - <!-- -->Solid</h2><p>Add 1&quot;.</p></div>
       <div id="hbrFNaeqT2aI"><p>FAQ</p></div><div id="13.11.01"><h3>13.11.01 - Gone to Ground</h3><p>Text</p></div></main><footer>2026</footer><script>id="99.99"</script>`
    )
    expect(page.version).toBe("v1.8")
    expect([...page.rules.keys()]).toEqual(["13", "13.11", "13.11.01"])
    expect(page.rules.get("13.11")).toMatchObject({ title: "Solid" })
    expect(page.rules.get("13.11")!.text.replace(/\s+/g, " ")).toBe('Add 1". FAQ')
    expect(page.rules.get("13.11.01")).toMatchObject({ title: "Gone to Ground", text: "Text" })
  })

  it("compares versions as numbers", () => {
    expect(isLater("v1.10", "v1.9")).toBe(true)
    expect(isLater("v2.0", "v1.9")).toBe(true)
    expect(isLater("v1.7", "v1.7")).toBe(false)
    expect(isLater("v1.6", "v1.7")).toBe(false)
  })
})

/** A made-up official page: every rule the summaries know, with the same words for each unless `change` says otherwise. */
const officialPage = (version: string, change: Record<string, string | null> = {}) => {
  const text: Record<string, string | null> = { ...Object.fromEntries(Object.keys(writtenFrom).map((n) => [n, "As it was."])), ...change }
  const parts = Object.keys(text).filter((n) => text[n] !== null).sort().map((n) => `<div id="${n}"><h2>${n} - Rule ${n}</h2><p>${text[n]}</p></div>`)
  return `<h2>${version}</h2><main>${parts.join("")}</main>`
}

describe("when the official rules change", () => {
  /** Runs with a page that can be swapped, on a database where the made-up page is what the summaries were written from. */
  const withPage = (test: (site: { page: { status: number; body: string }; asked: number }) => Effect.Effect<void, unknown, any>) => {
    const site = { page: { status: 200, body: officialPage(COVERS) }, asked: 0 }
    const Http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.sync(() => (site.asked++, HttpClientResponse.fromWeb(request, new Response(site.page.body, { status: site.page.status })))))
    )
    const before = { ...writtenFrom }
    const known = writtenFrom as Record<string, string>
    for (const [num, r] of readOfficialPage(site.page.body).rules) known[num] = r.hash
    const layer = Layer.mergeAll(Http, Settings.layer).pipe(Layer.provideMerge(layerAt(":memory:")))
    return Effect.runPromise(test(site).pipe(Effect.provide(layer)) as Effect.Effect<void, unknown>).finally(() => Object.assign(known, before))
  }
  const marked = Effect.map(currentCoreRules, (r) => flatten(r).filter((x) => x.stale).map((x) => `${x.num} ${x.stale}`))

  it("marks nothing while they match, and takes on a new version that changed nothing", () =>
    withPage((site) =>
      Effect.gen(function*() {
        expect((yield* currentCoreRules).behind).toBe(false)
        yield* checkOfficialRules()
        expect(yield* coreRulesNews).toEqual({ ok: true, message: "No core rules have changed." })
        expect((yield* currentCoreRules).covers).toBe(COVERS)
        site.page.body = officialPage("v99.1")
        yield* checkOfficialRules({ olderThanHours: 20 })
        expect(site.asked).toBe(1)
        yield* checkOfficialRules()
        expect(yield* currentCoreRules).toMatchObject({ behind: false, covers: "v99.1" })
      })))

  it("marks the rules that changed, went or arrived, and says which", () =>
    withPage((site) =>
      Effect.gen(function*() {
        // 09.07's part of the page covers two numbers it has no anchor for
        site.page.body = officialPage("v99.1", { "13.11": "Within 4 inches.", "09.07": "Reworded.", "24.39": null, "13.12": "Brand new." })
        yield* checkOfficialRules()
        expect(yield* marked).toEqual(["09.07 changed", "09.07.01 changed", "09.07.02 changed", "13.11 changed", "24.39 removed"])
        const rules = yield* currentCoreRules
        expect(rules).toMatchObject({ behind: true, covers: COVERS, version: "v99.1", added: [{ num: "13.12", title: "Rule 13.12" }] })
        expect((yield* coreRulesNews).message).toBe(
          "Core rules v99.1: 4 changed (09.07, 09.07.01, 09.07.02, 13.11), 1 new (13.12), 1 gone (24.39). The Core rules page marks them."
        )
      })))

  it("keeps what it knew when the page can't be read, or looks rearranged rather than rewritten", () =>
    withPage((site) =>
      Effect.gen(function*() {
        site.page.body = officialPage("v99.1", { "13.11": "Within 4 inches." })
        yield* checkOfficialRules()
        for (const page of [
          { status: 404, body: "" },
          { status: 200, body: "<h2>v99.2</h2><main>Moved</main>" },
          { status: 200, body: officialPage("v99.2").replaceAll("As it was.", "Laid out anew.") }
        ]) {
          site.page = page
          yield* checkOfficialRules()
          expect((yield* coreRulesNews).ok).toBe(false)
          expect(yield* marked).toEqual(["13.11 changed"])
        }
      })))

  it("clears a mark when that rule's summary is saved, and puts it back if the rule changes again", () =>
    withPage((site) =>
      Effect.gen(function*() {
        expect(yield* saveSummary({ num: "13.11", summary: "New." }, "test")).toHaveProperty("error")
        site.page.body = officialPage("v99.1", { "13.11": "Within 4 inches.", "24.39": null, "13.12": "Brand new.", "13.12.01": "Under it." })
        yield* checkOfficialRules()

        yield* saveSummary({ num: "13.11", summary: "Now 4 inches.", difference: "It was 3 inches." }, "test")
        const solid = flatten(yield* currentCoreRules).find((r) => r.num === "13.11")!
        // the book's page and the rest stay as they were
        expect(solid).toMatchObject({ title: "Solid", page: "50", inBook: "changed", text: "Now 4 inches.", diff: "It was 3 inches.", stale: null })

        expect(yield* saveSummary({ num: "13.12.01", summary: "Under." }, "test")).toEqual({ error: expect.stringMatching(/Summarise 13\.12 first/) })
        expect(yield* saveSummary({ num: "13.12" }, "test")).toEqual({ error: expect.stringMatching(/needs a summary/) })
        expect(yield* saveSummary({ num: "13.12", summary: "New.", difference: "Not there." }, "test")).toEqual({ error: expect.stringMatching(/isn't in the June 2026 book/) })
        expect(yield* saveSummary({ num: "13.12", summary: "x".repeat(MAX_SUMMARY + 1) }, "test")).toEqual({ error: expect.stringMatching(/^Too long/) })
        expect(yield* saveSummary({ num: "13.12", summary: "New." }, "test")).toMatchObject({ created: true })
        expect(yield* saveSummary({ num: "13.12.01", summary: "Under." }, "test")).toMatchObject({ created: true })
        expect(yield* saveSummary({ num: "99.01", summary: "No such rule." }, "test")).toEqual({ error: expect.stringMatching(/no rule 99\.01/) })
        expect(yield* saveSummary({ num: "13.10", remove: true }, "test")).toEqual({ error: expect.stringMatching(/still on the official page/) })
        expect(yield* saveSummary({ num: "24.39", remove: true }, "test")).toMatchObject({ removed: true })

        const done = yield* currentCoreRules
        expect(done).toMatchObject({ behind: false, covers: "v99.1", added: [] })
        expect(done.chapters.find((c) => c.id === "13")!.rules.at(-1)).toMatchObject({ num: "13.12", title: "Rule 13.12", inBook: "new", subs: [{ num: "13.12.01" }] })

        site.page.body = officialPage("v99.2", { "13.11": "Within 5 inches.", "24.39": null, "13.12": "Brand new.", "13.12.01": "Under it." })
        yield* checkOfficialRules()
        expect(yield* marked).toEqual(["13.11 changed"])
        // the official wording moved but the summary still holds
        yield* saveSummary({ num: "13.11" }, "test")
        expect(yield* marked).toEqual([])
      })))
})

describe("who can read it", () => {
  it("sends anyone signed out to sign in, and back", async () => {
    const context = new RouterContextProvider()
    context.set(viewerContext, null)
    const request = new Request("http://localhost:5173/rules?ch=13")
    const response = await loader({ context, request, params: {} } as unknown as Parameters<typeof loader>[0]).catch((r: unknown) => r)
    expect(response).toBeInstanceOf(Response)
    expect((response as Response).status).toBe(302)
    expect((response as Response).headers.get("Location")).toBe("/sign-in?back=%2Frules%3Fch%3D13")
  })
})
