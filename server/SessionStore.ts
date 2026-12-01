import { Config, Context, Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect"
import { SessionNotFound } from "../src/domain/Api.ts"
import { reference, Session, type SessionSummary } from "../src/domain/Session.ts"

// Sessions are plain JSON files in <DATA_DIR>/sessions, so a crash in the
// middle of a refinement never loses what the team said.

// What we keep next to the session the UI sees: the agent's own session, so
// every round resumes it, and how much of the transcript it has been shown.
// The API encodes with `Session`, which leaves these two out.
export const StoredSession = Schema.Struct({
  ...Session.fields,
  agentSessionId: Schema.optional(Schema.String),
  agentCursor: Schema.optional(Schema.Int)
})
export type StoredSession = typeof StoredSession.Type

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredSession))

export class SessionStore extends Context.Service<SessionStore, {
  readonly newId: Effect.Effect<string>
  readonly save: (session: StoredSession) => Effect.Effect<StoredSession>
  readonly load: (id: string) => Effect.Effect<StoredSession, SessionNotFound>
  // Read-modify-write under a per-session lock, so a transcript arriving
  // while the agent is writing questions never overwrites one or the other.
  readonly update: <E = never, R = never>(
    id: string,
    f: (session: StoredSession) => StoredSession | Effect.Effect<StoredSession, E, R>
  ) => Effect.Effect<StoredSession, SessionNotFound | E, R>
  // Every session, most recently updated first.
  readonly all: Effect.Effect<ReadonlyArray<StoredSession>>
  readonly list: Effect.Effect<ReadonlyArray<SessionSummary>>
}>()("refinements/SessionStore") {
  static readonly layer = Layer.effect(
    SessionStore,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.resolve(yield* Config.String("DATA_DIR").pipe(Config.withDefault("data")), "sessions")
      const file = (id: string) => path.join(dir, `${id}.json`)
      const cache = new Map<string, StoredSession>()
      const locks = new Map<string, Semaphore.Semaphore>()
      const lock = (id: string) => {
        let semaphore = locks.get(id)
        if (!semaphore) locks.set(id, semaphore = Semaphore.makeUnsafe(1))
        return semaphore
      }

      const now = Effect.map(Effect.clockWith((clock) => clock.currentTimeMillis), (ms) => new Date(ms).toISOString())

      // Write next to the file, then rename: a crash never leaves half a session.
      const save = Effect.fn("SessionStore.save")(function*(session: StoredSession) {
        const next: StoredSession = { ...session, updatedAt: yield* now }
        cache.set(next.id, next)
        const tmp = `${file(next.id)}.tmp`
        yield* fs.makeDirectory(dir, { recursive: true })
        yield* fs.writeFileString(tmp, JSON.stringify(next, null, 2))
        yield* fs.rename(tmp, file(next.id))
        return next
      }, Effect.orDie)

      const load = Effect.fn("SessionStore.load")(function*(id: string) {
        if (!/^[\w-]+$/.test(id)) return yield* new SessionNotFound({ id })
        const cached = cache.get(id)
        if (cached) return cached
        const session = yield* fs.readFileString(file(id)).pipe(
          Effect.flatMap(decode),
          Effect.catch(() => new SessionNotFound({ id }))
        )
        // An agent run can't survive a server restart.
        const healed: StoredSession = session.agent.status === "grilling" || session.agent.status === "drafting"
          ? { ...session, agent: { ...session.agent, status: "idle", activity: [] } }
          : session
        cache.set(id, healed)
        return healed
      })

      const update = <E, R>(
        id: string,
        f: (session: StoredSession) => StoredSession | Effect.Effect<StoredSession, E, R>
      ) =>
        lock(id).withPermit(Effect.gen(function*() {
          const session = yield* load(id)
          const changed = f(session)
          return yield* save(Effect.isEffect(changed) ? yield* changed : changed)
        }))

      const all = Effect.gen(function*() {
        yield* fs.makeDirectory(dir, { recursive: true })
        const names = (yield* fs.readDirectory(dir)).filter((name) => name.endsWith(".json"))
        const sessions = yield* Effect.forEach(
          names,
          (name) => Effect.option(load(name.slice(0, -5))),
          { concurrency: 16 }
        )
        return sessions
          .flatMap((s) => (s._tag === "Some" ? [s.value] : []))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      }).pipe(Effect.orDie, Effect.withSpan("SessionStore.all"))

      return SessionStore.of({
        newId: Effect.sync(() => crypto.randomUUID().slice(0, 8)),
        save,
        load,
        update,
        all,
        list: Effect.map(all, (sessions) =>
          sessions.map((s) => ({
            id: s.id,
            updatedAt: s.updatedAt,
            title: s.issue.title,
            reference: reference(s.issue),
            questions: s.questions.length,
            answered: s.questions.filter((q) => q.status === "answered").length,
            readiness: s.agent.readiness,
            publishedAt: s.publishedAt
          })))
      })
    })
  )
}
