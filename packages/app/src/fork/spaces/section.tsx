// Fork: the Spaces section at the top of the sidebar. Every space on every connected server, each with its tree of
// agent sessions (any project, any depth); the plain session list below leaves them out (see `spaceMembers`).
import { Schema } from "effect"
import { createMemo, For, Show } from "solid-js"
import { useQueries } from "@tanstack/solid-query"
import type { SessionInfo } from "@opencode/client/promise"
import { Icon } from "@opencode/ui/icon"
import { Menu } from "@opencode/ui/menu"
import { homeSessionsQuery } from "@/home/sessions/queries"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { sessionStatus } from "@/shell/layout/project-avatar-state"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import type { Tab } from "@/shell/tabs/tabs"
import { ProjectSessionRow } from "@/shell/titlebar/project-session-row"
import { spaceMarkOf, spaceName, spaceTrees, withSpaceMark, type SpaceTree } from "./model"

const Collapsed = Persistence.record(Schema.Boolean)

/** How often space trees are fetched again; live updates come through the session store in between. */
const TREE_REFRESH_MS = 20_000

type Server = { key: ServerConnection.Key; conn: ServerConnection.Any; ctx: ServerCtx }

function useConnectedServers() {
  const global = useGlobal()
  return createMemo<Server[]>(() =>
    global.servers.list().flatMap((conn) => {
      const key = ServerConnection.key(conn)
      const ctx = global.serverCtx(key)
      return ctx?.sdk.connection.status() === "connected" ? [{ key, conn, ctx }] : []
    }),
  )
}

/** All sessions below `rootID`, fetched level by level, so a space's tree is complete even for unopened sessions. */
async function loadTree(ctx: ServerCtx, rootID: string, signal: AbortSignal) {
  const found: SessionInfo[] = []
  for (let level = [rootID]; level.length > 0; ) {
    const pages = await Promise.all(
      level.map((parentID) => ctx.sdk.api.session.list({ parentID, limit: 200 }, { signal })),
    )
    const next = pages.flatMap((page) => page.data)
    found.push(...next)
    level = next.map((session) => session.id)
  }
  return found
}

/**
 * The spaces of every connected server. `members(server)` holds the IDs the plain list leaves out. Fetches each
 * space's tree and remembers its sessions in the server's store, so their status stays live.
 */
export function useSpaces() {
  const servers = useConnectedServers()

  const indexes = useQueries(() => ({
    queries: servers().map((server) => homeSessionsQuery(server.conn, server.ctx)),
  }))

  const known = (server: Server, index: number) => {
    const byID = new Map<string, SessionInfo>()
    for (const session of indexes[index]?.data?.() ?? []) byID.set(session.id, session)
    for (const session of server.ctx.data.session.list()) byID.set(session.id, session)
    return [...byID.values()]
  }

  // Roots whose trees are fetched: every space, and every session tagged into one from elsewhere.
  const roots = createMemo(() =>
    servers().flatMap((server, index) =>
      spaceTrees(known(server, index)).trees.flatMap((tree) => [
        { server, id: tree.space.id },
        ...tree.nodes.filter((node) => node.depth === 0 && !node.session.parentID).map((node) => ({ server, id: node.session.id })),
      ]),
    ),
  )

  useQueries(() => ({
    queries: roots().map((root) => ({
      queryKey: ["fork-space-tree", root.server.key, root.id] as const,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const sessions = await loadTree(root.server.ctx, root.id, signal)
        for (const session of sessions) root.server.ctx.data.session.remember(session)
        return sessions.length
      },
      refetchInterval: TREE_REFRESH_MS,
      retry: false,
    })),
  }))

  const perServer = createMemo(() =>
    servers().map((server, index) => ({ server, ...spaceTrees(known(server, index)) })),
  )

  return {
    perServer,
    members: (server: string) => perServer().find((entry) => entry.server.key === server)?.members,
  }
}

/** Marks or unmarks a session as a space, keeping the rest of its metadata. */
async function setSpace(ctx: ServerCtx, session: SessionInfo, on: boolean) {
  const metadata = withSpaceMark(session, on ? (spaceMarkOf(session) ?? {}) : undefined)
  await ctx.sdk.api.session.update({ sessionID: session.id, metadata })
}

/** The row menu item that turns a top-level session into a space, or a space back into a session. */
export function SpaceMenuItem(props: { server: string; session: SessionInfo }) {
  const global = useGlobal()
  const ctx = () => global.serverCtx(props.server as ServerConnection.Key)
  const isSpace = () => !!spaceMarkOf(props.session)
  return (
    <Show when={!props.session.parentID}>
      <Menu.Item disabled={!ctx()} onSelect={() => void setSpace(ctx()!, props.session, !isSpace())}>
        {isSpace() ? "Turn back into a session" : "Make this a space"}
      </Menu.Item>
    </Show>
  )
}

