import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer, Scope } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { RefinementsApi } from "../src/domain/Api.ts"
import { Refinements } from "./Refinements.ts"

const SystemLive = HttpApiBuilder.group(RefinementsApi, "system", (handlers) =>
  Effect.gen(function*() {
    const refinements = yield* Refinements
    return handlers
      .handle("config", () => refinements.config)
      .handle("projects", ({ query }) => refinements.projects(query.search))
      .handle("backlog", ({ query }) => refinements.backlog(query.project))
      .handle("triage", ({ payload }) => refinements.triage(payload.project, payload.language))
  }))

const SetupLive = HttpApiBuilder.group(RefinementsApi, "setup", (handlers) =>
  Effect.gen(function*() {
    const refinements = yield* Refinements
    const placeholder = Effect.map(refinements.config, (config) => ({
      demo: false,
      settingsFile: ".env",
      tracker: {
        provider: config.provider,
        host: "",
        signedIn: config.trackerConfigured,
        chosenBy: "nothing" as const,
        chosenDetail: "",
        ignoredCheckout: null,
        logins: []
      },
      claude: { ready: config.claudeReady, detail: "" },
      transcriber: {
        engine: config.transcriber.engine,
        state: config.transcriber.available ? "ready" as const : "not-answering" as const,
        detail: config.transcriber.detail
      },
      language: config.language
    }))
    return handlers
      .handle("check", () => placeholder)
      .handle("language", () => placeholder)
      .handle("microphone", () => Effect.succeed({ text: "" }))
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
      .handle("startCapture", ({ params, payload }) => refinements.startCapture(params.id, payload.question))
      .handle("importCapture", ({ params }) => refinements.importCapture(params.id))
      .handle("cancelCapture", ({ params }) => refinements.cancelCapture(params.id))
      .handle("note", ({ params, payload }) => refinements.note(params.id, payload.text, payload.question))
      .handle("grill", ({ params }) => refinements.startAgent(params.id, "grilling"))
      .handle("draft", ({ params }) => refinements.startAgent(params.id, "drafting"))
      .handle("saveDraft", ({ params, payload }) => refinements.saveDraft(params.id, payload))
      .handle("skip", ({ params }) => refinements.skip(params.id, params.question))
      .handle("decision", ({ params, payload }) => refinements.updateDecision(params.id, params.decision, payload))
      .handle("language", ({ params, payload }) => refinements.setLanguage(params.id, payload.language))
      .handle("publish", ({ params }) => refinements.publish(params.id))
  }))

export const ApiRoutes = HttpApiBuilder.layer(RefinementsApi).pipe(
  Layer.provide([SystemLive, SetupLive, SessionsLive]),
  Layer.provide(Refinements.layer),
  Layer.provide(FetchHttpClient.layer)
)

export const makeNodeHandler = Effect.gen(function*() {
  const scope = yield* Scope.Scope
  const app = yield* HttpRouter.toHttpEffect(ApiRoutes)
  return yield* NodeHttpServer.makeHandler(app, { scope })
}).pipe(Effect.provide(NodeHttpServer.layerHttpServices))
