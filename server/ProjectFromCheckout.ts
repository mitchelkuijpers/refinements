import { Config, Effect, FileSystem, Option, Path, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Provider } from "../src/domain/Provider.ts"

export interface CheckoutProject {
  readonly provider: Provider
  readonly host: string
  readonly projectPath: string
  readonly because: string
}

export type Detected =
  | { readonly _tag: "None" }
  | { readonly _tag: "Found"; readonly project: CheckoutProject }
  | { readonly _tag: "Ignored"; readonly project: CheckoutProject; readonly reason: string }

const output = Effect.fnUntraced(function*(command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.gen(function*() {
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" }))
    const [stdout, code] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" }
    )
    const trimmed = stdout.trim()
    return Number(code) === 0 && trimmed !== "" ? Option.some(trimmed) : Option.none<string>()
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed(Option.none<string>()) }),
    Effect.orElseSucceed(() => Option.none<string>())
  )
})

const remoteSchemes = ["http:", "https:", "ssh:", "git:"]

export const parseRemote = (remote: string): Option.Option<
  { readonly host: string; readonly projectPath: string; readonly overHttp: boolean }
> => {
  const scp = remote.match(/^(?:[\w.-]+@)?([\w-][\w.-]+):(?!\/\/)\/?(.+?)(?:\.git)?\/?$/)
  const url = scp === null ? URL.parse(remote) : null
  if (url !== null && !remoteSchemes.includes(url.protocol)) return Option.none()
  const overHttp = url?.protocol.startsWith("http") ?? false
  const host = (scp?.[1] ?? (overHttp ? url?.host : url?.hostname) ?? "").toLowerCase()
  const projectPath = scp?.[2] ?? url?.pathname.replace(/^\/+/, "").replace(/(?:\.git)?\/?$/, "") ?? ""
  const valid = host !== "" && projectPath.includes("/") &&
    projectPath.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  return valid ? Option.some({ host, projectPath, overHttp }) : Option.none()
}

const knownTo = Effect.fnUntraced(function*(host: string) {
  const [github, gitlab] = yield* Effect.all([
    output("gh", ["auth", "token", "--hostname", host]),
    output("glab", ["config", "get", "token", "--host", host])
  ], { concurrency: "unbounded" })
  if (Option.isSome(github) && Option.isNone(gitlab)) return Option.some<Provider>("github")
  if (Option.isSome(gitlab) && Option.isNone(github)) return Option.some<Provider>("gitlab")
  return Option.none<Provider>()
})

const ciConfig = Effect.fnUntraced(function*(root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const exists = (file: string) => fs.exists(path.join(root, file)).pipe(Effect.orElseSucceed(() => false))
  const [gitlab, github] = yield* Effect.all([exists(".gitlab-ci.yml"), exists(".github/workflows")])
  if (gitlab && !github) return Option.some<Provider>("gitlab")
  if (github && !gitlab) return Option.some<Provider>("github")
  return Option.none<Provider>()
})

const byName = (host: string): Option.Option<Provider> => {
  const gitlab = host.includes("gitlab")
  const github = host.includes("github")
  return gitlab && !github ? Option.some("gitlab") : github && !gitlab ? Option.some("github") : Option.none()
}

interface Verdict {
  readonly provider: Provider
  readonly because: string
}

const verdict = (provider: Provider, because: string): Option.Option<Verdict> => Option.some({ provider, because })

const providerOf = Effect.fnUntraced(function*(host: string, root: string): Effect.fn.Return<
  Option.Option<Verdict>,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  if (host === "github.com" || host.endsWith(".ghe.com")) return verdict("github", "its host")
  if (host === "gitlab.com") return verdict("gitlab", "its host")
  const ci = yield* ciConfig(root)
  if (Option.isSome(ci)) {
    return verdict(ci.value, `its ${ci.value === "github" ? "GitHub Actions" : "GitLab CI"} config`)
  }
  const named = byName(host)
  if (Option.isSome(named)) return verdict(named.value, "its host name")
  const cli = yield* knownTo(host)
  return Option.flatMap(
    cli,
    (provider) => verdict(provider, `${provider === "github" ? "gh" : "glab"} is logged in to its host`)
  )
})

const settingHost = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map(Option.flatMap((url) =>
      url.trim() === "" ? Option.none() : Option.some((URL.parse(url)?.host ?? url).toLowerCase())
    )),
    Effect.orElseSucceed(() =>
      Option.none<string>()
    )
  )

export const detectProject = Effect.fnUntraced(function*(directory: string) {
  const none: Detected = { _tag: "None" }
  const root = yield* output("git", ["-C", directory, "rev-parse", "--show-toplevel"])
  if (Option.isNone(root)) return none
  const origin = yield* output("git", ["-C", root.value, "remote", "get-url", "origin"])
  const remote = Option.isSome(origin)
    ? origin
    : yield* output("git", ["-C", root.value, "remote"]).pipe(
      Effect.flatMap(Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (names) => output("git", ["-C", root.value, "remote", "get-url", names.split("\n")[0]!])
      }))
    )
  const parsed = Option.flatMap(remote, parseRemote)
  if (Option.isNone(parsed)) return none
  const found = yield* providerOf(parsed.value.host, root.value)
  if (Option.isNone(found)) return none
  const { host, overHttp } = parsed.value
  const subfolder = found.value.provider === "gitlab" && overHttp
    ? yield* output("glab", ["config", "get", "subfolder", "--host", host])
    : Option.none<string>()
  const prefix = Option.map(subfolder, (folder) => `${folder.replace(/^\/+|\/+$/g, "")}/`)
  const projectPath = Option.isSome(prefix) && parsed.value.projectPath.startsWith(prefix.value)
    ? parsed.value.projectPath.slice(prefix.value.length)
    : parsed.value.projectPath
  const project: CheckoutProject = { ...found.value, host, projectPath }

  const tracker = yield* Config.String("ISSUE_TRACKER").pipe(Config.withDefault(""), Effect.orElseSucceed(() => ""))
  if (tracker !== "" && tracker !== project.provider) {
    return { _tag: "Ignored", project, reason: `ISSUE_TRACKER is ${tracker}` } satisfies Detected
  }
  const urlSetting = project.provider === "github" ? "GITHUB_URL" : "GITLAB_URL"
  const configured = yield* settingHost(urlSetting)
  if (Option.isSome(configured) && configured.value !== project.host) {
    return { _tag: "Ignored", project, reason: `${urlSetting} points at ${configured.value}` } satisfies Detected
  }
  const apiUrl = project.provider === "github" ? yield* settingHost("GITHUB_API_URL") : Option.none<string>()
  if (Option.isSome(apiUrl) && Option.isNone(configured)) {
    return { _tag: "Ignored", project, reason: `GITHUB_API_URL points at ${apiUrl.value}` } satisfies Detected
  }
  return { _tag: "Found", project } satisfies Detected
})
