import { Config, Effect, FileSystem, Option, Path, Redacted } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { IssueTrackerError } from "../src/domain/Api.ts"

export interface CheckoutInput {
  readonly projectPath: string
  readonly directory: string
  readonly remote: string
  readonly username: string
  readonly token: Option.Option<Redacted.Redacted>
  readonly missingToken: string
  readonly git: { readonly config: ReadonlyArray<string>; readonly env: Record<string, string> }
}

export const makeCheckout = Effect.gen(function*() {
  const reposDir = yield* Config.String("REPOS_DIR").pipe(Config.withDefault(".repos"))
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const failed = (error: { readonly message: string }) => new IssueTrackerError({ message: error.message })

  return Effect.fn("Checkout.cloneOrPull")(function*(input: CheckoutInput) {
    const git = (args: ReadonlyArray<string | Redacted.Redacted>) =>
      spawner.exitCode(
        ChildProcess.make("git", [...input.git.config, ...args], {
          stdout: "ignore",
          stderr: "ignore",
          env: input.git.env,
          extendEnv: true
        })
      )
    const target = path.resolve(reposDir, input.directory)
    if (yield* fs.exists(path.join(target, ".git")).pipe(Effect.orElseSucceed(() => false))) {
      yield* git(["-C", target, "pull", "--ff-only", "--quiet"]).pipe(Effect.ignore)
      return target
    }
    if (Option.isNone(input.token)) {
      return yield* new IssueTrackerError({ message: input.missingToken })
    }
    yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.mapError(failed))
    const withToken = new URL(input.remote)
    withToken.username = input.username
    withToken.password = Redacted.value(input.token.value)
    const code = yield* git(["clone", "--depth", "50", "--quiet", Redacted.make(withToken.toString()), target])
      .pipe(
        Effect.timeoutOrElse({
          duration: "5 minutes",
          orElse: () => Effect.fail(new IssueTrackerError({ message: `Cloning ${input.projectPath} took too long.` }))
        }),
        Effect.mapError(failed)
      )
    if (code !== 0) {
      return yield* new IssueTrackerError({
        message: `Couldn't clone ${input.projectPath} (git exited with ${code}).`
      })
    }
    const removeTokenFromGitConfig = git(["-C", target, "remote", "set-url", "origin", input.remote])
    yield* removeTokenFromGitConfig.pipe(Effect.mapError(failed))
    return target
  })
})
