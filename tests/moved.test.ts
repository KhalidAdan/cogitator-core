/** Links to the app's old address, khld.dev/cogitator-core, go to the same page on its subdomain. */
import { describe, expect, it } from "vitest"
import { movedTo } from "../workers/moved"

const SITE = "https://cogitator.khld.dev"
const moved = (path: string) => movedTo(`https://khld.dev${path}`, SITE)

describe("the app's old address", () => {
  it("leads to the same page, query and all", () => {
    expect(moved("/cogitator-core")).toBe(`${SITE}/`)
    expect(moved("/cogitator-core/")).toBe(`${SITE}/`)
    expect(moved("/cogitator-core/lists/abc/units/kasrkin?t=ctan&x=a%20b")).toBe(`${SITE}/lists/abc/units/kasrkin?t=ctan&x=a%20b`)
  })

  it("leaves the app's own pages alone", () => {
    expect(movedTo(`${SITE}/`, SITE)).toBeNull()
    expect(movedTo(`${SITE}/lists/cogitator-core`, SITE)).toBeNull()
    expect(moved("/cogitator-core-two")).toBeNull()
  })

  it("can't be used to send someone to another site", () => {
    for (const path of ["/cogitator-core//evil.example", "/cogitator-core/@evil.example", "/cogitator-core/\\evil.example"]) {
      expect(new URL(moved(path)!).origin).toBe(SITE)
    }
  })
})
