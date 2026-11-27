// Fork: a composer pill in a child (worker) session that names its lead and opens it. Child sessions take messages
// here (see `subagents.ts`), so the pill says where the worker's results go.
import { Show } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { Icon } from "@opencode/ui/icon"
import { sessionLabel } from "@/session/title"

export function WorkerPill(props: { parent: SessionInfo | undefined; onOpen: () => void }) {
  return (
    <Show when={props.parent}>
      {(parent) => (
        <div data-component="fork-worker-pill" class="pointer-events-auto flex min-w-0 shrink">
          <button
            type="button"
            data-composer-pill
            title={`A worker of “${sessionLabel(parent())}”. Your messages go to this worker. Its lead still sees the reply, marked as an answer to you, so it won't act on it.`}
            onClick={props.onOpen}
          >
            <span data-composer-pill-icon class="flex size-4 shrink-0 items-center justify-center">
              <Icon name="arrow-left" size="small" />
            </span>
            <span dir="auto" class="min-w-0 max-w-[260px] truncate">
              Worker of {sessionLabel(parent())}
            </span>
          </button>
        </div>
      )}
    </Show>
  )
}
