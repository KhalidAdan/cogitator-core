/** The full core rules: splitting what the owner pasted into rules, and that nobody else is sent it. */
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { RouterContextProvider } from "react-router"
import { describe, expect, it } from "vitest"
import { coreRules } from "~/.server/core-rules/book"
import { removeCopy, saveCopy, withCopyOf } from "~/.server/core-rules/copy"
import { checkOfficialRules, readOfficialPage, writtenFrom } from "~/.server/core-rules/official"
import { currentCoreRules, flatten } from "~/.server/core-rules/summaries"
import { layerAt } from "~/.server/db/Db"
import { Settings } from "~/.server/repos/Settings"
import { appLayer, installRuntime, run } from "~/.server/runtime"
import { searchCoreRules } from "~/domain/core-rules"
import { layOut, parseRulesText } from "~/domain/rules-text"
import { action, loader } from "~/routes/rules"
import { type Viewer, viewerContext } from "~/viewer"

const numbered = coreRules.chapters.flatMap((c) => c.rules.flatMap((r) => [r, ...r.subs])).filter((r) => !/[a-z]$/.test(r.num))

/** A made-up rules page as it pastes: every number the real one has, none of its words. */
const pasted = (version: string, say: Record<string, string> = {}, without: ReadonlyArray<string> = []) =>
  [
    "Core Rules",
    version,
    "Contents",
    ...coreRules.chapters.filter((c) => c.id !== "26").flatMap((c) => [
      `${c.id}. ${c.name}`,
      c.name,
      `About chapter ${c.id}.`,
      ...numbered.filter((r) => r.num.startsWith(`${c.id}.`) && !without.includes(r.num)).flatMap((r) => [`${r.num} - ${r.title}`, say[r.num] ?? `Madeup text of ${r.num}.`])
    ]),
    "Universal Rules Updates",
    "Updates for everything.",
    "Cookie Notice"
  ].join("\n")

const officialHtml = (version: string, change: Record<string, string> = {}) =>
  `<h2>${version}</h2><main>${Object.keys(writtenFrom).sort().map((n) => `<div id="${n}"><h2>${n} - Rule ${n}</h2><p>${change[n] ?? "As it was."}</p></div>`).join("")}</main>`

/** Runs with a made-up official page that can be swapped. */
const withSite = (html: string, test: (site: { html: string }) => Effect.Effect<void, unknown, any>) => {
  const site = { html }
  const Http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(site.html))))
  )
  const before = { ...writtenFrom }
  const known = writtenFrom as Record<string, string>
  for (const [num, r] of readOfficialPage(html).rules) known[num] = r.hash
  const layer = Layer.mergeAll(Http, Settings.layer).pipe(Layer.provideMerge(layerAt(":memory:")))
  return Effect.runPromise(test(site).pipe(Effect.provide(layer)) as Effect.Effect<void, unknown>).finally(() => Object.assign(known, before))
}

describe("splitting a paste into rules", () => {
  it("finds every rule, the chapters' openings and the updates, and leaves the page's own links out", () => {
    const copy = parseRulesText(pasted("v9.1"))
    expect(copy.version).toBe("v9.1")
    const nums = copy.entries.map((e) => e.num)
    expect(nums.filter((n) => n.includes("."))).toEqual(numbered.map((r) => r.num))
    expect(copy.entries.find((e) => e.num === "13")).toMatchObject({ title: "Terrain", text: "Terrain\nAbout chapter 13." })
    expect(copy.entries.at(-1)).toMatchObject({ num: "26", text: "Updates for everything." })
  })

  it("keeps an errata note that names a rule inside the rule it follows", () => {
    const copy = parseRulesText("12. Fight\n12.08 - Move\nOne.\nErrata\n12.08 - Move, After Moving\nTwo.\r\n12.09 - End\nThree.\n12.09.01\nFour.")
    expect(copy.entries).toEqual([
      { num: "12", title: "Fight", text: "" },
      { num: "12.08", title: "Move", text: "One.\nErrata\n12.08 - Move, After Moving\nTwo." },
      { num: "12.09", title: "End", text: "Three." },
      { num: "12.09.01", title: "", text: "Four." }
    ])
  })

  it("lays text out as headings, paragraphs and tables, losing no words", () => {
    const text = "First.\nSecond.\n\nMOVING VERTICALLY\nThird.\n \tA\tB\nRow\t1\t2\n\nFAQs\nWhy?\nBecause."
    expect(layOut(text)).toEqual([
      { kind: "text", lines: ["First.", "Second."] },
      { kind: "heading", text: "MOVING VERTICALLY" },
      { kind: "text", lines: ["Third."] },
      { kind: "table", rows: [["", "A", "B"], ["Row", "1", "2"]] },
      { kind: "heading", text: "FAQs" },
      { kind: "text", lines: ["Why?", "Because."] }
    ])
  })
})

