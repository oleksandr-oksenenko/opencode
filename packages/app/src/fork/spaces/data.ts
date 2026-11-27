// Fork: the spaces of every connected server, shared by every view that shows or leaves out space sessions (the
// Spaces section, the inbox, the customized sidebar, Home). One instance lives while any of them is mounted.
//
// Spaces live on the server, in session metadata, but the server can't filter by it. So on connect each server's
// open top-level sessions are read once (a space is one of them until archived), each space's tree below it too, and
// from then on live events keep that copy current. The session store fills in what it already has, fresher.
import { batch, createEffect, createMemo, createRoot, onCleanup, untrack } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { SessionInfo } from "@opencode/client/promise"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import { needsUser } from "@/session/requests/auto-approve-machine"
import { sessionMayHoldRequests } from "@/session/requests/session-request-tree"
import { sessionBusy } from "@/shell/layout/project-avatar-state"
import { spaceIDOf, spaceMarkOf, spaceTrees, type SpaceTree } from "./model"

const PAGE = 200

/** Events after which a session already in a tree is read again; its title, archive, outcome or place changed. */
const CHANGED = [
  "session.renamed",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const

/** Events after which any session is read, because it may have just joined a space. */
const JOINED = ["session.created", "session.metadata.updated"] as const

export type SpaceServer = { key: ServerConnection.Key; conn: ServerConnection.Any; ctx: ServerCtx }

/** A session's state in a space tree. `done` is a result you haven't read; `finished` one you have. */
export type SpaceStatus = "approval" | "input" | "working" | "failed" | "done" | "finished" | "idle"

export const spaceStatusNeedsYou = (status: SpaceStatus) => status === "approval" || status === "input"

async function list(ctx: ServerCtx, input: { parentID: string | null; archived?: boolean }) {
  const found: SessionInfo[] = []
  for (let cursor: string | undefined, more = true; more; ) {
    const page = await ctx.sdk.api.session.list({ ...input, limit: PAGE, ...(cursor ? { cursor } : {}) })
    found.push(...page.data)
    cursor = page.cursor.next ?? undefined
    more = page.data.length === PAGE && !!cursor
  }
  return found
}

/** Every session below `rootID`, level by level. */
async function loadTree(ctx: ServerCtx, rootID: string) {
  const found: SessionInfo[] = []
  for (let level = [rootID]; level.length > 0; ) {
    const next = (await Promise.all(level.map((parentID) => list(ctx, { parentID })))).flat()
    found.push(...next)
    level = next.map((session) => session.id)
  }
  return found
}

function createSpaces(global: ReturnType<typeof useGlobal>) {
  // Sessions known to belong to spaces, by server and ID, as last read from the server.
  const [copy, setCopy] = createStore<Record<string, Record<string, SessionInfo>>>({})

  const put = (key: string, sessions: readonly SessionInfo[]) =>
    setCopy(
      produce((state) => {
        const into = (state[key] ??= {})
        for (const session of sessions) into[session.id] = session
      }),
    )

  const servers = createMemo<SpaceServer[]>(
    () =>
      global.servers.list().flatMap((conn) => {
        const key = ServerConnection.key(conn)
        const ctx = global.serverCtx(key)
        return ctx?.sdk.connection.status() === "connected" ? [{ key, conn, ctx }] : []
      }),
    [],
    { equals: (a, b) => a.length === b.length && a.every((item, index) => item.key === b[index]?.key) },
  )

  const sessions = (server: SpaceServer) => {
    const byID = new Map<string, SessionInfo>(Object.entries(copy[server.key] ?? {}))
    // The store's records are live; they win.
    for (const session of server.ctx.data.session.list()) byID.set(session.id, session)
    return [...byID.values()]
  }

  const perServer = createMemo(() => servers().map((server) => ({ server, ...spaceTrees(sessions(server)) })))

  const membersOf = (key: string) => perServer().find((entry) => entry.server.key === key)?.members

  async function scan(server: SpaceServer) {
    const roots = (await list(server.ctx, { parentID: null, archived: false })).filter(
      (session) => spaceMarkOf(session) || spaceIDOf(session),
    )
    const below = (await Promise.all(roots.map((root) => loadTree(server.ctx, root.id)))).flat()
    batch(() => {
      setCopy(server.key, {})
      put(server.key, [...roots, ...below])
    })
    // Live events bring new requests; ones already waiting when this client connected are read once.
    const data = server.ctx.data
    const waiting = [...roots, ...below].filter((session) => sessionMayHoldRequests(data, session.id))
    await Promise.allSettled(
      waiting.flatMap((session) => [data.session.permission.sync(session.id), data.session.form.sync(session.id)]),
    )
  }

  // Reads one session again and keeps it if it is, or now is, part of a space. A session that just became a space
  // brings the sessions already below it.
  async function read(server: SpaceServer, sessionID: string) {
    const session = await server.ctx.sdk.api.session.get({ sessionID })
    const known = untrack(() => !!copy[server.key]?.[sessionID] || !!membersOf(server.key)?.has(sessionID))
    const parentKnown =
      !!session.parentID && untrack(() => !!membersOf(server.key)?.has(session.parentID!))
    const wasSpace = untrack(() => !!copy[server.key]?.[sessionID] && !!spaceMarkOf(copy[server.key]![sessionID]!))
    if (!known && !parentKnown && !spaceMarkOf(session) && !spaceIDOf(session)) return
    put(server.key, [session])
    if (spaceMarkOf(session) && !wasSpace) put(server.key, await loadTree(server.ctx, session.id))
  }

  createEffect(() => {
    for (const server of servers()) {
      const quiet = (task: Promise<unknown>) => void task.catch(() => undefined)
      quiet(scan(server))
      for (const type of JOINED)
        onCleanup(server.ctx.data.on(type, (event) => quiet(read(server, event.data.sessionID))))
      for (const type of CHANGED)
        onCleanup(
          server.ctx.data.on(type, (event) => {
            if (untrack(() => copy[server.key]?.[event.data.sessionID])) quiet(read(server, event.data.sessionID))
          }),
        )
      onCleanup(
        server.ctx.data.on("session.deleted", (event) =>
          setCopy(server.key, produce((state) => void delete state[event.data.sessionID])),
        ),
      )
    }
  })

  /** A session's own state, not its family's: a space's count adds each session once. */
  const status = (server: SpaceServer, session: SessionInfo, autoApprove: boolean): SpaceStatus => {
    const data = server.ctx.data
    const id = session.id
    if (data.session.permission.list(id)?.some((item) => needsUser(server.ctx.autoApprove.state(item.id), autoApprove)))
      return "approval"
    if (data.session.form.list(id)?.length) return "input"
    if (sessionBusy(data, id)) return "working"
    const info = data.session.get(id) ?? session
    if (info.outcome === "failed") return "failed"
    if (server.ctx.notification.session.unread(id, info)) return "done"
    return info.outcome === "succeeded" ? "finished" : "idle"
  }

  return {
    servers,
    perServer,
    entries: createMemo(() =>
      perServer().flatMap((entry) => entry.trees.map((tree) => ({ server: entry.server, tree }))),
    ),
    /** Whether a session sits in a space's tree, so the plain lists leave it out. */
    isMember: (server: string, sessionID: string) => !!membersOf(server)?.has(sessionID),
    status,
    rescan: (server: SpaceServer) => scan(server),
  }
}

export type Spaces = ReturnType<typeof createSpaces>
export type SpaceEntry = { server: SpaceServer; tree: SpaceTree }

let shared: { spaces: Spaces; users: number; dispose: () => void } | undefined

/** The shared spaces, kept alive while any caller's owner lives. */
export function useSpaces(): Spaces {
  const global = useGlobal()
  const current =
    shared ?? createRoot((dispose) => (shared = { spaces: createSpaces(global), users: 0, dispose }))
  current.users += 1
  onCleanup(() => {
    current.users -= 1
    if (current.users > 0) return
    current.dispose()
    if (shared === current) shared = undefined
  })
  return current.spaces
}