export function SpacesSection(props: { spaces?: ReturnType<typeof useSpaces>; currentTab: Tab | undefined }) {
  const spaces = props.spaces ?? useSpaces()
  const settings = useSettings()
  const actions = createProjectSessionActions()
  const [collapsed, setCollapsed] = persisted(Persist.global("fork.spaces.collapsed"), Collapsed, {})

  const entries = createMemo(() =>
    spaces.perServer().flatMap((entry) => entry.trees.map((tree) => ({ server: entry.server, tree }))),
  )

  const status = (server: Server, session: SessionInfo) =>
    sessionStatus(server.ctx, session.id, {
      root: !session.parentID,
      autoApprove: settings.permissions.autoApproves(projectSettingsKey(server.ctx.sdk.scope, session.projectID)),
      snapshot: session,
    })

  const active = (server: Server, session: SessionInfo) => {
    const tab = props.currentTab
    return tab?.type === "session" && tab.server === server.key && tab.sessionId === session.id
  }

  const open = (server: Server, session: SessionInfo) => {
    const project = server.ctx.projects.forSession(session)
    actions.openProjectSession(server.conn, project?.worktree ?? session.location.directory, session, { preview: true })
  }

  const key = (server: Server, tree: SpaceTree) => `${server.key}\u0000${tree.space.id}`

  return (
    <Show when={entries().length > 0}>
      <div data-component="fork-spaces" class="flex max-h-[55%] shrink-0 flex-col overflow-y-auto pb-2">
        <div class="flex h-7 shrink-0 items-center ps-2 pe-1">
          <span class="min-w-0 flex-1 truncate text-[13px] leading-[var(--line-height-compact)] font-medium text-v2-text-text-muted">
            Spaces
          </span>
        </div>
        <For each={entries()}>
          {(entry) => {
            const id = () => key(entry.server, entry.tree)
            const isCollapsed = () => !!collapsed[id()]
            const needsYou = () =>
              [entry.tree.space, ...entry.tree.nodes.map((node) => node.session)].filter(
                (session) => status(entry.server, session) === "input",
              ).length
            const running = () =>
              entry.tree.nodes.filter((node) => status(entry.server, node.session) === "running").length
            return (
              <div class="flex flex-col">
                <div
                  class="group/space relative flex h-7 min-w-0 shrink-0 items-center rounded-[6px] pe-1 hover:bg-v2-overlay-simple-overlay-hover"
                  classList={{ "bg-v2-overlay-simple-overlay-hover": active(entry.server, entry.tree.space) }}
                >
                  <button
                    type="button"
                    class="flex size-5 shrink-0 items-center justify-center text-v2-icon-icon-muted"
                    aria-label={isCollapsed() ? "Expand space" : "Collapse space"}
                    aria-expanded={!isCollapsed()}
                    onClick={() => setCollapsed(id(), !isCollapsed())}
                  >
                    <Icon name={isCollapsed() ? "chevron-right" : "chevron-down"} />
                  </button>
                  <button
                    type="button"
                    class="flex h-full min-w-0 flex-1 cursor-default items-center gap-2 rounded-[6px] bg-transparent pe-2 text-start text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-base [font-weight:500] focus-visible:outline-none"
                    onClick={() => open(entry.server, entry.tree.space)}
                  >
                    <span class="min-w-0 flex-1 truncate" dir="auto">
                      {spaceName(entry.tree)}
                    </span>
                  </button>
                  <Show
                    when={needsYou() > 0}
                    fallback={
                      <Show when={isCollapsed() && running() > 0}>
                        <span class="pe-1 text-[11px] text-v2-text-text-faint">{running()} running</span>
                      </Show>
                    }
                  >
                    <span class="flex items-center gap-1 pe-1 text-[11px] font-medium text-v2-state-fg-warning" title="Needs you">
                      <span class="size-1.5 rounded-full bg-v2-state-fg-warning" />
                      {needsYou()}
                    </span>
                  </Show>
                </div>
                <Show when={!isCollapsed()}>
                  <Show when={entry.tree.mark.goal}>
                    {(goal) => (
                      <div class="truncate ps-7 pe-2 pb-1 text-[11.5px] text-v2-text-text-faint" title={goal()}>
                        {goal()}
                      </div>
                    )}
                  </Show>
                  <For each={entry.tree.nodes}>
                    {(node) => (
                      <ProjectSessionRow
                        server={entry.server.key}
                        session={node.session}
                        openTab={false}
                        active={active(entry.server, node.session)}
                        depth={node.depth + 1}
                        onOpen={() => open(entry.server, node.session)}
                      />
                    )}
                  </For>
                </Show>
              </div>
            )
          }}
        </For>
      </div>
    </Show>
  )
}
