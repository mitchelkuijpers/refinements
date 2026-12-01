import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, ConfigProvider, Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { Command, Flag } from "effect/cli"
import { HttpRouter, HttpServer, HttpStaticServer } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { DemoMode } from "./Demo.ts"
import { ApiRoutes } from "./Http.ts"

// The installed `refinements` command: serves the built UI and the same API
// as `pnpm dev`, without Vite. Settings live in ~/.config/refinements/.env
// and sessions and checkouts in ~/.local/share/refinements, so it doesn't
// matter which folder it's started from.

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
    demo: Flag.Boolean("demo").pipe(Flag.withDescription("fake GitLab and a scripted Claude, no tokens spent")),
    port: Flag.Int("port").pipe(Flag.withDescription("port to listen on (default 5180, or PORT)"), Flag.optional),
    host: Flag.String("host").pipe(Flag.withDescription("host to listen on (default localhost, or HOST)"), Flag.optional),
    open: Flag.Boolean("open").pipe(
      Flag.withDefault(true),
      Flag.withDescription("open the browser (--no-open to skip)")
    )
  }, (flags) =>
    Effect.gen(function*() {
      // First run: start from the documented example so every setting is visible.
      yield* fs.makeDirectory(configDir, { recursive: true })
      if (!(yield* fs.exists(configFile))) yield* fs.copyFile(path.join(root, ".env.example"), configFile)

      // Flags win over real environment variables, which win over the file.
      const settings = ConfigProvider.orElse(ConfigProvider.fromEnv(), yield* ConfigProvider.fromDotEnv({ path: configFile }))
      const demo = flags.demo || (yield* DemoMode.parse(settings))
      const provider = ConfigProvider.fromUnknown(flags.demo ? { DEMO: "1" } : {}).pipe(
        ConfigProvider.orElse(settings),
        ConfigProvider.orElse(ConfigProvider.fromUnknown({
          // Demo sessions stay apart from real ones.
          DATA_DIR: demo ? path.join(dataDir, "demo") : dataDir,
          REPOS_DIR: path.join(dataDir, "repos")
        }))
      )
      const port = Option.getOrUndefined(flags.port) ??
        (yield* Config.Port("PORT").pipe(Config.withDefault(5180)).parse(provider))
      const host = Option.getOrUndefined(flags.host) ??
        (yield* Config.String("HOST").pipe(Config.withDefault("localhost")).parse(provider))
      const tokenSet = yield* Config.String("GITLAB_TOKEN").pipe(
        Config.withDefault(""),
        Config.map((token) => token !== "")
      ).parse(provider)

      // Built files by path, with hashed assets cached for good; any other
      // page is the app itself (client-side routes).
      const Static = Layer.mergeAll(
        HttpStaticServer.layer({
          root: path.join(client, "assets"),
          prefix: "/assets",
          cacheControl: "public, max-age=31536000, immutable"
        }),
        HttpStaticServer.layer({ root: client, spa: true, cacheControl: "no-cache" })
      )

      const url = `http://${host}:${port}`
      // Once the server listens.
      const Announce = Layer.effectDiscard(
        Effect.gen(function*() {
          yield* HttpServer.HttpServer
          yield* Console.log(`Refinements ${url}${demo ? " (demo)" : ""}`)
          yield* Console.log(`Settings    ${configFile}`)
          if (!demo && !tokenSet) yield* Console.log("            set GITLAB_TOKEN there, or try --demo")
          if (flags.open) {
            const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open"
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            yield* spawner.exitCode(ChildProcess.make(opener, [url])).pipe(Effect.ignore, Effect.forkDetach)
          }
        })
      )

      const App = Layer.mergeAll(
        HttpRouter.serve(Layer.mergeAll(ApiRoutes, Static), { disableListenLog: true, disableLogger: true }),
        Announce
      ).pipe(
        Layer.provide(NodeHttpServer.layer(createServer, { port, host })),
        Layer.provide(ConfigProvider.layer(provider))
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
    Command.withDescription(`Talk through a GitLab issue, get grilled by Claude, publish the refined ticket.

Settings: ${configFile}
Data:     ${dataDir}`)
  )

  return yield* Command.run(command, { version })
})

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
