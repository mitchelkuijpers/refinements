import { Config } from "effect"

// DEMO=1 runs the app without GitLab or Claude: a small in-memory GitLab
// (server/GitLabFake.ts) and a scripted Claude (server/ClaudeFake.ts), so
// the flow can be tried and checked without a token and without spending any.
export const DemoMode = Config.Boolean("DEMO").pipe(Config.withDefault(false))
