import { Effect, Scope } from "effect"
import { makeNodeHandler } from "./Http.ts"

// `pnpm dev` mounts the API on Vite's own server (see vite.config.ts). The
// handler and its services live as long as this module: Vite loads it again,
// with fresh services, when something in server/ changes.
const scope = Scope.makeUnsafe()

export const handler = Effect.runPromise(makeNodeHandler.pipe(Scope.provide(scope)))
