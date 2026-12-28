/**
 * Which official core rules differ from the ones the summaries in
 * `app/.server/core-rules/rules.txt` were written from.
 *
 *     npm run core-rules:fetch                 list them
 *     npm run core-rules:fetch -- --accept     record the page as what the summaries now match
 *
 * Use --accept only after bringing `rules.txt` up to date with the page: it is
 * what stops the site from marking those summaries as out of date.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { readOfficialPage } from "../app/.server/core-rules/official"
import { CORE_RULES_URL } from "../app/domain/core-rules"

const FILE = new URL("../app/.server/core-rules/written-from.json", import.meta.url)

const response = await fetch(CORE_RULES_URL, { headers: { "User-Agent": "Mozilla/5.0 (compatible; cogitator-core/0.1; personal list analysis tool)" } })
if (!response.ok) throw new Error(`${CORE_RULES_URL} answered ${response.status}`)
const page = readOfficialPage(await response.text())
const now = Object.fromEntries([...page.rules].map(([num, r]) => [num, r.hash]))
const before = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, string>

const list = (label: string, nums: ReadonlyArray<string>) => console.log(`${label}: ${nums.length ? nums.map((n) => `${n} ${page.rules.get(n)?.title ?? ""}`.trim()).join("; ") : "none"}`)
console.log(`The official page is ${page.version ?? "without a version"}, with ${page.rules.size} anchors.`)
list("Changed", Object.keys(now).filter((n) => before[n] && before[n] !== now[n]))
list("New", Object.keys(now).filter((n) => !before[n]))
list("Gone", Object.keys(before).filter((n) => !now[n]))

if (process.argv.includes("--accept")) {
  if (page.rules.size < 200) throw new Error("Too few rules to be the whole page; nothing was recorded.")
  writeFileSync(FILE, JSON.stringify(now, null, 1) + "\n")
  console.log("Recorded as what the summaries match.")
}
