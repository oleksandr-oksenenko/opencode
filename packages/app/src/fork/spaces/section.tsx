// Fork: the Spaces section at the top of the sidebar. Every space on every connected server, each with its tree of
// agent sessions (any project, any depth). The plain lists below leave those sessions out (`useSpaces().isMember`).
// Inside the inbox it scrolls with the inbox's own list; in the other layouts it sits above theirs.
import { Schema } from "effect"
import { createMemo, createSignal, For, Index, Show } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { ActivityRing } from "@opencode/ui/activity-ring"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Menu } from "@opencode/ui/menu"
import { displayName } from "@opencode/ui/project-avatar"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import type { Project } from "@/runtime/server/types"
import { createSessionRenamer } from "@/session/commands/rename-session"
import { SessionReadMenuItem } from "@/session/session-read-menu-item"
import { sessionLabel } from "@/session/title"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import { useLayout } from "@/shell/state/layout"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import { RenameDialog } from "@/shell/titlebar/project-session-row"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { spaceStatusNeedsYou, useSpaces, type SpaceEntry, type SpaceServer, type SpaceStatus } from "./data"
import { spaceMarkOf, spaceName, withSpaceMark, type SpaceMark, type SpaceNode } from "./model"

const Collapsed = Persistence.record(Schema.Boolean)

/** Indent of each tree level, and where the first level's status glyph starts. */
const STEP = 14
const START = 14

const failed = (cause: unknown) =>
  showToast({ title: "Request failed", description: errorMessage(cause, "Request failed") })

/**
 * Marks, edits or unmarks a space. The server replaces metadata whole, so this reads the session right before writing
 * to keep what others (the orchestrator's task state) wrote since it was listed. A name also becomes the session's
 * title, so tabs, breadcrumbs and Home call the space the same.
 */
async function writeSpace(ctx: ServerCtx, sessionID: string, mark: SpaceMark | undefined) {
  const fresh = await ctx.sdk.api.session.get({ sessionID })
  const name = mark?.name?.trim()
  await ctx.sdk.api.session.update({
    sessionID,
    metadata: withSpaceMark(fresh, mark),
    ...(name && name !== fresh.title ? { title: name } : {}),
  })
}

/** The row menu item that turns a top-level session into a space, or a space back into a session. */
export function SpaceMenuItem(props: { server: string; session: SessionInfo }) {
  const global = useGlobal()
  const ctx = () => global.serverCtx(props.server as ServerConnection.Key)
  const mark = () => spaceMarkOf(props.session)
  const toggle = () => {
    const current = ctx()
    if (!current) return
    void writeSpace(current, props.session.id, mark() ? undefined : { name: props.session.title }).catch(failed)
  }
  return (
    <Show when={!props.session.parentID}>
      <Menu.Item disabled={!ctx()} onSelect={toggle}>
        {mark() ? "Turn back into a session" : "Make this a space"}
      </Menu.Item>
    </Show>
  )
}

function StatusGlyph(props: { status: SpaceStatus }) {
  const label: Record<SpaceStatus, string> = {
    approval: "Needs your approval",
    input: "Needs your answer",
    working: "Working",
    failed: "Failed",
    done: "Finished, not read yet",
    finished: "Finished",
    idle: "Idle",
  }
  return (
    <span class="flex size-4 shrink-0 items-center justify-center" title={label[props.status]}>
      <span class="sr-only">{label[props.status]}</span>
      <Show
        when={props.status === "working"}
        fallback={
          <Show
            when={props.status === "finished"}
            fallback={
              <span
                aria-hidden="true"
                class="shrink-0 rounded-full"
                classList={{
                  "size-[7px] bg-v2-state-fg-warning": spaceStatusNeedsYou(props.status),
                  "size-[7px] bg-v2-state-fg-danger": props.status === "failed",
                  "size-[7px] bg-v2-background-bg-accent": props.status === "done",
                  "size-[5px] border border-v2-icon-icon-faint": props.status === "idle",
                }}
              />
            }
          >
            <Icon name="check" size="small" class="text-v2-icon-icon-faint" />
          </Show>
        }
      >
        <ActivityRing width={12} height={12} class="text-v2-icon-icon-muted" />
      </Show>
    </span>
  )
}

