import { Backlog } from "#domain/Project"
import { ApiError, SessionsTag } from "#domain/Session"
import { Api } from "#services/Api"
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"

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