describe("the owner's copy", () => {
  it("is theirs alone, and comes back with every rule in full", () =>
    withSite(officialHtml("v9.1"), () =>
      Effect.gen(function*() {
        yield* checkOfficialRules()
        expect(yield* saveCopy("owner", pasted("v9.1"))).toEqual({ ok: "Saved 280 rules from v9.1. Only you can see them." })
        const rules = yield* currentCoreRules
        expect(yield* withCopyOf("friend", rules)).toBeNull()
        const mine = (yield* withCopyOf("owner", rules))!
        expect(mine.info).toMatchObject({ version: "v9.1", behind: false, changed: 0 })
        const all = flatten(mine.rules)
        expect(all.map((r) => r.num)).toEqual([...numbered.map((r) => r.num), "26"])
        // the rule itself in place of our summary and FAQs, and still how it compares with the book
        expect(all.every((r) => r.full && !r.text && !r.faq.length)).toBe(true)
        expect(all.filter((r) => r.diff).length).toBe(numbered.filter((r) => r.diff).length)
        expect(mine.rules.chapters.find((c) => c.id === "13")!.intro).toMatchObject({ num: "13", title: "Terrain", full: "About chapter 13." })
        expect(mine.rules.chapters.at(-1)).toMatchObject({ id: "26", rules: [{ num: "26", full: "Updates for everything." }] })
        // the plain page is untouched by it
        expect(JSON.stringify(rules)).not.toContain("Madeup")
        yield* removeCopy("owner")
        expect(yield* withCopyOf("owner", rules)).toBeNull()
      })))

  it("refuses something that isn't the rules, and keeps the copy there was", () =>
    withSite(officialHtml("v9.1"), () =>
      Effect.gen(function*() {
        yield* saveCopy("owner", pasted("v9.1"))
        expect(yield* saveCopy("owner", "13. Terrain\n13.11 - Solid\nText.")).toEqual({ error: expect.stringMatching(/^Nothing was saved: that has 1 of the 280/) })
        expect((yield* withCopyOf("owner", yield* currentCoreRules))!.info.version).toBe("v9.1")
        expect(yield* saveCopy("owner", pasted("v9.1", {}, ["13.11"]))).toEqual({ ok: expect.stringMatching(/Not in what you pasted: 13\.11\.$/) })
      })))

  it("shows a rule nobody has summarised yet, in its place", () =>
    withSite(officialHtml("v9.1"), () =>
      Effect.gen(function*() {
        const text = pasted("v9.1").replace("\n14. ", "\n13.12 - Fog\nNo seeing.\n13.12.01 - Thick Fog\nNone at all.\n14. ")
        yield* saveCopy("owner", text)
        const { rules } = (yield* withCopyOf("owner", yield* currentCoreRules))!
        expect(rules.chapters.find((c) => c.id === "13")!.rules.at(-1)).toMatchObject({ num: "13.12", title: "Fog", text: "", full: "No seeing.", subs: [{ num: "13.12.01", full: "None at all." }] })
      })))

  it("says when the official rules have moved on, and which", () =>
    withSite(officialHtml("v9.1"), (site) =>
      Effect.gen(function*() {
        yield* checkOfficialRules()
        yield* saveCopy("owner", pasted("v9.1"))
        site.html = officialHtml("v9.2", { "13.11": "Reworded." })
        yield* checkOfficialRules()
        const mine = (yield* withCopyOf("owner", yield* currentCoreRules))!
        expect(mine.info).toMatchObject({ behind: true, changed: 1, liveVersion: "v9.2" })
        expect(flatten(mine.rules).filter((r) => r.fullStale).map((r) => r.num)).toEqual(["13.11"])
        // pasted afresh, it's up to date; pasted from an old page, it isn't
        yield* saveCopy("owner", pasted("v9.2"))
        expect((yield* withCopyOf("owner", yield* currentCoreRules))!.info.behind).toBe(false)
        yield* saveCopy("owner", pasted("v9.0"))
        expect((yield* withCopyOf("owner", yield* currentCoreRules))!.info.behind).toBe(true)
      })))

  it("doesn't call a copy old for being newer than the last check", () =>
    withSite(officialHtml("v9.1"), (site) =>
      Effect.gen(function*() {
        yield* checkOfficialRules()
        yield* saveCopy("owner", pasted("v9.2"))
        const behind = Effect.gen(function*() {
          return (yield* withCopyOf("owner", yield* currentCoreRules))!.info.behind
        })
        expect(yield* behind).toBe(false)
        site.html = officialHtml("v9.2", { "13.11": "Reworded." })
        yield* checkOfficialRules()
        expect(yield* behind).toBe(false)
        site.html = officialHtml("v9.3", { "13.11": "Reworded." })
        yield* checkOfficialRules()
        expect(yield* behind).toBe(true)
      })))

  it("is searched by what it says, and by an exact phrase in quotes", () =>
    withSite(officialHtml("v9.1"), () =>
      Effect.gen(function*() {
        yield* saveCopy("owner", pasted("v9.1", { "13.11": "The zebra ate green grass.", "13.10": "Green is the zebra." }))
        const { rules } = (yield* withCopyOf("owner", yield* currentCoreRules))!
        const found = (q: string) => searchCoreRules(rules.chapters, q).map((h) => h.rule.num).sort()
        expect(found("green zebra")).toEqual(["13.10", "13.11"])
        expect(found('"green grass"')).toEqual(["13.11"])
        expect(found("“green grass”")).toEqual(["13.11"])
        expect(found('"grass green"')).toEqual([])
        // what a chapter says before its rules, and the updates after them
        expect(found('"about chapter 14"')).toEqual(["14"])
        expect(found("updates everything")).toEqual(["26"])
      })))

  it("can only be saved by the owner", async () => {
    const attempt = (viewer: Viewer | null) => {
      const context = new RouterContextProvider()
      context.set(viewerContext, viewer)
      const body = new URLSearchParams({ intent: "save-copy", text: pasted("v9.1") })
      const request = new Request("http://localhost:5173/rules", { method: "POST", body })
      return action({ context, request, params: {} } as unknown as Parameters<typeof action>[0]).catch((r: unknown) => r)
    }
    expect(((await attempt(null)) as Response).status).toBe(302)
    expect(await attempt({ id: "f", name: "F", email: "f@example.com", role: "friend" })).toMatchObject({ init: { status: 403 } })
  })
})

