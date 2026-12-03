import { ApiError } from "#domain/Session"
import { Setup } from "#domain/Setup"
import { Api } from "#services/Api"
import { Effect } from "effect"
import { Query } from "effect/ui"

export class GetSetup extends Query.Service<GetSetup>()("refinements/GetSetup", {
  success: Setup,
  error: ApiError,
  staleTime: "10 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return () => api.setup
  }))
}
