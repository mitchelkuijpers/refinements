import { ApiError } from "#domain/Session"
import { Setup } from "#domain/Setup"
import { Api } from "#services/Api"
import { Query } from "@effect/ui"
import { Effect } from "effect"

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
