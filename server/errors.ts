// HTTP-shaped errors that server modules throw and app.ts turns into 4xx responses. They live here, not in store.ts,
// so a module that only throws them doesn't import the Store (and its tests aren't "related" to every Store change).

export class NotFoundError extends Error {
  status = 404
}

export class BadRequestError extends Error {
  status = 400
}

/** The request is fine but the thing is busy or in the way right now (e.g. agents running on a box). */
export class ConflictError extends Error {
  status = 409
}

/** The error for a refused change to a queued chat message (see Store.editQueuedChat). */
export function queuedChatError(reason: "delivered" | "deleted" | "missing", who: string): Error {
  if (reason === "missing") return new NotFoundError("No such message.")
  if (reason === "deleted") return new ConflictError("That message was deleted.")
  return new ConflictError(`That message was already delivered to ${who}, so it can't be changed.`)
}
