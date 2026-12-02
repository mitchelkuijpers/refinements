import { Config, Effect, FileSystem, Option, Path, Redacted } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { IssueTrackerError } from "../src/domain/Api.ts"
import type { GitNetwork } from "./CliLogin.ts"

export interface CheckoutInput {
  readonly projectPath: string
  readonly directory: string
  readonly remote: string
  readonly username: string
  readonly token: Option.Option<Redacted.Redacted>
  readonly missingToken: string
  readonly git: GitNetwork
}

export const makeCheckout = Effect.gen(function*() {
  const reposDir = yield* Config.String("REPOS_DIR").pipe(Config.withDefault(".repos"))
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const existingGitConfig = yield* Config.Int("GIT_CONFIG_COUNT").pipe(Config.withDefault(0))

  const failed = (error: { readonly message: string }) => new IssueTrackerError({ message: error.message })

  return Effect.fn("Checkout.cloneOrPull")(function*(input: CheckoutInput) {
    const forThisHost = `http.${new URL(input.remote).origin}/.`
    const credentials = Option.map(input.token, (token) =>
      Redacted.make(
        `Authorization: Basic ${Buffer.from(`${input.username}:${Redacted.value(token)}`).toString("base64")}`
      ))
    const settings: ReadonlyArray<readonly [string, string | Redacted.Redacted]> = [
      ...input.git.settings,
      ...Option.match(credentials, { onNone: () => [], onSome: (header) => [["extraHeader", header] as const] })
    ]
    const gitEnv: Record<string, string | Redacted.Redacted> = {
      ...input.git.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: String(existingGitConfig + settings.length)
    }
    settings.forEach(([key, value], index) => {
      gitEnv[`GIT_CONFIG_KEY_${existingGitConfig + index}`] = `${forThisHost}${key}`
      gitEnv[`GIT_CONFIG_VALUE_${existingGitConfig + index}`] = value
    })
    const git = (args: ReadonlyArray<string>) =>
      spawner.exitCode(
        ChildProcess.make("git", args, { stdout: "ignore", stderr: "ignore", env: gitEnv, extendEnv: true })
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
    const code = yield* git(["clone", "--depth", "50", "--quiet", input.remote, target])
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
    return target
  })
})
