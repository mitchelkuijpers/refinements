import { NodeHttpClient } from "@effect/platform-node"
import { Config, Effect, FileSystem, Option, Redacted, Ref, Schema, Semaphore, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { EnvHttpProxyAgent, interceptors, ProxyAgent } from "undici"
import type { Provider } from "../src/domain/Provider.ts"
import type { SignedInThrough } from "../src/domain/Setup.ts"
import { Launch } from "./Launch.ts"

export interface Network {
  readonly proxy: Option.Option<string>
  readonly caCertFile: Option.Option<string>
  readonly skipTlsVerify: boolean
}

export interface Login {
  readonly host: string
  readonly web: string
  readonly token: Effect.Effect<Option.Option<Redacted.Redacted>>
  readonly renewToken: (refused: Redacted.Redacted) => Effect.Effect<boolean>
  readonly configured: boolean
  readonly through: SignedInThrough | null
  readonly network: Network
}

const nonEmpty = (value: string) => {
  const trimmed = value.trim()
  return trimmed === "" ? Option.none<string>() : Option.some(trimmed)
}

const setting = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map(Option.flatMap(nonEmpty)),
    Effect.orElseSucceed(() => Option.none<string>())
  )

const firstSetting = (...names: ReadonlyArray<string>) =>
  Effect.map(Effect.forEach(names, setting), (values) => Option.firstSomeOf(values))

const tokenSetting = (name: string) =>
  Config.Redacted(name).pipe(
    Config.option,
    Config.map(Option.filter((token) => Redacted.value(token).trim() !== "")),
    Effect.orElseSucceed(() => Option.none<Redacted.Redacted>())
  )

const withoutSettingsTokens = {
  GITLAB_TOKEN: undefined,
  GITLAB_ACCESS_TOKEN: undefined,
  OAUTH_TOKEN: undefined,
  GITHUB_TOKEN: undefined,
  GH_TOKEN: undefined
}

const cli = Effect.fnUntraced(function*(command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.gen(function*() {
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, { stdin: "ignore", env: withoutSettingsTokens, extendEnv: true })
    )
    const [stdout, code] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" }
    )
    return Number(code) === 0 ? nonEmpty(stdout) : Option.none<string>()
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed(Option.none<string>()) }),
    Effect.orElseSucceed(() => Option.none<string>())
  )
})

const tokenFrom = (
  fromSettings: Option.Option<Redacted.Redacted>,
  fromCli: Effect.Effect<Option.Option<string>, never, ChildProcessSpawner.ChildProcessSpawner>,
  refreshCli: Effect.Effect<unknown, never, ChildProcessSpawner.ChildProcessSpawner>
) =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const provide = <A>(effect: Effect.Effect<A, never, ChildProcessSpawner.ChildProcessSpawner>) =>
      Effect.provideService(effect, ChildProcessSpawner.ChildProcessSpawner, spawner)
    const readCli = provide(Effect.map(fromCli, Option.map((token) => Redacted.make(token))))
    const current = yield* Ref.make(Option.isSome(fromSettings) ? fromSettings : yield* readCli)
    const oneAtATime = yield* Semaphore.make(1)
    const differsFrom = (refused: Redacted.Redacted) => (token: Option.Option<Redacted.Redacted>) =>
      Option.isSome(token) && Redacted.value(token.value) !== Redacted.value(refused)
    const renewToken = (refused: Redacted.Redacted) =>
      Option.isSome(fromSettings) ? Effect.succeed(false) : Effect.gen(function*() {
        if (differsFrom(refused)(yield* Ref.get(current))) return true
        yield* provide(Effect.ignore(refreshCli))
        const renewed = yield* readCli
        if (Option.isSome(renewed)) yield* Ref.set(current, renewed)
        return differsFrom(refused)(renewed)
      }).pipe(oneAtATime.withPermits(1))
    const configured = Option.isSome(yield* Ref.get(current))
    const through: SignedInThrough | null = Option.isSome(fromSettings) ? "settings" : configured ? "cli" : null
    return { token: Ref.get(current), renewToken, configured, through }
  })

const environmentNetwork = (proxy: Option.Option<string>): Network => ({
  proxy,
  caCertFile: Option.none(),
  skipTlsVerify: false
})

const hostOf = (url: string) => URL.parse(url)?.host ?? url

const chooseHost = Effect.fnUntraced(function*(input: {
  readonly provider: Provider
  readonly url: Option.Option<string>
  readonly settingsToken: Option.Option<Redacted.Redacted>
  readonly publicHost: string
  readonly cliHost: Effect.Effect<Option.Option<string>, never, ChildProcessSpawner.ChildProcessSpawner>
}) {
  const settingsHost = Option.getOrElse(Option.map(input.url, hostOf), () => input.publicHost)
  const explicit = Option.map(input.url, hostOf)
  const { checkout } = yield* Launch
  const fromProject = Option.fromNullishOr(checkout?.provider === input.provider ? checkout.host : null)
  const name = Option.isSome(explicit)
    ? explicit.value
    : Option.isSome(fromProject)
    ? fromProject.value
    : Option.isSome(input.settingsToken)
    ? input.publicHost
    : Option.getOrElse(yield* input.cliHost, () => input.publicHost)
  return { name, settingsToken: Option.filter(input.settingsToken, () => name === settingsHost) }
})

