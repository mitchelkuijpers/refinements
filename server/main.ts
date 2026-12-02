import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { Command, Flag } from "effect/cli"
import { HttpRouter, HttpServer, HttpStaticServer } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { providerName, signInHint } from "../src/domain/Provider.ts"
import { loginFor } from "./CliLogin.ts"
import { DemoMode } from "./Demo.ts"
import { ApiRoutes } from "./Http.ts"
import { ProviderConfig, resolveProvider } from "./IssueTracker.ts"
import { Launch, type LaunchInfo } from "./Launch.ts"
import { type CheckoutProject, type Detected, detectProject } from "./ProjectFromCheckout.ts"

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

const main = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..")
  const client = path.join(root, "dist", "client")
  const { version } = yield* fs.readFileString(path.join(root, "package.json")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(PackageJson))
  )

  const xdg = (name: string, fallback: string) =>
    Config.String(name).pipe(
      Config.withDefault(""),
      Effect.map((dir) => path.join(dir || path.join(homedir(), fallback), "refinements"))
    )
  const configDir = yield* xdg("XDG_CONFIG_HOME", ".config")
  const configFile = path.join(configDir, ".env")
  const dataDir = yield* xdg("XDG_DATA_HOME", path.join(".local", "share"))

  const command = Command.make("refinements", {
    demo: Flag.Boolean("demo").pipe(
      Flag.withDefault(false),
      Flag.withDescription("a fake issue tracker and a scripted Claude, no tokens spent")
    ),
    port: Flag.Int("port").pipe(Flag.withDescription("port to listen on (default 5180, or PORT)"), Flag.optional),
    host: Flag.String("host").pipe(
      Flag.withDescription("host to listen on (default localhost, or HOST)"),
      Flag.optional
    ),
    project: Flag.Boolean("project").pipe(
      Flag.withDefault(true),
      Flag.withDescription("start on the project of the git checkout you are in (--no-project to list them all)")
    ),
    open: Flag.Boolean("open").pipe(
      Flag.withDefault(true),
      Flag.withDescription("open the browser (--no-open to skip)")
    )
  }, (flags) =>
    Effect.gen(function*() {
      yield* fs.makeDirectory(configDir, { recursive: true })
      if (!(yield* fs.exists(configFile))) yield* fs.copyFile(path.join(root, ".env.example"), configFile)

      const envThenFile = ConfigProvider.orElse(
        ConfigProvider.fromEnv(),
        yield* ConfigProvider.fromDotEnv({ path: configFile })
      )
      const demo = flags.demo || (yield* DemoMode.parse(envThenFile))
      const detected: Detected = demo || !flags.project
        ? { _tag: "None" }
        : yield* detectProject(process.cwd()).pipe(Effect.provideService(ConfigProvider.ConfigProvider, envThenFile))
      const project = detected._tag === "Found" ? Option.some(detected.project) : Option.none<CheckoutProject>()
      const flagsThenEnvThenFile = ConfigProvider.fromUnknown(flags.demo ? { DEMO: "1" } : {}).pipe(
        ConfigProvider.orElse(envThenFile),
        ConfigProvider.orElse(ConfigProvider.fromUnknown({
          DATA_DIR: demo ? path.join(dataDir, "demo") : dataDir,
          REPOS_DIR: path.join(dataDir, "repos")
        }))
      )
      const launch: LaunchInfo = {
        checkout: Option.getOrNull(project),
        ignoredCheckout: detected._tag === "Ignored" ? { project: detected.project, reason: detected.reason } : null,
        settingsFile: configFile
      }
      const port = Option.getOrUndefined(flags.port) ??
        (yield* Config.Port("PORT").pipe(Config.withDefault(5180)).parse(flagsThenEnvThenFile))
      const host = Option.getOrUndefined(flags.host) ??
        (yield* Config.String("HOST").pipe(Config.withDefault("localhost")).parse(flagsThenEnvThenFile))
      const { provider, signedIn } = demo
        ? { provider: yield* ProviderConfig.parse(flagsThenEnvThenFile), signedIn: true }
        : yield* Effect.gen(function*() {
          const provider = yield* resolveProvider
          return { provider, signedIn: (yield* loginFor(provider)).configured }
        }).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, flagsThenEnvThenFile),
          Effect.provideService(Launch, launch)
        )

      const Static = Layer.mergeAll(
        HttpStaticServer.layer({
          root: path.join(client, "assets"),
          prefix: "/assets",
          cacheControl: "public, max-age=31536000, immutable"
        }),
        HttpStaticServer.layer({ root: client, spa: true, cacheControl: "no-cache" })
      )

      const url = `http://${host}:${port}`
      const startUrl = Option.match(project, {
        onNone: () => url,
        onSome: ({ projectPath }) => `${url}/repos/${projectPath.split("/").map(encodeURIComponent).join("/")}`
      })
      const AnnounceOnceListening = Layer.effectDiscard(
        Effect.gen(function*() {
          yield* HttpServer.HttpServer
          yield* Console.log(`Refinements ${url} · ${providerName(provider)}${demo ? " (demo)" : ""}`)
          yield* Console.log(`Settings    ${configFile}`)
          if (!signedIn) {
            yield* Console.log(`            not signed in: ${signInHint(provider)} in the file above, or try --demo`)
          }
          if (detected._tag === "Found") {
            const { because, host: projectHost, projectPath } = detected.project
            yield* Console.log(`Project     ${projectPath} on ${projectHost} (recognised by ${because})`)
          }
          if (detected._tag === "Ignored") {
            const { projectPath, provider: projectProvider } = detected.project
            yield* Console.log(
              `Checkout    ${projectPath} is a ${
                providerName(projectProvider)
              } project, but ${detected.reason}; listing all ${provider === "github" ? "repositories" : "projects"}`
            )
          }
          if (flags.open) {
            const opener = process.platform === "darwin"
              ? "open"
              : process.platform === "win32"
              ? "explorer"
              : "xdg-open"
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            yield* spawner.exitCode(ChildProcess.make(opener, [startUrl])).pipe(Effect.ignore, Effect.forkDetach)
          }
        })
      )

      const App = Layer.mergeAll(
        HttpRouter.serve(Layer.mergeAll(ApiRoutes, Static), { disableListenLog: true, disableLogger: true }),
        AnnounceOnceListening
      ).pipe(
        Layer.provide(NodeHttpServer.layer(createServer, { port, host })),
        Layer.provide(ConfigProvider.layer(flagsThenEnvThenFile)),
        Layer.provide(Layer.succeed(Launch, launch))
      )

      return yield* Layer.launch(App).pipe(
        Effect.catchTag("ServeError", (error) =>
          (error.cause as { code?: string } | undefined)?.code === "EADDRINUSE"
            ? Console.error(`Port ${port} is in use. Try --port ${port + 1}.`).pipe(
              Effect.andThen(Effect.sync(() => (process.exitCode = 1)))
            )
            : Effect.fail(error))
      )
    })).pipe(
      Command.withDescription(`Talk through a GitLab or GitHub issue, get grilled by Claude, publish the refined ticket.

Settings: ${configFile}
Data:     ${dataDir}`)
    )

  return yield* Command.run(command, { version })
})

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
