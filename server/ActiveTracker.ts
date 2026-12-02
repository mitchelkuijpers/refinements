import { Context, Effect, Layer, Scope, ScopedRef, Semaphore } from "effect"
import type { Provider } from "../src/domain/Provider.ts"
import type { TrackerLogin } from "../src/domain/Setup.ts"
import { loginFor } from "./CliLogin.ts"
import { DemoMode } from "./Demo.ts"
import { chooseTracker, IssueTracker, settingsChoice, type TrackerChoice } from "./IssueTracker.ts"

export interface Active {
  readonly tracker: IssueTracker["Service"]
  readonly choice: TrackerChoice
}

const providers: ReadonlyArray<Provider> = ["github", "gitlab"]

const pick = Effect.gen(function*() {
  const demo = yield* DemoMode
  const choice = yield* (demo ? settingsChoice : chooseTracker)
  const built = yield* Layer.build(IssueTracker.layerFor(choice.provider))
  return { tracker: Context.get(built, IssueTracker), choice } satisfies Active
})

const probeLogins = Effect.forEach(providers, (provider) =>
  Effect.map(loginFor(provider), (login): TrackerLogin => ({
    provider,
    host: login.host,
    signedIn: login.configured,
    through: login.through
  })), { concurrency: "unbounded" })

type Needs = Exclude<Effect.Services<typeof pick> | Effect.Services<typeof probeLogins>, Scope.Scope>

export class ActiveTracker extends Context.Service<ActiveTracker, {
  readonly current: Effect.Effect<Active>
  readonly recheck: Effect.Effect<Active>
  readonly logins: Effect.Effect<ReadonlyArray<TrackerLogin>>
}>()("refinements/ActiveTracker") {
  static readonly layer = Layer.effect(
    ActiveTracker,
    Effect.gen(function*() {
      const demo = yield* DemoMode
      const context = yield* Effect.context<Needs>()
      const acquire = Effect.gen(function*() {
        const scope = yield* Scope.Scope
        return yield* pick.pipe(Scope.provide(scope), Effect.provideContext(context))
      })
      const ref = yield* ScopedRef.fromAcquire(acquire)
      const oneAtATime = yield* Semaphore.make(1)

      const recheck = Effect.gen(function*() {
        const now = yield* ScopedRef.get(ref)
        if (now.tracker.configured) return now
        yield* ScopedRef.set(ref, acquire).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Re-checking the issue tracker failed", cause))
        )
        return yield* ScopedRef.get(ref)
      }).pipe(oneAtATime.withPermits(1))

      const logins = demo
        ? Effect.map(ScopedRef.get(ref), ({ tracker }) =>
          providers.map((provider): TrackerLogin => ({
            provider,
            host: provider === tracker.provider ? tracker.host : `${provider}.example`,
            signedIn: provider === tracker.provider,
            through: null
          })))
        : Effect.provideContext(probeLogins, context)

      return ActiveTracker.of({ current: ScopedRef.get(ref), recheck, logins })
    })
  )
}
