import { RefinementsApi, ServerError } from "#domain/Api"
import type { Backlog, Project, Triage } from "#domain/Project"
import {
  ApiError,
  type Config,
  type DecisionStatus,
  type GrillAsk,
  type Language,
  type Session,
  type SessionSummary
} from "#domain/Session"
import type { MicrophoneTest, Setup } from "#domain/Setup"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpApiClient } from "effect/http-api"

export class Api extends Context.Service<Api, {
  readonly config: Effect.Effect<Config, ApiError>
  readonly sessions: Effect.Effect<ReadonlyArray<SessionSummary>, ApiError>
  readonly setup: Effect.Effect<Setup, ApiError>
  chooseLanguage(language: Language): Effect.Effect<Setup, ApiError>
  testMicrophone(audio: Blob): Effect.Effect<MicrophoneTest, ApiError>
  projects(search: string): Effect.Effect<ReadonlyArray<Project>, ApiError>
  backlog(project: string): Effect.Effect<Backlog, ApiError>
  triage(project: string, language: Language): Effect.Effect<Triage, ApiError>
  session(id: string): Effect.Effect<Session, ApiError>
  createSession(input: { issue: string; repoPath: string; language: Language }): Effect.Effect<Session, ApiError>
  uploadRecording(
    id: string,
    audio: Blob,
    durationMs: number,
    questionId: string | null
  ): Effect.Effect<Session, ApiError>
  startCapture(id: string, questionId: string | null, revision: boolean): Effect.Effect<Session, ApiError>
  importCapture(id: string, captureId: string): Effect.Effect<Session, ApiError>
  cancelCapture(id: string): Effect.Effect<Session, ApiError>
  addNote(id: string, text: string, questionId: string | null): Effect.Effect<Session, ApiError>
  grill(id: string, ask: GrillAsk): Effect.Effect<Session, ApiError>
  draft(id: string): Effect.Effect<Session, ApiError>
  saveDraft(id: string, draft: { title: string; description: string }): Effect.Effect<Session, ApiError>
  revise(id: string, instruction: string): Effect.Effect<Session, ApiError>
  reviseRecording(id: string, audio: Blob, durationMs: number): Effect.Effect<Session, ApiError>
  skipQuestion(id: string, questionId: string): Effect.Effect<Session, ApiError>
  finishQuestion(id: string, questionId: string): Effect.Effect<Session, ApiError>
  editSegment(id: string, segmentId: string, text: string): Effect.Effect<Session, ApiError>
  updateDecision(
    id: string,
    decisionId: string,
    change: { text: string; status: DecisionStatus }
  ): Effect.Effect<Session, ApiError>
  setLanguage(id: string, language: Language): Effect.Effect<Session, ApiError>
  publish(id: string): Effect.Effect<Session, ApiError>
}>()("refinements/Api") {
  static readonly layer = Layer.effect(
    Api,
    Effect.gen(function*() {
      const { sessions, setup, system } = yield* HttpApiClient.make(RefinementsApi)

      const isServerError = Schema.is(ServerError)
      const call = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, ApiError> =>
        Effect.mapError(
          effect,
          (error) =>
            new ApiError({ message: isServerError(error) ? error.message : "Can't reach the refinement server." })
        )

      const params = (id: string) => ({ params: { id } })

      return Api.of({
        config: call(system.config()),
        sessions: call(sessions.list()),
        setup: call(setup.check()),
        chooseLanguage: (language) => call(setup.language({ payload: { language } })),
        testMicrophone: (audio) =>
          Effect.promise(() => audio.arrayBuffer()).pipe(
            Effect.flatMap((bytes) =>
              call(setup.microphone({ query: { mime: audio.type || "audio/webm" }, payload: new Uint8Array(bytes) }))
            )
          ),
        projects: (search) => call(system.projects({ query: { search } })),
        backlog: (project) => call(system.backlog({ query: { project } })),
        triage: (project, language) => call(system.triage({ payload: { project, language } })),
        session: (id) => call(sessions.get(params(id))),
        createSession: (payload) => call(sessions.create({ payload })),
        uploadRecording: (id, audio, durationMs, questionId) =>
          Effect.promise(() => audio.arrayBuffer()).pipe(
            Effect.flatMap((bytes) =>
              call(sessions.record({
                ...params(id),
                query: {
                  ms: Math.round(durationMs),
                  mime: audio.type || "audio/webm",
                  ...(questionId ? { question: questionId } : {})
                },
                payload: new Uint8Array(bytes)
              }))
            )
          ),
        startCapture: (id, question, revision) =>
          call(sessions.startCapture({ ...params(id), payload: { question, ...(revision ? { revision } : {}) } })),
        importCapture: (id, capture) => call(sessions.importCapture({ ...params(id), query: { capture } })),
        cancelCapture: (id) => call(sessions.cancelCapture(params(id))),
        addNote: (id, text, question) => call(sessions.note({ ...params(id), payload: { text, question } })),
        grill: (id, ask) => call(sessions.grill({ ...params(id), query: { ask } })),
        draft: (id) => call(sessions.draft(params(id))),
        saveDraft: (id, payload) => call(sessions.saveDraft({ ...params(id), payload })),
        revise: (id, instruction) => call(sessions.revise({ ...params(id), payload: { instruction } })),
        reviseRecording: (id, audio, durationMs) =>
          Effect.promise(() => audio.arrayBuffer()).pipe(
            Effect.flatMap((bytes) =>
              call(sessions.reviseRecording({
                ...params(id),
                query: { ms: Math.round(durationMs), mime: audio.type || "audio/webm" },
                payload: new Uint8Array(bytes)
              }))
            )
          ),
        skipQuestion: (id, question) => call(sessions.skip({ params: { id, question } })),
        finishQuestion: (id, question) => call(sessions.finishQuestion({ params: { id, question } })),
        editSegment: (id, segment, text) => call(sessions.segment({ params: { id, segment }, payload: { text } })),
        updateDecision: (id, decision, payload) => call(sessions.decision({ params: { id, decision }, payload })),
        setLanguage: (id, language) => call(sessions.language({ ...params(id), payload: { language } })),
        publish: (id) => call(sessions.publish(params(id)))
      })
    })
  )
}
