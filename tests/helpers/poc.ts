/**
 * Loads the original POC (kill-ledger/src) into a VM so tests can use it as an
 * oracle. Nothing in the app imports this; it exists to prove the port.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import type { Opts } from "~/domain/schema"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
export const pocPath = (...p: Array<string>) => join(root, "kill-ledger", ...p)

export interface Poc {
  BASE_RULES: Record<string, any>
  DEFAULT_UNITS: Array<any>
  DEFAULT_TARGETS: Array<any>
  BUILTIN_META: Record<string, any>
  BUILTIN_GROUPS: Record<string, any>
  BUILTIN_ARMY_RULES: Array<string>
  EXTRA_BUILTIN_LISTS: Array<any>
  attackUnit: (unit: any, tgt: any, opts: any, allUnits: Array<any>) => any
  attackerList: (units: Array<any>, opts: any) => Array<any>
  setRules: (rules: Record<string, any>) => void
}

export function loadPoc(): Poc {
  const src = ["data.js", "extra_lists.js", "engine.js"].map((f) => readFileSync(pocPath("src", f), "utf8")).join("\n")
  return vm.runInNewContext(
    src +
      ";({BASE_RULES, DEFAULT_UNITS, DEFAULT_TARGETS, BUILTIN_META, BUILTIN_GROUPS, BUILTIN_ARMY_RULES, EXTRA_BUILTIN_LISTS, attackUnit, attackerList, setRules: (r) => { RULES = r }})",
    { module: undefined }
  )
}

/** This app's options, flattened into the shape the POC engine expects. */
export const toPocOpts = (o: Opts) => ({ phase: o.phase, combine: o.combine, enh: o.enh, cap: o.cap, ...o.flags, off: o.off, mods: o.mods })

/** The POC's lists, by id. The app ships none of them. */
export function pocLists(poc: Poc): Record<string, { units: Array<any>; rules: Record<string, any> }> {
  const out: Record<string, { units: Array<any>; rules: Record<string, any> }> = {
    "builtin-burning-v1": { units: poc.DEFAULT_UNITS, rules: {} }
  }
  for (const L of poc.EXTRA_BUILTIN_LISTS) out[L.id] = { units: L.units, rules: L.rules }
  return out
}

/** A list as `Lists.create` takes it. */
export interface PocList {
  id: string
  meta: { name: string; faction: string; detachments: Array<string>; mission: string }
  groups: Record<string, { nm: string; short: string }>
  armyRules: Array<string>
  rules: Record<string, any>
  units: Array<any>
}

// plain JSON, so it is the same kind of object as an imported list
const plain = <A>(a: A): A => JSON.parse(JSON.stringify(a))

/**
 * Strike Force Cophasta as the POC built it: the only reference that exercises the Space Marines rules.
 */
export const COPHASTA = "builtin-cophasta"

export function pocCophasta(poc: Poc = loadPoc()): PocList {
  const list = poc.EXTRA_BUILTIN_LISTS.find((l) => l.id === COPHASTA)
  if (!list) throw new Error("kill-ledger/src/extra_lists.js no longer contains Strike Force Cophasta")
  return plain(list)
}

/**
 * The Burning One and the Exile as the POC's author built it by hand, before the importer existed. The
 * handoff's calibration numbers were measured on it, and the importer is checked against it.
 */
export const BURNING_V1 = "builtin-burning-v1"

export function pocBurningV1(poc: Poc = loadPoc()): PocList {
  return plain({
    id: BURNING_V1,
    meta: { ...poc.BUILTIN_META, faction: "Asuryani", detachments: ["Corsair Coterie", "Path of the Outcast"], mission: "Priority Assets" },
    groups: poc.BUILTIN_GROUPS,
    armyRules: poc.BUILTIN_ARMY_RULES,
    rules: {},
    units: poc.DEFAULT_UNITS
  }) as PocList
}

/**
 * The Burning One and the Exile as the POC imported it. The app shipped it as its built-in list until
 * balance dataslates made it obsolete (decision D-64). Its points and rules are out of date on purpose:
 * the calibration and parity numbers were measured on exactly this list.
 */
export const BURNING_V2 = "builtin-burning-v2"

export function pocBurningV2(poc: Poc = loadPoc()): PocList {
  const list = poc.EXTRA_BUILTIN_LISTS.find((l) => l.id === BURNING_V2)
  if (!list) throw new Error("kill-ledger/src/extra_lists.js no longer contains The Burning One and the Exile")
  const { id, meta, groups, armyRules, rules, units } = plain(list) as PocList
  // the POC writes "no scope" as null, where this app leaves the field out
  const unscoped = Object.fromEntries(Object.entries(rules).map(([k, r]) => {
    const { scope, ...rest } = r
    return [k, scope == null ? rest : r]
  }))
  return { id, meta: { ...meta, name: "The Burning One and the Exile" }, groups, armyRules, rules: unscoped, units }
}
