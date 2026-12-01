import { Config, Context, Duration, Effect, FileSystem, Layer, Option, Path, Ref, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { HexError } from "../src/domain/Api.ts"

// Transcription goes through Hex's CLI: `hex transcribe <file>` uses the
// running Hex app (and its Parakeet v3 model) over Hex's local API, or starts
// an embedded service when Hex isn't running. It decodes WebM/Opus and MP4
// itself, so the browser's MediaRecorder output goes in as-is.

export interface HexStatus {
  readonly available: boolean
  readonly detail: string
}

export class Hex extends Context.Service<Hex, {
  // Whether the CLI runs. Remembered once it does; re-checked while it
  // doesn't, since someone may have just started Hex.
  readonly status: Effect.Effect<HexStatus>
  // The text Hex heard, or "" when it heard no speech at all.
  readonly transcribe: (audio: Uint8Array, mime: string) => Effect.Effect<string, HexError>
}>()("refinements/Hex") {
  static readonly layer = Layer.effect(
    Hex,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const model = yield* Config.String("HEX_MODEL").pipe(Config.option)

      // HEX_BIN when set, else the CLI inside the installed app (Hex doesn't
      // put it on PATH), else `hex` on PATH.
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

      // Hex's exit code matters (4: no speech), so a non-zero exit isn't an error here.
      const exec = (args: ReadonlyArray<string>, timeout: Duration.Input) =>
        Effect.gen(function*() {
          const file = yield* bin
          const handle = yield* spawner.spawn(ChildProcess.make(file, args)).pipe(
            Effect.mapError(() => new HexError({ message: `Can't find the hex CLI (${file}). Install Hex in Applications, or set HEX_BIN.` }))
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
            orElse: () => Effect.fail(new HexError({ message: "Hex took too long." }))
          })
        )

      const check = exec(["--version"], "5 seconds").pipe(
        Effect.map(({ code, stderr, stdout }): HexStatus =>
          code === 0
            ? { available: true, detail: stdout || "hex" }
            : { available: false, detail: stderr || `hex exited with ${code}` }
        ),
        Effect.catch((error) => Effect.succeed<HexStatus>({ available: false, detail: error.message }))
      )

      const known = yield* Ref.make(Option.none<HexStatus>())

      return Hex.of({
        status: Ref.get(known).pipe(
          Effect.flatMap(Option.match({
            onSome: Effect.succeed,
            onNone: () => Effect.tap(check, (status) => status.available ? Ref.set(known, Option.some(status)) : Effect.void)
          }))
        ),
        transcribe: Effect.fn("Hex.transcribe")(function*(audio, mime) {
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "refinements-" })
          const file = path.join(dir, `recording.${extensionFor(mime)}`)
          yield* fs.writeFile(file, audio)
          const { code, stderr, stdout } = yield* exec(
            ["transcribe", file, ...Option.match(model, { onNone: () => [], onSome: (m) => ["--model", m] })],
            "10 minutes"
          )
          // Exit 4: Hex heard no speech at all.
          if (code === 4) return ""
          if (code !== 0) return yield* new HexError({ message: stderr || `hex transcribe exited with ${code}` })
          return stdout
        }, Effect.scoped, Effect.catchTag("PlatformError", (error) => Effect.fail(new HexError({ message: error.message }))))
      })
    })
  )
}

const extensionFor = (mime: string) =>
  mime.includes("webm") ? "webm"
  : mime.includes("mp4") || mime.includes("m4a") ? "m4a"
  : mime.includes("ogg") ? "ogg"
  : mime.includes("wav") ? "wav"
  : "webm"
