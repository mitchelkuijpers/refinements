import { Config, Context, Effect, Layer, Option } from "effect"
import type { TranscriberError } from "../src/domain/Api.ts"
import { TranscriberEngine } from "../src/domain/Capture.ts"
import type { TranscriberState } from "../src/domain/Setup.ts"
import { Biscotti, type CaptureCheck, type PendingCapture } from "./Biscotti.ts"
import { DemoMode } from "./Demo.ts"
import { Hex } from "./Hex.ts"

export interface TranscriberStatus {
  readonly available: boolean
  readonly state: TranscriberState
  readonly detail: string
}

export type TranscriberShape =
  | {
    readonly engine: "hex"
    readonly status: Effect.Effect<TranscriberStatus>
    readonly probe: Effect.Effect<TranscriberStatus>
    readonly transcribe: (audio: Uint8Array, mime: string) => Effect.Effect<string, TranscriberError>
  }
  | {
    readonly engine: "biscotti"
    readonly status: Effect.Effect<TranscriberStatus>
    readonly probe: Effect.Effect<TranscriberStatus>
    readonly start: (title: string) => Effect.Effect<void, TranscriberError>
    readonly check: (capture: PendingCapture) => Effect.Effect<CaptureCheck>
  }

const Engine = Config.schema(TranscriberEngine, "TRANSCRIBER").pipe(Config.withDefault("hex"))

const scriptedInDemo = Effect.gen(function*() {
  const pointedAtAServer = Option.isSome(yield* Config.String("BISCOTTI_MCP_URL").pipe(Config.option))
  return (yield* DemoMode) && !pointedAtAServer
})

export class Transcriber extends Context.Service<Transcriber, TranscriberShape>()("refinements/Transcriber") {
  static readonly layerHex = Layer.effect(
    Transcriber,
    Effect.gen(function*() {
      const hex = yield* Hex
      return Transcriber.of({ engine: "hex", status: hex.status, probe: hex.probe, transcribe: hex.transcribe })
    })
  ).pipe(Layer.provide(Hex.layer))

  static readonly layerBiscotti = Layer.effect(
    Transcriber,
    Effect.gen(function*() {
      const biscotti = yield* Biscotti
      return Transcriber.of({
        engine: "biscotti",
        status: biscotti.status,
        probe: biscotti.status,
        start: biscotti.start,
        check: biscotti.check
      })
    })
  ).pipe(
    Layer.provide(Layer.unwrap(Effect.gen(function*() {
      if (yield* scriptedInDemo) return (yield* Effect.promise(() => import("./BiscottiFake.ts"))).layer
      return Biscotti.layer
    })))
  )

  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    const chosen: Layer.Layer<
      Transcriber,
      Config.ConfigError,
      Layer.Services<typeof Transcriber.layerHex | typeof Transcriber.layerBiscotti>
    > = (yield* Engine) === "biscotti" ? Transcriber.layerBiscotti : Transcriber.layerHex
    return chosen
  }))
}
