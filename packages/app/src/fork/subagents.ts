// Fork: whether a child (subagent) session is read-only, as upstream has it. Off here, so a child session gets the
// composer, its lane and plugin pills, and the timeline actions of any session. Each upstream check reads this
// through `isReadOnlyChild`, so a rebase only ever touches those one-line call sites.
export const readOnlyChildSessions = false

export const isReadOnlyChild = (parentID: string | undefined) => readOnlyChildSessions && !!parentID
