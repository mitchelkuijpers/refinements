import { Context, Effect, Layer, Queue, Schema, type Scope, Stream } from "effect"

export class RecorderError
  extends Schema.TaggedError<RecorderError, { readonly brand: unique symbol }>()("RecorderError", {
    message: Schema.String
  })
{}

export const MICROPHONE_NOT_ALLOWED = "The browser isn't allowed to use the microphone."

export interface Recording {
  readonly audio: Blob
  readonly durationMs: number
}

export interface Level {
  readonly level: number
  readonly elapsedMs: number
}

export interface Capture {
  readonly levels: Stream.Stream<Level>
  readonly stop: Effect.Effect<Recording, RecorderError>
}

interface Microphone {
  readonly stream: MediaStream
  readonly recorder: MediaRecorder
  readonly chunks: Array<Blob>
  readonly context: AudioContext
  readonly analyser: AnalyserNode
  readonly startedAt: number
}

export class Recorder extends Context.Service<Recorder, {
  readonly start: Effect.Effect<void, RecorderError>
  readonly stop: Effect.Effect<Recording, RecorderError>
  readonly cancel: Effect.Effect<void>
  readonly levels: Stream.Stream<Level>
  readonly capture: Effect.Effect<Capture, RecorderError, Scope.Scope>
}>()("refinements/Recorder") {
  static readonly layerBrowser = Layer.sync(Recorder, () => {
    let active: Microphone | undefined

    const close = (microphone: Microphone) => {
      if (microphone.recorder.state !== "inactive") microphone.recorder.stop()
      microphone.stream.getTracks().forEach((track) => track.stop())
      if (microphone.context.state !== "closed") void microphone.context.close()
    }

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

    const open = Effect.tryPromise({
      try: async (signal): Promise<Microphone> => {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
        })
        let context: AudioContext | undefined
        try {
          if (signal.aborted) throw new DOMException("The microphone is no longer needed.", "AbortError")
          const type = mimeType()
          const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
          const chunks: Array<Blob> = []
          recorder.ondataavailable = (event) => {
            if (event.data.size > 0) chunks.push(event.data)
          }
          context = new AudioContext()
          const analyser = context.createAnalyser()
          analyser.fftSize = 1024
          context.createMediaStreamSource(stream).connect(analyser)
          recorder.start(1000)
          return { stream, recorder, chunks, context, analyser, startedAt: performance.now() }
        } catch (error) {
          stream.getTracks().forEach((track) => track.stop())
          if (context !== undefined) void context.close()
          throw error
        }
      },
      catch: (error) =>
        new RecorderError({
          message: error instanceof DOMException && error.name === "NotAllowedError"
            ? MICROPHONE_NOT_ALLOWED
            : `Couldn't start the microphone: ${String(error)}`
        })
    })

    const start = Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        release()
        return restore(open)
      }).pipe(Effect.map((microphone) => {
        active = microphone
      }))
    )

    const stopOf = (microphone: Microphone, onStopped: () => void) =>
      Effect.callback<Recording, RecorderError>((resume) => {
        const durationMs = performance.now() - microphone.startedAt
        microphone.recorder.onstop = () => {
          const audio = new Blob(microphone.chunks, { type: microphone.recorder.mimeType || "audio/webm" })
          onStopped()
          resume(Effect.succeed({ audio, durationMs }))
        }
        microphone.recorder.stop()
      })

    const stop = Effect.suspend(() => {
      const current = active
      if (!current) return Effect.fail(new RecorderError({ message: "Nothing is being recorded." }))
      return stopOf(current, release)
    })

    const cancel = Effect.sync(() => {
      if (active && active.recorder.state !== "inactive") active.recorder.stop()
      release()
    })

    const levelsOf = (current: () => Microphone | undefined) =>
      Stream.callback<Level>((queue) =>
        Effect.gen(function*() {
          const buffer = new Float32Array(1024)
          let microphone = current()
          while (microphone) {
            microphone.analyser.getFloatTimeDomainData(buffer)
            let sum = 0
            for (const sample of buffer) sum += sample * sample
            const rms = Math.sqrt(sum / buffer.length)
            const level = Math.min(1, Math.pow(rms * 6, 0.6))
            yield* Queue.offer(queue, { level, elapsedMs: performance.now() - microphone.startedAt })
            yield* Effect.sleep("60 millis")
            microphone = current()
          }
          yield* Queue.end(queue)
        })
      )

    const capture = Effect.uninterruptibleMask((restore) =>
      restore(open).pipe(Effect.tap((microphone) => Effect.addFinalizer(() => Effect.sync(() => close(microphone)))))
    ).pipe(
      Effect.map((microphone): Capture => {
        let live = true
        return {
          levels: levelsOf(() => (live ? microphone : undefined)),
          stop: Effect.suspend(() =>
            live && microphone.recorder.state !== "inactive"
              ? stopOf(microphone, () => {
                live = false
                close(microphone)
              })
              : Effect.fail(new RecorderError({ message: "Nothing is being recorded." }))
          )
        }
      })
    )

    return Recorder.of({ start, stop, cancel, levels: levelsOf(() => active), capture })
  })
}
