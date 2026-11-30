import { ApiError, Config } from "#domain/Session"
import { Api } from "#services/Api"
import { Query } from "@effect/ui"
import { Effect } from "effect"

export class GetConfig extends Query.Service<GetConfig>()("refinements/GetConfig", {
  success: Config,
  error: ApiError,
  staleTime: "10 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return () => api.config
  }))
}
