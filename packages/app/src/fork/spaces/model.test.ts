import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import { spaceMarkOf, spaceName, spaceTrees, withSpaceMark } from "./model"

let clock = 0
function session(id: string, extra: { parentID?: string; space?: object; spaceID?: string; archived?: boolean } = {}) {
  clock += 1
  const orchestrator = {
    ...(extra.space ? { space: extra.space } : {}),
    ...(extra.spaceID ? { spaceID: extra.spaceID } : {}),
  }
  return {
    id,
    title: id,
    projectID: "p",
    ...(extra.parentID ? { parentID: extra.parentID } : {}),
    ...(Object.keys(orchestrator).length ? { metadata: { orchestrator } } : {}),
    time: { created: clock, updated: clock, ...(extra.archived ? { archived: clock } : {}) },
    location: { directory: "/x" },
  } as unknown as SessionInfo
}

const shape = (tree: ReturnType<typeof spaceTrees>["trees"][number]) =>
  tree.nodes.map((node) => `${"  ".repeat(node.depth)}${node.session.id}`)

describe("spaceTrees", () => {
  test("a space holds its children at any depth, in creation order", () => {
    const { trees, members } = spaceTrees([
      session("lead", { space: { name: "Ledger v2" } }),
      session("w1", { parentID: "lead" }),
      session("w3", { parentID: "lead" }),
      session("w3a", { parentID: "w3" }),
      session("plain"),
    ])
    expect(trees).toHaveLength(1)
    expect(spaceName(trees[0]!)).toBe("Ledger v2")
    expect(shape(trees[0]!)).toEqual(["w1", "w3", "  w3a"])
    expect([...members].toSorted()).toEqual(["lead", "w1", "w3", "w3a"])
  })

  test("tagged sessions from other projects join the tree with what is below them", () => {
    const { trees } = spaceTrees([
      session("lead", { space: {} }),
      session("elsewhere", { spaceID: "lead" }),
      session("elsewhere-child", { parentID: "elsewhere" }),
    ])
    expect(shape(trees[0]!)).toEqual(["elsewhere", "  elsewhere-child"])
  })

  test("archived sessions leave the tree, finished ones stay", () => {
    const { trees, members } = spaceTrees([
      session("lead", { space: {} }),
      session("done", { parentID: "lead" }),
      session("gone", { parentID: "lead", archived: true }),
    ])
    expect(shape(trees[0]!)).toEqual(["done"])
    expect(members.has("gone")).toBe(false)
  })

  test("a tag for an unknown space leaves the session in the plain list", () => {
    const { trees, members } = spaceTrees([session("loose", { spaceID: "missing" })])
    expect(trees).toHaveLength(0)
    expect(members.size).toBe(0)
  })

  test("a child session is never a space of its own", () => {
    const { trees } = spaceTrees([session("lead"), session("child", { parentID: "lead", space: {} })])
    expect(trees).toHaveLength(0)
  })
})

describe("space marks", () => {
  test("marking and unmarking keep the rest of the metadata", () => {
    const base = { ...session("s"), metadata: { other: 1, orchestrator: { task: {} } } } as unknown as SessionInfo
    const marked = withSpaceMark(base, { name: "A" })
    expect(marked as unknown).toEqual({ other: 1, orchestrator: { task: {}, space: { name: "A" } } })
    expect(spaceMarkOf({ ...base, metadata: marked } as SessionInfo)).toEqual({ name: "A" })
    expect(withSpaceMark({ ...base, metadata: marked } as SessionInfo, undefined) as unknown).toEqual({
      other: 1,
      orchestrator: { task: {} },
    })
  })

  test("a space without a name takes the session title", () => {
    expect(spaceName({ space: session("Fix the build"), mark: {} })).toBe("Fix the build")
  })
})
