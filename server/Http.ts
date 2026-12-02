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
    return handlers
      .handle("check", () => refinements.setup)
      .handle("language", ({ payload }) => refinements.chooseLanguage(payload.language))
      .handle("microphone", ({ payload, query }) => refinements.testMicrophone({ audio: payload, mime: query.mime }))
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
      .handle("startCapture", ({ params, payload }) =>
        refinements.startCapture(params.id, payload.question, payload.revision ?? false))
      .handle("importCapture", ({ params, query }) =>
        refinements.importCapture(params.id, query.capture))
      .handle("cancelCapture", ({ params }) => refinements.cancelCapture(params.id))
      .handle("note", ({ params, payload }) => refinements.note(params.id, payload.text, payload.question))
      .handle("grill", ({ params, query }) => refinements.startAgent(params.id, "grilling", query.ask ?? "next"))
      .handle("draft", ({ params }) => refinements.startAgent(params.id, "drafting"))
      .handle("saveDraft", ({ params, payload }) => refinements.saveDraft(params.id, payload))
      .handle("revise", ({ params, payload }) => refinements.revise(params.id, payload.instruction))
      .handle("reviseRecording", ({ params, payload, query }) =>
        refinements.reviseRecording(params.id, { audio: payload, mime: query.mime, durationMs: query.ms }))
      .handle("skip", ({ params }) =>
        refinements.skip(params.id, params.question))
      .handle("finishQuestion", ({ params }) =>
        refinements.finishQuestion(params.id, params.question))
      .handle("segment", ({ params, payload }) =>
        refinements.editSegment(params.id, params.segment, payload.text))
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
