import { ApiError, isBusy, Session, SessionsTag } from "#domain/Session"
import { Api } from "#services/Api"
import { Query } from "@effect/ui"
import { AsyncResult } from "effect/reactivity"
import { Effect, Schema } from "effect"

// While the agent explores the code, the session polls so its live activity
// ("Reading src/orders/cancel.ts") and then its questions show up on their own.
export class GetSession extends Query.Service<GetSession>()("refinements/GetSession", {
  args: { id: Schema.String },
  success: Session,
  error: ApiError,
  staleTime: "2 seconds",
  tags: [SessionsTag],
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) && isBusy(result.value.agent) ? "1 second" : undefined
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ id }) => api.session(id)
  }))
}
