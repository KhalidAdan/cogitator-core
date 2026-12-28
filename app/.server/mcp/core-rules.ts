/**
 * The owner's two tools for the Core rules page: which official rules have
 * moved on from their summaries, with their text as it reads now, and saving a
 * new summary. The official text is read from Games Workshop's page for the
 * answer and not kept.
 */
import { CORE_RULES_URL, type CoreRule, officialAnchor, officialUrl } from "~/domain/core-rules"
import { plural } from "~/domain/text"
import { checkOfficialRulesLive, lastOfficialCheck, type OfficialPage } from "../core-rules/official"
import { currentCoreRules, flatten, MAX_SUMMARY, saveSummary } from "../core-rules/summaries"
import { run } from "../runtime"
import type { JsonSchema, ToolResult } from "./protocol"

type Args = Readonly<Record<string, unknown>>

/** Enough to work through in one go; saved ones drop out, so asking again gives the next. */
const AT_ONCE = 12

/** The page as just read, for the next few calls of the same piece of work. */
let recent: { readonly at: number; readonly page: OfficialPage } | undefined

async function officialPage(): Promise<OfficialPage | null> {
  if (recent && Date.now() - recent.at < 5 * 60_000) return recent.page
  const page = await run(checkOfficialRulesLive())
  recent = page ? { at: Date.now(), page } : undefined
  return page
}

const HOW = [
  "For each rule below, write a short summary of the official text in your own words, the way the page's other summaries read: plain sentences, the numbers kept exact, no quoting or close paraphrase of Games Workshop's wording. The page links to the full rule, so leave out examples and edge cases a player can look up.",
  "difference says, in a line, how the live rule differs from the June 2026 printed book; it's shown first. Only a rule with a book page can have one. If the book's version isn't clear from the current summary, say what changed from that summary.",
  "If the official text changed but the summary still holds, save the rule with only its number. If a rule is gone from the page, save it with remove: true.",
  "faqs replaces the rule's whole list; leave it out to keep what's there."
].join("\n")

const summaryOf = (r: CoreRule) =>
  [
    `Current summary of ${r.num} ${r.title} (${r.page ? `book p${r.page}` : "not in the book"}): ${r.text}`,
    r.diff ? `Current difference: ${r.diff}` : "",
    ...r.faq.map((f) => `Current FAQ: ${f.q} ${f.a}`)
  ]
    .filter(Boolean)
    .join("\n")

export async function outdatedCoreRulesTool(): Promise<ToolResult> {
  const page = await officialPage()
  if (!page) return { text: (await run(lastOfficialCheck))?.message || "Couldn't read the official core rules page.", isError: true }
  const rules = await run(currentCoreRules)
  const all = flatten(rules)
  // several summaries can come from one part of the page, so its text is given once
  const anchors = [...new Set([...all.filter((r) => r.stale).map((r) => officialAnchor(r.num)), ...rules.added.map((r) => r.num)])].sort()
  if (!anchors.length) return { text: `Every summary on the Core rules page matches the official rules (${page.version ?? "no version shown"}). Nothing to update.`, data: { outdated: [] } }
  const shown = anchors.slice(0, AT_ONCE)
  return {
    text: [
      `${anchors.length} ${plural(anchors.length, "part")} of the official core rules (${page.version ?? CORE_RULES_URL}) ${plural(anchors.length, "has", "have")} moved on from the summaries on the Core rules page${anchors.length > shown.length ? `; here are the first ${shown.length}. Save these, then call this again for the rest` : ""}.`,
      HOW,
      ...shown.map((a) => {
        const official = page.rules.get(a)
        const ours = all.filter((r) => r.stale && officialAnchor(r.num) === a)
        return [
          `## ${a} ${official?.title ?? ours[0]?.title ?? ""} (${!official ? "gone from the page" : ours.length ? "changed" : "new, no summary yet"})`,
          official ? `Official text now (${officialUrl(a)}):\n${official.text}` : "",
          ...ours.map(summaryOf)
        ]
          .filter(Boolean)
          .join("\n\n")
      })
    ].join("\n\n"),
    data: { version: page.version, outdated: anchors }
  }
}

export async function saveCoreRuleTool(by: string, a: Args): Promise<ToolResult> {
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined)
  const faqs = Array.isArray(a.faqs)
    ? a.faqs.map((f: { question?: unknown; answer?: unknown } | null) => ({ q: String(f?.question ?? ""), a: String(f?.answer ?? "") }))
    : undefined
  const saved = await run(
    saveSummary({ num: str("rule") ?? "", title: str("title"), summary: str("summary"), difference: str("difference"), faqs, remove: a.remove === true }, by)
  )
  if ("error" in saved) return { text: `Not saved: ${saved.error}`, isError: true }
  const left = await run(currentCoreRules)
  const n = flatten(left).filter((r) => r.stale).length + left.added.length
  return {
    text: `${saved.removed ? "Removed" : saved.created ? "Added" : "Saved"} ${saved.num} ${saved.title}. It's on the Core rules page now. ${n ? `${n} still to update.` : "Every summary matches the official rules."}`,
    data: { rule: saved.num, left: n }
  }
}

export const SAVE_CORE_RULE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    rule: { type: "string", description: "The rule's number: 13.11, or 13.11.01." },
    summary: { type: "string", description: `The rule in your own words, at most ${MAX_SUMMARY} characters. Left out, the current summary stays and is marked up to date.` },
    title: { type: "string", description: "Left out, the current title stays; a new rule takes the official one." },
    difference: { type: "string", description: "What differs from the June 2026 book, in a line; \"\" if nothing. Only for a rule with a book page." },
    faqs: {
      type: "array",
      description: "The rule's FAQs, summarised; replaces the whole list. [] clears it.",
      items: {
        type: "object",
        properties: { question: { type: "string" }, answer: { type: "string" } },
        required: ["question", "answer"],
        additionalProperties: false
      }
    },
    remove: { type: "boolean", description: "The rule is gone from the official page: take its summary down." }
  },
  required: ["rule"],
  additionalProperties: false
}
