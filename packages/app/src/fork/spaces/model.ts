// Fork: spaces. A space is a top-level session marked in its metadata (`orchestrator.space`). Its tree is every
// session below it, plus sessions anywhere, in any project, tagged with its ID (`orchestrator.spaceID`) and what is
// below those. Members stay in the tree until archived. Pure logic, so the sidebar section and tests share it.
//
// The metadata is a contract with the orchestrator plugin (opencode-plugins/packages/orchestrator), which writes the
// same keys: `orchestrator.space = { v: 1, name?, goal? }` and `orchestrator.spaceID`. Both repos test their reader
// against `contract.fixture.json`; keep the plugin's copy byte-identical.
import type { SessionInfo } from "@opencode/client/promise"

export type SpaceMark = { name?: string; goal?: string }

export type SpaceNode = { session: SessionInfo; depth: number }

export type SpaceTree = { space: SessionInfo; mark: SpaceMark; nodes: SpaceNode[] }

const orchestrator = (session: Pick<SessionInfo, "metadata">) => session.metadata?.orchestrator as Record<string, unknown> | undefined

/** The contract version this reader understands. A mark without `v` predates versions and reads as 1. */
export const SPACE_MARK_VERSION = 1

export function spaceMarkOf(session: Pick<SessionInfo, "metadata">): SpaceMark | undefined {
  const mark = orchestrator(session)?.space
  if (!mark || typeof mark !== "object" || Array.isArray(mark)) return
  const { v, name, goal } = mark as Record<string, unknown>
  if (v !== undefined && v !== SPACE_MARK_VERSION) return
  return { ...(typeof name === "string" ? { name } : {}), ...(typeof goal === "string" ? { goal } : {}) }
}

export function spaceIDOf(session: Pick<SessionInfo, "metadata">): string | undefined {
  const id = orchestrator(session)?.spaceID
  return typeof id === "string" ? id : undefined
}

type Metadata = NonNullable<SessionInfo["metadata"]>

/** Metadata that marks a session as a space, or unmarks it, keeping everything else. */
export function withSpaceMark(session: SessionInfo, mark: SpaceMark | undefined): Metadata {
  const { space: _, ...rest } = orchestrator(session) ?? {}
  const space = mark && { v: SPACE_MARK_VERSION, ...mark }
  return { ...session.metadata, orchestrator: (space ? { ...rest, space } : rest) as Metadata }
}

export const spaceName = (tree: Pick<SpaceTree, "space" | "mark">) =>
  tree.mark.name?.trim() || tree.space.title?.trim() || "Space"

const live = (session: SessionInfo) => session.time.archived === undefined

/**
 * Builds every space's tree from the sessions known on one server. `members` holds the IDs of spaces and of every
 * session in a tree, which the plain session list leaves out.
 */
export function spaceTrees(sessions: readonly SessionInfo[]) {
  const byID = new Map<string, SessionInfo>()
  for (const session of sessions) if (live(session)) byID.set(session.id, session)

  const children = new Map<string, SessionInfo[]>()
  for (const session of byID.values()) {
    if (!session.parentID) continue
    children.set(session.parentID, [...(children.get(session.parentID) ?? []), session])
  }

  const spaces = [...byID.values()]
    .filter((session) => !session.parentID && spaceMarkOf(session))
    .toSorted((a, b) => a.time.created - b.time.created)
  const spaceIDs = new Set(spaces.map((space) => space.id))

  // Tagged sessions join the tree of their space, unless they already sit below it.
  const tagged = new Map<string, SessionInfo[]>()
  for (const session of byID.values()) {
    const spaceID = spaceIDOf(session)
    if (!spaceID || !spaceIDs.has(spaceID) || spaceIDs.has(session.id)) continue
    if (session.parentID && byID.has(session.parentID)) continue
    tagged.set(spaceID, [...(tagged.get(spaceID) ?? []), session])
  }

  const members = new Set<string>(spaceIDs)
  const trees: SpaceTree[] = spaces.map((space) => {
    const nodes: SpaceNode[] = []
    const visit = (session: SessionInfo, depth: number) => {
      if (members.has(session.id)) return
      members.add(session.id)
      nodes.push({ session, depth })
      for (const child of (children.get(session.id) ?? []).toSorted((a, b) => a.time.created - b.time.created))
        visit(child, depth + 1)
    }
    const roots = [...(children.get(space.id) ?? []), ...(tagged.get(space.id) ?? [])]
    for (const root of roots.toSorted((a, b) => a.time.created - b.time.created)) visit(root, 0)
    return { space, mark: spaceMarkOf(space)!, nodes }
  })

  // The space you last worked in comes first.
  const activity = (tree: SpaceTree) =>
    Math.max(tree.space.time.updated, ...tree.nodes.map((node) => node.session.time.updated))
  trees.sort((a, b) => activity(b) - activity(a))

  return { trees, members }
}
