import { Context, Effect, Layer, Queue, Schema, Stream } from "effect"

// The laptop's microphone. One recording at a time: start, watch the level
// while the team talks, stop to get the audio back for Hex to transcribe.

export class RecorderError extends Schema.TaggedError<RecorderError, { readonly brand: unique symbol }>()("RecorderError", {
  message: Schema.String
}) {}

export interface Recording {
  readonly audio: Blob
  readonly durationMs: number
}

export interface Level {
  readonly level: number
  readonly elapsedMs: number
}

export class Recorder extends Context.Service<Recorder, {
  readonly start: Effect.Effect<void, RecorderError>
  readonly stop: Effect.Effect<Recording, RecorderError>
  readonly cancel: Effect.Effect<void>
  readonly levels: Stream.Stream<Level>
}>()("refinements/Recorder") {
  static readonly layerBrowser = Layer.sync(Recorder, () => {
    let active:
      | {
        readonly stream: MediaStream
        readonly recorder: MediaRecorder
        readonly chunks: Array<Blob>
        readonly context: AudioContext
        readonly analyser: AnalyserNode
        readonly startedAt: number
      }
      | undefined

    const release = () => {
      if (!active) return
      active.stream.getTracks().forEach((track) => track.stop())
      void active.context.close()
      active = undefined
    }

    const mimeType = () =>
      ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((type) =>
        MediaRecorder.isTypeSupported(type)
      ) ?? ""

    const start = Effect.tryPromise({
      try: async () => {
        release()
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
        })
        const type = mimeType()
        const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
        const chunks: Array<Blob> = []
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.push(event.data)
        }
        const context = new AudioContext()
        const analyser = context.createAnalyser()
        analyser.fftSize = 1024
        context.createMediaStreamSource(stream).connect(analyser)
        recorder.start(1000)
        active = { stream, recorder, chunks, context, analyser, startedAt: performance.now() }
      },
      catch: (error) =>
        new RecorderError({
          message: error instanceof DOMException && error.name === "NotAllowedError"
            ? "The browser isn't allowed to use the microphone."
            : `Couldn't start the microphone: ${String(error)}`
        })
    })

    const stop = Effect.callback<Recording, RecorderError>((resume) => {
      const current = active
      if (!current) {
        resume(Effect.fail(new RecorderError({ message: "Nothing is being recorded." })))
        return
      }
      const durationMs = performance.now() - current.startedAt
      current.recorder.onstop = () => {
        const audio = new Blob(current.chunks, { type: current.recorder.mimeType || "audio/webm" })
        release()
        resume(Effect.succeed({ audio, durationMs }))
      }
      current.recorder.stop()
    })

    const cancel = Effect.sync(() => {
      if (active && active.recorder.state !== "inactive") active.recorder.stop()
      release()
    })

    // The loudness of the last ~50 ms, eased so quiet speech still moves the
    // meter. Ends with the recording.
    const levels = Stream.callback<Level>((queue) =>
      Effect.gen(function*() {
        const buffer = new Float32Array(1024)
        while (active) {
          active.analyser.getFloatTimeDomainData(buffer)
          let sum = 0
          for (const sample of buffer) sum += sample * sample
          const rms = Math.sqrt(sum / buffer.length)
          const level = Math.min(1, Math.pow(rms * 6, 0.6))
          yield* Queue.offer(queue, { level, elapsedMs: performance.now() - active.startedAt })
          yield* Effect.sleep("60 millis")
        }
        yield* Queue.end(queue)
      })
    )

    return Recorder.of({ start, stop, cancel, levels })
  })
}
