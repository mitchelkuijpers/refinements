import { Config, Context, Duration, Effect, FileSystem, Layer, Option, Path, Ref, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TranscriberError } from "../src/domain/Api.ts"
import type { TranscriberState } from "../src/domain/Setup.ts"

export interface HexStatus {
  readonly available: boolean
  readonly state: TranscriberState
  readonly detail: string
}

interface HexProblem {
  readonly state: "not-installed" | "not-answering"
  readonly message: string
}

export class Hex extends Context.Service<Hex, {
  readonly status: Effect.Effect<HexStatus>
  readonly probe: Effect.Effect<HexStatus>
  readonly transcribe: (audio: Uint8Array, mime: string) => Effect.Effect<string, TranscriberError>
}>()("refinements/Hex") {
  static readonly layer = Layer.effect(
    Hex,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const model = yield* Config.String("HEX_MODEL").pipe(Config.option)

      const home = yield* Config.String("HOME").pipe(Config.withDefault(""))
      const appBins = ["/Applications", path.join(home, "Applications")].map((dir) =>
        path.join(dir, "Hex.app", "Contents", "MacOS", "hex")
      )
      const bin = Config.String("HEX_BIN").pipe(
        Config.option,
        Effect.orElseSucceed(() => Option.none<string>()),
        Effect.flatMap(Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            Effect.findFirst(appBins, (file) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))).pipe(
              Effect.map(Option.getOrElse(() => "hex"))
            )
        }))
      )

      const text = (stream: Stream.Stream<Uint8Array, unknown>) =>
        stream.pipe(Stream.decodeText(), Stream.mkString, Effect.orElseSucceed(() => ""))

      const exec = (args: ReadonlyArray<string>, timeout: Duration.Input) =>
        Effect.gen(function*() {
          const file = yield* bin
          const handle = yield* spawner.spawn(ChildProcess.make(file, args)).pipe(
            Effect.mapError((): HexProblem => ({
              state: "not-installed",
              message:
                `Can't find the hex CLI (${file}). Install Hex in Applications, or set HEX_BIN in the settings file and restart.`
            }))
          )
          const [stdout, stderr, code] = yield* Effect.all(
            [text(handle.stdout), text(handle.stderr), handle.exitCode.pipe(Effect.orElseSucceed(() => 1))],
            { concurrency: "unbounded" }
          )
          return { code: Number(code), stdout: stdout.trim(), stderr: stderr.trim() }
        }).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail<HexProblem>({ state: "not-answering", message: "Hex took too long." })
          })
        )

      const known = yield* Ref.make(Option.none<HexStatus>())

      const probe = exec(["--version"], "5 seconds").pipe(
        Effect.map(({ code, stderr, stdout }): HexStatus =>
          code === 0
            ? { available: true, state: "ready", detail: stdout || "hex" }
            : { available: false, state: "not-answering", detail: stderr || `hex exited with ${code}` }
        ),
        Effect.catch((problem) =>
          Effect.succeed<HexStatus>({
            available: false,
            state: problem.state,
            detail: problem.state === "not-answering" ? "Hex didn't answer within 5 seconds." : problem.message
          })
        ),
        Effect.tap((status) => Ref.set(known, status.available ? Option.some(status) : Option.none()))
      )

      return Hex.of({
        status: Ref.get(known).pipe(
          Effect.flatMap(Option.match({
            onSome: Effect.succeed,
            onNone: () => probe
          }))
        ),
        probe,
        transcribe: Effect.fn("Hex.transcribe")(
          function*(audio, mime) {
            const dir = yield* fs.makeTempDirectoryScoped({ prefix: "refinements-" })
            const file = path.join(dir, `recording.${extensionFor(mime)}`)
            yield* fs.writeFile(file, audio)
            const { code, stderr, stdout } = yield* exec(
              ["transcribe", file, ...Option.match(model, { onNone: () => [], onSome: (m) => ["--model", m] })],
              "10 minutes"
            ).pipe(Effect.mapError((problem) => new TranscriberError({ message: problem.message })))
            if (code === noSpeechExitCode) return ""
            if (code !== 0) {
              return yield* new TranscriberError({ message: stderr || `hex transcribe exited with ${code}` })
            }
            return stdout
          },
          Effect.scoped,
          Effect.catchTag("PlatformError", (error) => Effect.fail(new TranscriberError({ message: error.message })))
        )
      })
    })
  )
}

const noSpeechExitCode = 4

const extensionFor = (mime: string) =>
  mime.includes("webm") ?
    "webm"
    : mime.includes("mp4") || mime.includes("m4a") ?
    "m4a"
    : mime.includes("ogg") ?
    "ogg"
    : mime.includes("wav") ?
    "wav"
    : "webm"
