import { Backlog } from "#domain/Project"
import { ApiError, SessionsTag } from "#domain/Session"
import { Api } from "#services/Api"
import { Query } from "@effect/ui"
import { Effect, Schema } from "effect"

// Tagged with the sessions, so publishing or starting one refreshes it.
export class GetBacklog extends Query.Service<GetBacklog>()("refinements/GetBacklog", {
  args: { project: Schema.String },
  success: Backlog,
  error: ApiError,
  staleTime: "10 seconds",
  tags: [SessionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ project }) => api.backlog(project)
  }))
}