/** A name and a goal; with `projects`, also the project a new space's lead runs in. */
function SpaceDialog(props: {
  title: string
  submit: string
  mark?: SpaceMark
  projects?: Project[]
  project?: Project
  onSubmit: (mark: SpaceMark, project: Project | undefined) => Promise<void>
}) {
  const dialog = useDialog()
  const [name, setName] = createSignal(props.mark?.name ?? "")
  const [goal, setGoal] = createSignal(props.mark?.goal ?? "")
  const [project, setProject] = createSignal(props.project ?? props.projects?.[0])
  const [saving, setSaving] = createSignal(false)
  const ready = () => !!name().trim() && (!props.projects || !!project()) && !saving()

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (!ready()) return
    setSaving(true)
    const mark = { name: name().trim(), ...(goal().trim() ? { goal: goal().trim() } : {}) }
    props
      .onSubmit(mark, project())
      .then(() => dialog.close())
      .catch(failed)
      .finally(() => setSaving(false))
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={props.title} />
      </DialogHeader>
      <form class="contents" onSubmit={submit}>
        <DialogBody class="flex flex-col gap-3 px-4">
          <label class="flex flex-col gap-1.5 text-[12px] text-v2-text-text-muted">
            Name
            <TextInput
              appearance="large"
              class="!w-full self-stretch"
              value={name()}
              autofocus
              autocomplete="off"
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <label class="flex flex-col gap-1.5 text-[12px] text-v2-text-text-muted">
            Goal
            <TextInput
              appearance="large"
              class="!w-full self-stretch"
              placeholder="One line on what this space is for"
              value={goal()}
              autocomplete="off"
              onInput={(event) => setGoal(event.currentTarget.value)}
            />
          </label>
          <Show when={props.projects}>
            {(projects) => (
              <div class="flex items-center justify-between gap-3 text-[12px] text-v2-text-text-muted">
                Lead runs in
                <Select
                  options={projects()}
                  current={project()}
                  value={(item) => item.id}
                  label={(item) => displayName(item)}
                  placement="bottom-end"
                  gutter={6}
                  onSelect={(item) => item && setProject(item)}
                />
              </div>
            )}
          </Show>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={saving()} onClick={() => dialog.close()}>
            Cancel
          </Button>
          <Button type="submit" variant={saving() ? "loading" : "contrast"} disabled={!ready()}>
            <Show when={saving()}>
              <Loader class="size-3.5 shrink-0" />
            </Show>
            {props.submit}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

function ArchiveSpaceDialog(props: { name: string; count: number; onConfirm: () => void }) {
  const dialog = useDialog()
  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title="Archive space"
          description={`Archive “${props.name}” and ${props.count === 1 ? "its session" : `its ${props.count} sessions`}? Archived sessions stay in the inbox's Archived list.`}
        />
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" autofocus onClick={() => dialog.close()}>
          Cancel
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            dialog.close()
            props.onConfirm()
          }}
        >
          Archive
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export function SpacesSection(props: { placement: "inbox" | "sidebar" }) {
  const spaces = useSpaces()
  const settings = useSettings()
  const layout = useLayout()
  const dialog = useDialog()
  const actions = createProjectSessionActions()
  const rename = createSessionRenamer()
  const [collapsed, setCollapsed] = persisted(Persist.global("fork.spaces.collapsed"), Collapsed, {})

  // The inbox shows the section inside its own scrolling list; the other layouts get it above theirs.
  const shown = () => props.placement === "inbox" || settings.appearance.tabLayout() !== "inbox"

  const autoApprove = (server: SpaceServer, session: SessionInfo) =>
    settings.permissions.autoApproves(projectSettingsKey(server.ctx.sdk.scope, session.projectID))

  const status = (server: SpaceServer, session: SessionInfo) =>
    spaces.status(server, session, autoApprove(server, session))

  const active = (server: SpaceServer, session: SessionInfo) => {
    const route = layout.route()
    return route.type === "session" && route.server === server.key && route.sessionId === session.id
  }

  const open = (server: SpaceServer, session: SessionInfo) => {
    const project = server.ctx.projects.forSession(session)
    actions.openProjectSession(server.conn, project?.worktree ?? session.location.directory, session, { preview: true })
  }

  // Where a new space's lead runs: the project of the session you're in, else the last one you used.
  const newSpace = () => {
    const route = layout.route()
    const server =
      spaces.servers().find((item) => route.type === "session" && item.key === route.server) ?? spaces.servers()[0]
    if (!server) return
    const here =
      route.type === "session" ? server.ctx.data.session.get(route.sessionId) : undefined
    const projects = server.ctx.projects.used()
    dialog.show(() => (
      <SpaceDialog
        title="New space"
        submit="Create"
        projects={projects.length ? projects : server.ctx.projects.list()}
        project={(here && server.ctx.projects.forSession(here)) ?? server.ctx.projects.last()}
        onSubmit={async (mark, project) => {
          const session = await server.ctx.sdk.api.session.create({
            location: { directory: project!.worktree },
            title: mark.name,
            metadata: withSpaceMark({ metadata: {} } as SessionInfo, mark),
          })
          open(server, session)
        }}
      />
    ))
  }

  const editSpace = (entry: SpaceEntry) =>
    dialog.show(() => (
      <SpaceDialog
        title="Edit space"
        submit="Save"
        mark={{ name: spaceName(entry.tree), goal: entry.tree.mark.goal }}
        onSubmit={(mark) => writeSpace(entry.server.ctx, entry.tree.space.id, mark)}
      />
    ))

  const archiveSpace = (entry: SpaceEntry) => {
    const sessions = [entry.tree.space, ...entry.tree.nodes.map((node) => node.session)]
    dialog.show(() => (
      <ArchiveSpaceDialog
        name={spaceName(entry.tree)}
        count={entry.tree.nodes.length}
        onConfirm={() =>
          void Promise.allSettled(
            sessions.map((session) =>
              entry.server.ctx.sdk.api.session.update({ sessionID: session.id, archived: true }).then(() =>
                notifySessionTabsRemoved({
                  server: entry.server.key,
                  directory: session.location.directory,
                  sessionIDs: [session.id],
                }),
              ),
            ),
          ).then((results) => {
            const failures = results.filter((result) => result.status === "rejected")
            if (failures.length)
              showToast({
                title: "Some sessions were not archived",
                description: `${failures.length} of ${sessions.length} failed. Try again from the space's menu.`,
              })
          })
        }
      />
    ))
  }

  const key = (entry: SpaceEntry) => `${entry.server.key}\u0000${entry.tree.space.id}`
  const sectionOpen = () => !collapsed["\u0000section"]

  return (
    <Show when={shown()}>
      <div data-component="fork-spaces" role="group" aria-labelledby="fork-spaces-label" class="flex shrink-0 flex-col gap-2 pb-2.5">
        <div class="group/spaces flex h-6 shrink-0 items-center pe-1">
          <button
            id="fork-spaces-label"
            type="button"
            aria-expanded={sectionOpen()}
            class="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-[6px] px-2 text-start text-[13px] leading-4 font-medium text-v2-text-text-muted hover:text-v2-text-text-base focus-visible:-outline-offset-2"
            onClick={() => setCollapsed("\u0000section", sectionOpen())}
          >
            <span class="min-w-0 truncate">Spaces</span>
            <Icon
              name="fill-triangle-down"
              class="shrink-0 transition-transform"
              classList={{ "-rotate-90 rtl:rotate-90": !sectionOpen() }}
            />
          </button>
          <button
            type="button"
            aria-label="New space"
            title="New space"
            disabled={spaces.servers().length === 0}
            class="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-v2-icon-icon-muted opacity-0 hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:opacity-100 group-hover/spaces:opacity-100"
            classList={{ "opacity-100": spaces.entries().length === 0 }}
            onClick={newSpace}
          >
            <Icon name="plus" size="small" />
          </button>
        </div>
        <Show when={sectionOpen()}>
          <div class="flex flex-col gap-1">
            <For each={spaces.entries()}>
              {(entry) => {
                const isCollapsed = () => !!collapsed[key(entry)]
                const sessions = () => [entry.tree.space, ...entry.tree.nodes.map((node) => node.session)]
                const statuses = createMemo(() =>
                  sessions().map((session) => ({ session, status: status(entry.server, session) })),
                )
                const waiting = () => statuses().filter((item) => spaceStatusNeedsYou(item.status))
                const running = () => statuses().filter((item) => item.status === "working").length
                const project = () => entry.server.ctx.projects.forSession(entry.tree.space)
                const spaceActive = () => active(entry.server, entry.tree.space)

                return (
                  <div class="flex flex-col">
                    <Menu.Context modal={false}>
                      <Menu.Context.Trigger
                        as="div"
                        data-state={spaceActive() ? "active" : undefined}
                        class="group/space flex w-full shrink-0 flex-col gap-1 rounded-[6px] p-2 hover:bg-v2-overlay-simple-overlay-hover data-[state=active]:bg-v2-overlay-simple-overlay-pressed"
                      >
                        <span class="flex h-4 w-full min-w-0 items-center gap-2">
                          <button
                            type="button"
                            aria-label={isCollapsed() ? "Show the space's sessions" : "Hide the space's sessions"}
                            aria-expanded={!isCollapsed()}
                            class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-v2-overlay-simple-overlay-pressed text-[10px] font-semibold uppercase text-v2-text-text-base"
                            onClick={() => setCollapsed(key(entry), !isCollapsed())}
                          >
                            <span class="group-hover/space:hidden">{spaceName(entry.tree).slice(0, 1)}</span>
                            <Icon
                              name="fill-triangle-down"
                              class="hidden shrink-0 text-v2-icon-icon-muted transition-transform group-hover/space:block"
                              classList={{ "-rotate-90 rtl:rotate-90": isCollapsed() }}
                            />
                          </button>
                          <button
                            type="button"
                            aria-current={spaceActive() ? "page" : undefined}
                            class="min-w-0 flex-1 truncate text-start text-[13px] leading-4 font-medium tracking-[-0.04px] text-v2-text-text-base focus-visible:-outline-offset-2"
                            dir="auto"
                            onClick={() => open(entry.server, entry.tree.space)}
                          >
                            {spaceName(entry.tree)}
                          </button>
                          <Show
                            when={waiting().length > 0}
                            fallback={
                              <Show when={running() > 0}>
                                <span class="flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-v2-text-text-faint" title={`${running()} working`}>
                                  <ActivityRing width={12} height={12} class="text-v2-icon-icon-muted" />
                                  {running()}
                                </span>
                              </Show>
                            }
                          >
                            <button
                              type="button"
                              title="Needs you: open the first session waiting"
                              class="flex shrink-0 items-center gap-1 rounded-full px-1.5 text-[12px] font-medium tabular-nums text-v2-state-fg-warning hover:bg-v2-overlay-simple-overlay-hover"
                              onClick={() => open(entry.server, waiting()[0]!.session)}
                            >
                              <span class="size-[7px] rounded-full bg-v2-state-fg-warning" />
                              {waiting().length}
                            </button>
                          </Show>
                        </span>
                        <Show
                          when={entry.tree.mark.goal}
                          fallback={
                            <span class="ps-6 text-[12px] leading-4 text-v2-text-text-faint">
                              {displayName(project() ?? { worktree: entry.tree.space.location.directory })}
                            </span>
                          }
                        >
                          {(goal) => (
                            <span
                              class="line-clamp-2 ps-6 text-[12px] leading-4 text-v2-text-text-muted"
                              title={goal()}
                              dir="auto"
                            >
                              {goal()}
                            </span>
                          )}
                        </Show>
                      </Menu.Context.Trigger>
                      <Menu.Context.Portal>
                        <Menu.Context.Content>
                          <Menu.Item onSelect={() => editSpace(entry)}>Edit space…</Menu.Item>
                          <SessionReadMenuItem server={entry.server.key} session={entry.tree.space} />
                          <Menu.Separator />
                          <Menu.Item
                            onSelect={() => void writeSpace(entry.server.ctx, entry.tree.space.id, undefined).catch(failed)}
                          >
                            Turn back into a session
                          </Menu.Item>
                          <Menu.Item onSelect={() => archiveSpace(entry)}>Archive space…</Menu.Item>
                        </Menu.Context.Content>
                      </Menu.Context.Portal>
                    </Menu.Context>
                    <Show when={!isCollapsed() && entry.tree.nodes.length > 0}>
                      <div role="group" aria-label={`${spaceName(entry.tree)} sessions`} class="flex flex-col">
                        <Index each={entry.tree.nodes}>
                          {(node, index) => (
                            <SpaceNodeRow
                              server={entry.server}
                              node={node()}
                              next={entry.tree.nodes[index + 1]}
                              status={statuses()[index + 1]?.status ?? "idle"}
                              spaceProject={project()?.id}
                              active={active(entry.server, node().session)}
                              onOpen={() => open(entry.server, node().session)}
                              onRename={(title) => rename(entry.server.key, node().session, title)}
                              onArchive={() =>
                                void entry.server.ctx.sdk.api.session
                                  .update({ sessionID: node().session.id, archived: true })
                                  .catch(failed)
                              }
                            />
                          )}
                        </Index>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}

function SpaceNodeRow(props: {
  server: SpaceServer
  node: SpaceNode
  /** The row below, to end this row's guide where its branch ends. */
  next: SpaceNode | undefined
  status: SpaceStatus
  spaceProject: string | undefined
  active: boolean
  onOpen: () => void
  onRename: (title: string) => Promise<void>
  onArchive: () => void
}) {
  const dialog = useDialog()
  const depth = () => props.node.depth
  const elsewhere = () => {
    const project = props.server.ctx.projects.forSession(props.node.session)
    return project && project.id !== props.spaceProject ? displayName(project) : undefined
  }

  return (
    <Menu.Context modal={false}>
      <Menu.Context.Trigger
        as="button"
        type="button"
        aria-current={props.active ? "page" : undefined}
        data-state={props.active ? "active" : undefined}
        title={sessionLabel(props.node.session)}
        class="relative flex h-7 w-full shrink-0 items-center gap-2 rounded-[6px] pe-2 text-start text-[13px] leading-4 hover:bg-v2-overlay-simple-overlay-hover focus-visible:-outline-offset-2 data-[state=active]:bg-v2-overlay-simple-overlay-pressed"
        classList={{
          "text-v2-text-text-base": props.active || spaceStatusNeedsYou(props.status) || props.status === "done",
          "text-v2-text-text-muted": !props.active && !spaceStatusNeedsYou(props.status) && props.status !== "done",
        }}
        style={{ "padding-inline-start": `${START + depth() * STEP}px` }}
        onClick={props.onOpen}
      >
        {/* Guides: one line under each ancestor's status glyph; the last child's line stops at its middle. */}
        <Index each={Array.from({ length: depth() })}>
          {(_, level) => (
            <span
              aria-hidden="true"
              class="pointer-events-none absolute top-0 w-px bg-v2-border-border-muted"
              classList={{
                "h-full": level < depth() - 1 || (props.next?.depth ?? -1) >= depth(),
                "h-1/2": level === depth() - 1 && (props.next?.depth ?? -1) < depth(),
              }}
              style={{ "inset-inline-start": `${START + level * STEP + 7.5}px` }}
            />
          )}
        </Index>
        <StatusGlyph status={props.status} />
        <span class="min-w-0 flex-1 truncate" dir="auto">
          {sessionLabel(props.node.session)}
        </span>
        <Show when={elsewhere()}>
          {(name) => (
            <span class="max-w-[40%] shrink-0 truncate text-[11px] text-v2-text-text-faint" title={`Runs in ${name()}`}>
              {name()}
            </span>
          )}
        </Show>
      </Menu.Context.Trigger>
      <Menu.Context.Portal>
        <Menu.Context.Content>
          <Menu.Item
            onSelect={() =>
              dialog.show(() => <RenameDialog title={sessionLabel(props.node.session)} onRename={props.onRename} />)
            }
          >
            Rename…
          </Menu.Item>
          <SessionReadMenuItem server={props.server.key} session={props.node.session} />
          <Menu.Separator />
          <Menu.Item onSelect={props.onArchive}>Archive</Menu.Item>
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}
