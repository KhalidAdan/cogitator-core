import { Effect } from "effect"
import { href, redirect } from "react-router"
import { readActiveList } from "~/.server/cookies"
import { Lists } from "~/.server/repos/Lists"
import { run } from "~/.server/runtime"
import type { Route } from "./+types/home"

/** `/` opens the list this browser last had open, or the Lists page. */
export async function loader({ request }: Route.LoaderArgs) {
  const active = await readActiveList(request)
  const exists = active && (await run(Effect.flatMap(Lists, (l) => l.exists(active))))
  return redirect(exists ? href("/lists/:listId", { listId: active }) : href("/lists"))
}
