import { Config, Context, Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect"
import { Language } from "../src/domain/Session.ts"

const Stored = Schema.fromJsonString(Schema.Struct({ language: Schema.optionalKey(Schema.NullOr(Language)) }))

export class Preferences extends Context.Service<Preferences, {
  readonly language: Effect.Effect<Language | null>
  readonly setLanguage: (language: Language) => Effect.Effect<void>
}>()("refinements/Preferences") {
  static readonly layer = Layer.effect(
    Preferences,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = path.resolve(yield* Config.String("DATA_DIR").pipe(Config.withDefault("data")))
      const file = path.join(dir, "preferences.json")

      const oneWriteAtATime = yield* Semaphore.make(1)

      const read = fs.readFileString(file).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
        Effect.orElseSucceed(() => ({ language: null }))
      )

      return Preferences.of({
        language: Effect.map(read, (stored) => stored.language ?? null),
        setLanguage: Effect.fn("Preferences.setLanguage")(
          function*(language) {
            const stored = yield* read
            yield* fs.makeDirectory(dir, { recursive: true })
            yield* fs.writeFileString(`${file}.tmp`, JSON.stringify({ ...stored, language }, null, 2))
            yield* fs.rename(`${file}.tmp`, file)
          },
          oneWriteAtATime.withPermits(1),
          Effect.orDie
        )
      })
    })
  )
}
