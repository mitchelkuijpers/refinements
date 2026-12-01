import { Effect, Scope } from "effect"
import { makeNodeHandler } from "./Http.ts"

const scope = Scope.makeUnsafe()

export const handler = Effect.runPromise(makeNodeHandler.pipe(Scope.provide(scope)))
