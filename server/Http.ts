import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer, Scope } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { RefinementsApi } from "../src/domain/Api.ts"
import { Refinements } from "./Refinements.ts"

// The JSON API from src/domain/Api.ts, implemented by the Refinements
// service. Sessions go out encoded as `Session`, which leaves the agent's
// bookkeeping (agentSessionId, agentCursor) on the server.

const SystemLive = HttpApiBuilder.group(RefinementsApi, "system", (handlers) =>
  Effect.gen(function*() {
    const refinements = yield* Refinements
    return handlers
      .handle("config", () => refinements.config)
      .handle("projects", ({ query }) => refinements.projects(query.search))
      .handle("backlog", ({ query }) => refinements.backlog(query.project))
      .handle("triage", ({ payload }) => refinements.triage(payload.project, payload.language))
  }))

const SessionsLive = HttpApiBuilder.group(RefinementsApi, "sessions", (handlers) =>
  Effect.gen(function*() {
    const refinements = yield* Refinements
    return handlers
      .handle("list", () => refinements.sessions)
      .handle("create", ({ payload }) => refinements.create(payload))
      .handle("get", ({ params }) => refinements.session(params.id))
      .handle("record", ({ params, payload, query }) =>
        refinements.record(params.id, {
          audio: payload,
          mime: query.mime,
          durationMs: query.ms,
          questionId: query.question ?? null
        }))
      .handle("note", ({ params, payload }) => refinements.note(params.id, payload.text, payload.question))
      .handle("grill", ({ params }) => refinements.startAgent(params.id, "grilling"))
      .handle("draft", ({ params }) => refinements.startAgent(params.id, "drafting"))
      .handle("saveDraft", ({ params, payload }) => refinements.saveDraft(params.id, payload))
      .handle("skip", ({ params }) => refinements.skip(params.id, params.question))
      .handle("language", ({ params, payload }) => refinements.setLanguage(params.id, payload.language))
      .handle("publish", ({ params }) => refinements.publish(params.id))
  }))

// The API's routes, with everything they need except the HTTP server.
export const ApiRoutes = HttpApiBuilder.layer(RefinementsApi).pipe(
  Layer.provide([SystemLive, SessionsLive]),
  Layer.provide(Refinements.layer),
  Layer.provide(FetchHttpClient.layer)
)

// For `pnpm dev`: the same API as a Node request handler that Vite mounts on
// its own server (see vite.config.ts), so the app stays one process and one
// port. Built once per module load; Vite reloads the module when server/
// changes.
export const makeNodeHandler = Effect.gen(function*() {
  const scope = yield* Scope.Scope
  const app = yield* HttpRouter.toHttpEffect(ApiRoutes)
  return yield* NodeHttpServer.makeHandler(app, { scope })
}).pipe(Effect.provide(NodeHttpServer.layerHttpServices))
