import { Project } from "#domain/Project"
import { ApiError } from "#domain/Session"
import { Api } from "#services/Api"
import { Query } from "@effect/ui"
import { Effect, Schema } from "effect"

export class ListProjects extends Query.Service<ListProjects>()("refinements/ListProjects", {
  args: { search: Schema.String },
  success: Schema.Array(Project),
  error: ApiError,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ search }) => api.projects(search)
  }))
}