export const gitLabLogin = Effect.gen(function*() {
  const glab = (...args: ReadonlyArray<string>) => cli("glab", args)
  const url = yield* setting("GITLAB_URL")
  const { name, settingsToken } = yield* chooseHost({
    provider: "gitlab",
    url,
    settingsToken: yield* tokenSetting("GITLAB_TOKEN"),
    publicHost: "gitlab.com",
    cliHost: glab("config", "get", "host")
  })
  const perHost = (key: string) => glab("config", "get", key, "--host", name)
  const [protocol, subfolder, proxy, caCertFile, skipTlsVerify] = yield* Effect.all([
    perHost("api_protocol"),
    perHost("subfolder"),
    perHost("proxy"),
    perHost("ca_cert"),
    perHost("skip_tls_verify")
  ], { concurrency: "unbounded" })
  const path = Option.match(subfolder, { onNone: () => "", onSome: (s) => `/${s.replace(/^\/+|\/+$/g, "")}` })
  const web = Option.getOrElse(
    Option.map(url, (value) => value.replace(/\/$/, "")),
    () => `${Option.getOrElse(protocol, () => "https")}://${name}${path}`
  )
  const login = yield* tokenFrom(
    settingsToken,
    perHost("token"),
    glab("auth", "status", "--hostname", name)
  )
  return {
    ...login,
    host: name,
    web,
    network: {
      proxy,
      caCertFile,
      skipTlsVerify: Option.contains(skipTlsVerify, "true")
    }
  } satisfies Login
})

const GhHosts = Schema.fromJsonString(Schema.Struct({
  hosts: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ active: Schema.Boolean, host: Schema.String })))
}))

export const gitHubLogin = Effect.gen(function*() {
  const gh = (...args: ReadonlyArray<string>) => cli("gh", args)
  const url = yield* setting("GITHUB_URL")
  const signedInHost = Effect.gen(function*() {
    if (Option.isSome(yield* gh("auth", "token", "--hostname", "github.com"))) return Option.some("github.com")
    const status = yield* gh("auth", "status", "--json", "hosts")
    return Option.flatMap(status, (json) =>
      Schema.decodeOption(GhHosts)(json).pipe(
        Option.flatMap(({ hosts }) =>
          Option.fromNullishOr(Object.values(hosts).flat().find((account) => account.active)?.host)
        )
      ))
  })
  const { name, settingsToken } = yield* chooseHost({
    provider: "github",
    url,
    settingsToken: yield* tokenSetting("GITHUB_TOKEN"),
    publicHost: "github.com",
    cliHost: firstSetting("GH_HOST").pipe(Effect.filterOrElse(Option.isSome, () => signedInHost))
  })
  const web = Option.getOrElse(Option.map(url, (value) => value.replace(/\/$/, "")), () => `https://${name}`)
  const fromGh = gh("auth", "token", "--hostname", name)
  const login = yield* tokenFrom(settingsToken, fromGh, Effect.void)
  return { ...login, host: name, web, network: environmentNetwork(Option.none()) } satisfies Login
})

export const loginFor = (provider: Provider) => provider === "github" ? gitHubLogin : gitLabLogin

const environmentProxies = Effect.all({
  httpProxy: firstSetting("HTTP_PROXY", "http_proxy"),
  httpsProxy: firstSetting("HTTPS_PROXY", "https_proxy"),
  noProxy: firstSetting("NO_PROXY", "no_proxy")
})

export const makeHttpClient = Effect.fnUntraced(function*(network: Network) {
  const fs = yield* FileSystem.FileSystem
  const ca = yield* Option.match(network.caCertFile, {
    onNone: () => Effect.undefined,
    onSome: (file) => Effect.map(fs.readFileString(file), (pem) => [pem])
  })
  const tls = {
    ...(ca === undefined ? {} : { ca }),
    ...(network.skipTlsVerify ? { rejectUnauthorized: false } : {})
  }
  const proxies = yield* environmentProxies
  const dispatcher = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Option.match(network.proxy, {
        onSome: (uri) => new ProxyAgent({ uri, requestTls: tls }),
        onNone: () =>
          new EnvHttpProxyAgent({
            connect: tls,
            requestTls: tls,
            ...Option.match(proxies.httpProxy, { onNone: () => ({}), onSome: (httpProxy) => ({ httpProxy }) }),
            ...Option.match(proxies.httpsProxy, { onNone: () => ({}), onSome: (httpsProxy) => ({ httpsProxy }) }),
            ...Option.match(proxies.noProxy, { onNone: () => ({}), onSome: (noProxy) => ({ noProxy }) })
          })
      })
    ),
    (agent) => Effect.promise(() => agent.close())
  )
  const followingRedirects = dispatcher.compose(interceptors.redirect({ maxRedirections: 5 }))
  const client = yield* NodeHttpClient.makeUndici.pipe(
    Effect.provideService(NodeHttpClient.Dispatcher, followingRedirects)
  )
  return HttpClient.mapRequest(client, HttpClientRequest.setHeader("User-Agent", "refinements"))
})

export interface GitNetwork {
  readonly settings: ReadonlyArray<readonly [string, string]>
  readonly env: Record<string, string>
}

export const gitNetwork = Effect.fnUntraced(function*(network: Network): Effect.fn.Return<GitNetwork> {
  const proxies = yield* environmentProxies
  const settings: Array<readonly [string, string]> = [
    ...Option.match(network.proxy, { onNone: () => [], onSome: (proxy) => [["proxy", proxy] as const] }),
    ...Option.match(network.caCertFile, { onNone: () => [], onSome: (file) => [["sslCAInfo", file] as const] }),
    ...(network.skipTlsVerify ? [["sslVerify", "false"] as const] : [])
  ]
  const env: Record<string, string> = {}
  if (Option.isSome(proxies.httpProxy)) env.HTTP_PROXY = proxies.httpProxy.value
  if (Option.isSome(proxies.httpsProxy)) env.HTTPS_PROXY = proxies.httpsProxy.value
  if (Option.isSome(proxies.noProxy)) env.NO_PROXY = proxies.noProxy.value
  return { settings, env }
})
