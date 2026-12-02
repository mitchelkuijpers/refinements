import { Clock, Effect, Layer } from "effect"
import type { Turn } from "../src/domain/Capture.ts"
import { SCRIPTED_BISCOTTI } from "../src/domain/Setup.ts"
import { Biscotti, type CaptureCheck } from "./Biscotti.ts"

const RECORDS_FOR_MS = 6000
const TRANSCRIBES_FOR_MS = 3000

const DISCUSSION: ReadonlyArray<Turn> = [
  { speaker: "Sanne", text: "The support team keeps asking for this, so let's keep the first version small." },
  { speaker: "Speaker 2", text: "Agreed. Do we need it for every customer, or only the ones on the new plan?" },
  { speaker: "Sanne", text: "Only the new plan. The rest can wait until we know it works." },
  { speaker: "Daan", text: "Then I'd leave the export out of this ticket." }
]

const ANSWER: ReadonlyArray<Turn> = [
  { speaker: "Daan", text: "Anyone in the session, it's one laptop in the room anyway." },
  { speaker: "Sanne", text: "Yes, but keep who changed it in the transcript comment." }
]

export const layer = Layer.succeed(
  Biscotti,
  Biscotti.of({
    status: Effect.succeed({ available: true, state: "ready", detail: SCRIPTED_BISCOTTI }),
    start: () => Effect.void,
    check: Effect.fnUntraced(function*(capture) {
      const meetingId = capture.meetingId ?? "demo-meeting"
      const waited = (yield* Clock.currentTimeMillis) - new Date(capture.startedAt).getTime()
      const waiting = (stage: "recording" | "transcribing", detail: string): CaptureCheck => ({
        _tag: "Waiting",
        stage,
        meetingId,
        detail
      })
      if (waited < RECORDS_FOR_MS) return waiting("recording", "Demo mode: this one stops by itself in a few seconds.")
      if (waited < RECORDS_FOR_MS + TRANSCRIBES_FOR_MS) return waiting("transcribing", "")
      return {
        _tag: "Ready",
        meetingId,
        turns: capture.title.includes("answer") ? ANSWER : DISCUSSION,
        durationMs: RECORDS_FOR_MS
      } satisfies CaptureCheck
    })
  })
)
