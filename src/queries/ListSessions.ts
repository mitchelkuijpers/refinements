import { ApiError, SessionsTag, SessionSummary } from "#domain/Session"
import { Api } from "#services/Api"
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"

export class ListSessions extends Query.Service<ListSessions>()("refinements/ListSessions", {
  success: Schema.Array(SessionSummary),
  error: ApiError,
  staleTime: "5 seconds",
  tags: [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return () => api.sessions
  }))
}