describe("who is sent what", () => {
  const as = async (viewer: Viewer | null) => {
    const context = new RouterContextProvider()
    context.set(viewerContext, viewer)
    const request = new Request("http://localhost:5173/rules")
    return loader({ context, request, params: {} } as unknown as Parameters<typeof loader>[0])
  }
  const person = (id: string, role: Viewer["role"]): Viewer => ({ id, name: id, email: `${id}@example.com`, role })

  it("the full rules to their owner only, the summaries to other accounts, and nothing to anyone signed out", async () => {
    await installRuntime(appLayer(layerAt(":memory:")))
    await run(saveCopy("khalid", pasted("v9.1")))
    const summary = coreRules.chapters[0].rules[0].text

    const anyone = await as(null).catch((r: unknown) => r)
    expect(anyone).toBeInstanceOf(Response)
    expect((anyone as Response).status).toBe(302)

    const friend = await as(person("sam", "friend"))
    expect(friend).toMatchObject({ copy: null })
    expect(JSON.stringify(friend)).not.toContain("Madeup")
    expect(JSON.stringify(friend)).toContain(JSON.stringify(summary))

    // even a copy under a friend's id, which nothing saves, stays unread
    await run(saveCopy("sam", pasted("v9.1")))
    expect(JSON.stringify(await as(person("sam", "friend")))).not.toContain("Madeup")

    const owner = await as(person("khalid", "owner"))
    expect(owner).toMatchObject({ copy: { version: "v9.1" } })
    expect(JSON.stringify(owner)).toContain("Madeup text of 13.11.")
    expect(JSON.stringify(owner)).not.toContain(JSON.stringify(summary))
  })
})
