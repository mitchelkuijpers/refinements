import { ConfigProvider, Effect, Scope } from "effect"
import { spawnSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Page } from "playwright"
import { createServer as createVite } from "vite"
import { makeNodeHandler } from "../server/Http.ts"
import { transcriptNote } from "../server/TranscriptNote.ts"
import type { Session } from "../src/domain/Session.ts"
import { startFakeBiscotti } from "./fake-biscotti.ts"

const OUT = "test-results/transcription"
const ISSUE = "avisi/solutions/customer-portal#29"
const only = process.argv[2]

const failures: Array<string> = []
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) console.log(`  ok  ${name}`)
  else {
    const shown = typeof detail === "string" ? detail : JSON.stringify(detail)
    console.log(`FAIL  ${name}${shown === "" ? "" : `  ${shown}`}`)
    failures.push(name)
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async <A>(what: () => Promise<A>, done: (value: A) => boolean, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs
  let value = await what()
  while (!done(value) && Date.now() < deadline) {
    await sleep(400)
    value = await what()
  }
  return value
}

const work = await mkdtemp(join(tmpdir(), "refinements-verify-"))
let dataDirs = 0

const startApp = async (settings: Record<string, string>) => {
  const scope = Scope.makeUnsafe()
  const config = { DEMO: "1", DATA_DIR: join(work, `data-${++dataDirs}`), REPO_PATH: process.cwd(), ...settings }
  const handler = await Effect.runPromise(
    makeNodeHandler.pipe(
      Scope.provide(scope),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(config)))
    )
  )
  const server = createHttpServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const base = `http://127.0.0.1:${address !== null && typeof address === "object" ? address.port : 0}/api`
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : body instanceof Uint8Array
        ? { body: new Blob([new Uint8Array(body)]), headers: { "content-type": "application/octet-stream" } }
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
    })
    const text = await response.text()
    return { status: response.status, body: text === "" ? null : JSON.parse(text) }
  }
  return {
    call,
    session: async (issue = ISSUE) =>
      (await call("POST", "/sessions", { issue, repoPath: "", language: "en" })).body as Session,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

type App = Awaited<ReturnType<typeof startApp>>

const hexStub = async () => {
  const bin = join(work, "hex")
  await writeFile(
    bin,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "hex 0.0-stub"; exit 0; fi
if [ "$1" = "transcribe" ]; then
  if grep -q SILENCE "$2"; then exit 4; fi
  echo "Stub transcript of $(wc -c < "$2" | tr -d ' ') bytes from $(basename "$2")"
  exit 0
fi
exit 2
`
  )
  await chmod(bin, 0o755)
  return bin
}

const verifyHex = async () => {
  console.log("\nHex (a stub hex CLI on HEX_BIN)")
  const app = await startApp({ HEX_BIN: await hexStub() })
  const config = (await app.call("GET", "/config")).body
  check("config names hex and finds it", config.transcriber.engine === "hex" && config.transcriber.available, config)
  check("config carries the hex version", config.transcriber.detail === "hex 0.0-stub", config.transcriber)
  const session = await app.session()
  const audio = new TextEncoder().encode("not really audio")
  const recorded = await app.call("POST", `/sessions/${session.id}/recordings?ms=1200&mime=audio%2Fwebm`, audio)
  const segment = (recorded.body as Session).transcript?.[0]
  check(
    "an uploaded recording becomes a discussion segment",
    recorded.status === 200 && segment?.kind === "discussion",
    recorded
  )
  check(
    "the segment holds what hex printed, for the uploaded bytes",
    segment?.text === `Stub transcript of ${audio.length} bytes from recording.webm` && segment.durationMs === 1200,
    segment
  )
  check("a hex segment has no speaker labels", segment !== undefined && segment.speakers === undefined, segment)
  const silent = await app.call(
    "POST",
    `/sessions/${session.id}/recordings?ms=900&mime=audio%2Fwebm`,
    new TextEncoder().encode("SILENCE")
  )
  check("hex exit code 4 is still “no speech”", silent.status === 422 && silent.body._tag === "NoSpeech", silent)
  const capture = await app.call("POST", `/sessions/${session.id}/capture`, { question: null })
  check("starting a Biscotti recording is refused under hex", capture.status === 400, capture)
  await app.close()

  const missing = await startApp({ HEX_BIN: join(work, "no-such-hex") })
  const absent = (await missing.call("GET", "/config")).body
  check("a missing hex CLI shows as unavailable", absent.transcriber.available === false, absent)
  const other = await missing.session()
  const failed = await missing.call("POST", `/sessions/${other.id}/recordings?ms=900&mime=audio%2Fwebm`, audio)
  check(
    "transcribing without hex fails with the install hint",
    failed.status === 502 && failed.body._tag === "TranscriberError" && /HEX_BIN/.test(failed.body.message),
    failed
  )
  await missing.close()
}

const biscottiSettings = (fake: { url: string; port: number }, extra: Record<string, string> = {}) => ({
  TRANSCRIBER: "biscotti",
  BISCOTTI_MCP_URL: fake.url,
  BISCOTTI_OPEN: `${process.execPath} scripts/fake-biscotti.ts open --port ${fake.port}`,
  ...extra
})

const poll = (app: App, id: string) => app.call("POST", `/sessions/${id}/capture/import`)

const happyPath = async (label: string, sse: boolean) => {
  const fake = await startFakeBiscotti({ port: 0, transcribeSeconds: 2, sse })
  const app = await startApp(biscottiSettings(fake))
  const config = (await app.call("GET", "/config")).body
  check(
    `${label}: config names biscotti and reaches its MCP server`,
    config.transcriber.engine === "biscotti" && config.transcriber.available &&
      config.transcriber.detail === "Biscotti 0.0.0-fake",
    config
  )
  const session = await app.session()
  const upload = await app.call("POST", `/sessions/${session.id}/recordings?ms=1&mime=audio%2Fwebm`, new Uint8Array(4))
  check(`${label}: uploading audio is refused under biscotti`, upload.status === 400, upload)

  const started = await app.call("POST", `/sessions/${session.id}/capture`, { question: null })
  const capture = (started.body as Session).capture
  check(
    `${label}: record opens biscotti://record with the issue in the title`,
    started.status === 200 && capture?.stage === "starting" && capture.title === `Refinement ${ISSUE} · discussion`,
    started
  )
  const again = await app.call("POST", `/sessions/${session.id}/capture`, { question: null })
  check(
    `${label}: a second record press keeps the same capture`,
    (again.body as Session).capture?.id === capture?.id,
    again
  )

  const recording = await poll(app, session.id)
  const found = (recording.body as Session).capture
  check(
    `${label}: the meeting is found by start time and title, still recording`,
    found?.stage === "recording" && typeof found.meetingId === "string",
    recording
  )
  await sleep(1100)
  fake.stop()
  const transcribing = await poll(app, session.id)
  check(
    `${label}: after stop the transcript is “not ready yet”`,
    (transcribing.body as Session).capture?.stage === "transcribing" &&
      (transcribing.body as Session).transcript.length === 0,
    transcribing
  )
  const imported = await until(() => poll(app, session.id), (r) => (r.body as Session).capture === null, 10_000)
  const done = imported.body as Session
  const segment = done.transcript[0]
  check(
    `${label}: the transcript is imported once ready`,
    done.capture === null && done.transcript.length === 1,
    imported
  )
  check(
    `${label}: turns keep their speaker, timestamps dropped, same-speaker lines merged`,
    segment?.text === [
      "Sanne: Support keeps asking for this, so let's keep the first version small.",
      "Speaker 1: Agreed. Is it for every customer, or only the ones on the new plan?",
      "Sanne: Only the new plan. The rest can wait until we know it works.",
      "Daan: Then I'd leave the export out of this ticket."
    ].join("\n\n"),
    segment
  )
  check(
    `${label}: the segment lists its speakers and Biscotti's duration`,
    JSON.stringify(segment?.speakers) === JSON.stringify(["Sanne", "Speaker 1", "Daan"]) &&
      segment?.kind === "discussion" && (segment?.durationMs ?? 0) >= 1000,
    segment
  )
  const after = await poll(app, session.id)
  check(`${label}: polling again doesn't import twice`, (after.body as Session).transcript.length === 1, after)
  return { fake, app, session: done }
}

const verifyBiscotti = async () => {
  console.log("\nBiscotti (the real client against scripts/fake-biscotti.ts)")
  const { app, fake, session } = await happyPath("json", false)
  const id = session.id

  await app.call("POST", `/sessions/${id}/grill`)
  const grilled = await until(
    async () => (await app.call("GET", `/sessions/${id}`)).body as Session,
    (s) => s.agent.status === "idle" && s.questions.length > 0,
    20_000
  )
  const question = grilled.questions[1]!
  const answering = await app.call("POST", `/sessions/${id}/capture`, { question: question.id })
  check(
    "an answer is recorded under its own title",
    (answering.body as Session).capture?.title === `Refinement ${ISSUE} · answer 2`,
    answering
  )
  await poll(app, id)
  fake.stop()
  const answered = (await until(() => poll(app, id), (r) => (r.body as Session).capture === null, 10_000))
    .body as Session
  const answer = answered.transcript.at(-1)
  check(
    "the imported answer is tied to the question, which stays open until the team moves on",
    answer?.kind === "answer" && answer.questionId === question.id &&
      answered.questions.find((q) => q.id === question.id)?.status === "open" && answered.agent.status === "idle",
    answered
  )
  const unanswered = await app.call("POST", `/sessions/${id}/questions/${grilled.questions[0]!.id}/done`)
  check("a question without an answer can't be marked done", unanswered.status === 400, unanswered)
  const done = await app.call("POST", `/sessions/${id}/questions/${question.id}/done`)
  check(
    "“Next” marks it answered, and doesn't start a round while others are open",
    (done.body as Session).questions.find((q) => q.id === question.id)?.status === "answered" &&
      (done.body as Session).agent.status === "idle",
    done
  )
  const fixed = answer!.text.replace("Support keeps asking", "Support keeps on asking")
  const edited = await app.call("PUT", `/sessions/${id}/segments/${answer!.id}`, { text: fixed })
  check(
    "an answer part can be corrected, speakers kept",
    (edited.body as Session).transcript.find((s) => s.id === answer!.id)?.text === fixed &&
      JSON.stringify((edited.body as Session).transcript.find((s) => s.id === answer!.id)?.speakers) ===
        JSON.stringify(answer!.speakers),
    edited
  )
  const blank = await app.call("PUT", `/sessions/${id}/segments/${answer!.id}`, { text: "  " })
  check("…but not emptied", blank.status === 400, blank)
  const note = transcriptNote(edited.body as Session)
  check(
    "the published comment shows bold speaker names, one paragraph per turn",
    note.includes("> **Sanne:** Support keeps on asking for this") && note.includes("\n> \n> **Speaker 1:** Agreed."),
    note
  )
  await writeFile(join(OUT, "transcript-comment.md"), `${note}\n`)

  const bogus = await app.call("POST", `/sessions/${id}/capture`, { question: "nope" })
  check("an unknown question is refused before Biscotti is opened", bogus.status === 400, bogus)

  await app.call("POST", `/sessions/${id}/capture`, { question: null })
  await poll(app, id)
  fake.stop("silent")
  const silent = await until(() => poll(app, id), (r) => r.status !== 200, 10_000)
  check("an empty transcript is “no speech”", silent.status === 422 && silent.body._tag === "NoSpeech", silent)
  const cleared = (await app.call("GET", `/sessions/${id}`)).body as Session
  check(
    "…and the capture is cleared, nothing stored",
    cleared.capture === null && cleared.transcript.length === 2,
    cleared
  )

  await app.call("POST", `/sessions/${id}/capture`, { question: null })
  await poll(app, id)
  fake.stop("fail")
  await sleep(2500)
  const stuck = await poll(app, id)
  check(
    "a transcription that never finishes keeps saying “transcribing”",
    stuck.status === 200 && (stuck.body as Session).capture?.stage === "transcribing",
    stuck
  )
  const cancelled = await app.call("DELETE", `/sessions/${id}/capture`)
  check(
    "cancelling clears the capture",
    cancelled.status === 200 && (cancelled.body as Session).capture === null,
    cancelled
  )
  const idle = await poll(app, id)
  check(
    "polling without a capture changes nothing",
    idle.status === 200 && (idle.body as Session).transcript.length === 2,
    idle
  )

  const meant = ((await app.call("POST", `/sessions/${id}/capture`, { question: null })).body as Session).capture
  await poll(app, id)
  fake.stop()
  await sleep(2500)
  const stale = await app.call("POST", `/sessions/${id}/capture/import?capture=not-${meant?.id}`)
  check(
    "an import naming a capture that isn't the pending one changes nothing",
    stale.status === 200 && (stale.body as Session).capture?.id === meant?.id &&
      (stale.body as Session).capture?.stage === "recording" && (stale.body as Session).transcript.length === 2,
    stale
  )
  const meantImport = await until(
    () => app.call("POST", `/sessions/${id}/capture/import?capture=${meant?.id}`),
    (r) => (r.body as Session).capture === null,
    10_000
  )
  const landed = (meantImport.body as Session).transcript
  check(
    "…while naming the pending one imports it",
    landed.length === 3 && landed.at(-1)?.captureId === meant?.id,
    meantImport
  )

  fake.setCalendarEvent("Sprint refinement")
  await app.call("POST", `/sessions/${id}/capture`, { question: null })
  const renamed = await poll(app, id)
  check(
    "a recording Biscotti renamed after a calendar event is still found",
    (renamed.body as Session).capture?.stage === "recording" && (renamed.body as Session).capture?.meetingId !== null,
    renamed
  )
  fake.setCalendarEvent(undefined)
  fake.setReadsFail(true)
  const hiccup = await poll(app, id)
  const hiccupCapture = (hiccup.body as Session).capture
  check(
    "a failed read in Biscotti keeps the capture and passes on what it said",
    hiccup.status === 200 && hiccupCapture?.stage === "unreachable" && /Try again/.test(hiccupCapture.detail),
    hiccup
  )
  fake.setReadsFail(false)
  const skipping = await app.call("GET", `/sessions/${id}`)
  const blocked = await app.call("POST", `/sessions/${id}/publish`)
  check(
    "publishing waits for a recording that is still on its way",
    (skipping.body as Session).capture !== null && blocked.status === 400 && /Biscotti/.test(blocked.body.message),
    blocked
  )
  const before = (skipping.body as Session).transcript.length
  fake.stop()
  const late = (await until(() => poll(app, id), (r) => (r.body as Session).capture === null, 10_000)).body as Session
  check("…and the renamed recording is imported once it is transcribed", late.transcript.length === before + 1, late)

  await app.call("POST", `/sessions/${id}/capture`, { question: null })
  await poll(app, id)
  fake.remove()
  const gone = await poll(app, id)
  check(
    "a meeting deleted in Biscotti ends the capture with a clear message",
    gone.status === 502 && /deleted in Biscotti/.test(gone.body.message),
    gone
  )
  check("…and the capture is cleared", ((await app.call("GET", `/sessions/${id}`)).body as Session).capture === null)

  fake.setOnboarding(true)
  const dropped = await app.call("POST", `/sessions/${id}/capture`, { question: null })
  const waiting = await poll(app, id)
  check(
    "when Biscotti drops the link, it first says “starting”",
    dropped.status === 200 && (waiting.body as Session).capture?.stage === "starting",
    waiting
  )
  console.log("      (waiting 20 s for the “no meeting found” verdict)")
  const lost = await until(() => poll(app, id), (r) => (r.body as Session).capture?.stage === "missing", 25_000)
  const lostCapture = (lost.body as Session).capture
  check(
    "after 20 s without a matching meeting it says so",
    lostCapture?.stage === "missing" && /hasn't started a new recording/.test(lostCapture.detail),
    lost
  )
  fake.setOnboarding(false)

  await fake.close()
  const unreachable = await poll(app, id)
  const offline = (unreachable.body as Session).capture
  check(
    "with the MCP server gone, a pending capture says how to switch it on",
    unreachable.status === 200 && offline?.stage === "unreachable" && /Settings → General → MCP/.test(offline.detail),
    unreachable
  )
  await app.call("DELETE", `/sessions/${id}/capture`)
  const refused = await app.call("POST", `/sessions/${id}/capture`, { question: null })
  check(
    "record is refused before opening Biscotti when MCP is unreachable",
    refused.status === 502 && refused.body._tag === "TranscriberError" && /MCP server/.test(refused.body.message),
    refused
  )
  const down = (await app.call("GET", `/config`)).body
  check("…and config reports Biscotti unavailable", down.transcriber.available === false, down)
  await app.close()

  const sse = await happyPath("sse + session id", true)
  await sse.app.close()
  await sse.fake.close()

  const fake2 = await startFakeBiscotti({ port: 0 })
  for (
    const [name, opener, expected] of [
      ["an opener that isn't there", "no-such-opener-command", /isn't there/],
      ["an opener that fails (Biscotti not installed)", "false", /exited with 1\. Is Biscotti installed\?/]
    ] as const
  ) {
    const broken = await startApp(biscottiSettings(fake2, { BISCOTTI_OPEN: opener }))
    const s = await broken.session()
    const result = await broken.call("POST", `/sessions/${s.id}/capture`, { question: null })
    check(
      `${name} is reported, nothing is left pending`,
      result.status === 502 && expected.test(result.body.message),
      result
    )
    check("…no capture stored", ((await broken.call("GET", `/sessions/${s.id}`)).body as Session).capture === undefined)
    await broken.close()
  }
  const elsewhere = await startApp({
    TRANSCRIBER: "biscotti",
    BISCOTTI_MCP_URL: `http://localhost:${fake2.port}/not-mcp`,
    BISCOTTI_OPEN: "true"
  })
  const wrong = (await elsewhere.call("GET", "/config")).body
  check(
    "something that isn't an MCP server is not mistaken for Biscotti",
    wrong.transcriber.available === false && /refused|not like Biscotti/.test(wrong.transcriber.detail),
    wrong
  )
  await elsewhere.close()
  await fake2.close()

  const scripted = await startApp({ TRANSCRIBER: "biscotti" })
  const demo = (await scripted.call("GET", "/config")).body
  check("demo mode without BISCOTTI_MCP_URL scripts Biscotti", /Demo mode/.test(demo.transcriber.detail), demo)
  const demoSession = await scripted.session()
  await scripted.call("POST", `/sessions/${demoSession.id}/capture`, { question: null })
  const first = await poll(scripted, demoSession.id)
  check("the scripted Biscotti starts out recording", (first.body as Session).capture?.stage === "recording", first)
  const played =
    (await until(() => poll(scripted, demoSession.id), (r) => (r.body as Session).capture === null, 15_000))
      .body as Session
  check(
    "…and delivers a speaker-labelled transcript by itself",
    played.transcript.length === 1 && (played.transcript[0]?.speakers?.length ?? 0) === 3,
    played
  )
  await scripted.close()
}

const talkButton = (page: Page) => page.getByRole("button", { name: /^(Start|Keep) talking$/ })

const passSetup = async (page: Page) => {
  const start = page.getByRole("button", { name: "Start refining" })
  if (await start.isVisible()) {
    await start.click()
    await page.locator(".pick-heading", { hasText: "What are we refining today?" }).waitFor({ timeout: 10_000 })
  }
}

const verifyBrowserHex = async () => {
  console.log("\nBrowser, Hex (a fake microphone and the stub hex CLI)")
  Object.assign(process.env, {
    DEMO: "1",
    HEX_BIN: await hexStub(),
    DATA_DIR: join(work, "data-browser-hex"),
    REPO_PATH: process.cwd()
  })
  const vite = await createVite({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" })
  await vite.listen()
  const base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
  })
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: "light" })
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`))
  const seen = async (name: string, selector: string, text?: string) => {
    const locator = text === undefined ? page.locator(selector) : page.locator(selector, { hasText: text })
    check(name, await locator.first().waitFor({ timeout: 15_000 }).then(() => true, () => false))
  }

  await page.goto(base, { waitUntil: "networkidle" })
  await passSetup(page)
  await page.evaluate(() => {
    const added: Array<string> = []
    Object.assign(window, { announced: added })
    new MutationObserver((records) => {
      for (const record of records) {
        const region = (record.target instanceof Element ? record.target : record.target.parentElement)
          ?.closest(".session > [aria-live]")
        if (region === null || region === undefined) continue
        if (record.type === "characterData") added.push(record.target.textContent ?? "")
        for (const node of record.addedNodes) {
          if (node !== region && region.contains(node)) added.push(node.textContent ?? "")
        }
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  const announced = () => page.evaluate(() => (window as unknown as { announced: Array<string> }).announced)
  check(
    "the top bar shows no transcriber warning when hex is there",
    !(await page.locator(".topbar-status").innerText()).includes("not ready")
  )
  await page.locator("a.pick-row", { hasText: "customer-portal" }).click()
  await page.locator("button.issue-row", { hasText: "Export the transcript" }).click()
  await seen("the session opens with the record button", "button.record-button")
  check(
    "the empty fragment list names Hex",
    (await page.locator(".talk-side .fragments-empty").innerText()).includes("as Hex transcribes it")
  )
  check(
    "the issue is the page while the team talks, with nothing to collapse",
    (await page.locator(".talk-issue h1").innerText()) === "Export the transcript" &&
      await page.locator(".talk-issue .markdown").isVisible() && (await page.locator(".issue-panel").count()) === 0
  )
  check(
    "…the button says “Start talking”, and “Grill us” is there but quiet",
    (await talkButton(page).getAttribute("aria-label")) === "Start talking" &&
      !(await page.locator(".talk-grill").getAttribute("class"))?.includes("primary")
  )
  check(
    "…and the grill, the ticket, the decisions and the transcript wait",
    (await page.locator(".decisions-panel, .transcript-panel, .grill, .draft").count()) === 0
  )
  await talkButton(page).click()
  await seen("the browser records: stop button and waveform", ".recorder.live .waveform")
  check("…and “Grill us” waits while it records", await page.locator(".talk-grill").isDisabled())
  await page.waitForTimeout(1500)
  await page.getByRole("button", { name: "Stop recording" }).click()
  await seen("the upload is transcribed by hex into the side column", ".talk-side .fragment-text", "Stub transcript of")
  check("…as plain text, without speaker turns", (await page.locator(".talk-side .fragment-text .turn").count()) === 0)
  check(
    "…marked as just added",
    (await page.locator(".talk-side .fragment.fresh .fragment-badge").innerText().catch(() => "")) === "Just added"
  )
  check(
    "…the button now says “Keep talking”, and “Grill us” is ready",
    (await talkButton(page).getAttribute("aria-label")) === "Keep talking" &&
      ((await page.locator(".talk-grill").getAttribute("class")) ?? "").includes("primary") &&
      await page.locator(".talk-grill").isEnabled()
  )
  check(
    "…and announced to screen readers",
    (await page.locator(".session > [aria-live='polite']").innerText()).startsWith(
      "Added to the discussion: Stub transcript of"
    )
  )
  const firstSeenAt = Date.now()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/0-hex-transcript.png` })

  const fresh = page.locator(".talk-side .fragment.fresh")
  const announcements = page.locator(".session > [aria-live='polite'] p")
  const topBanner = page.locator(".session > .banner.error")
  const recorderError = page.locator(".recorder-error")
  const recording = page.locator(".recorder.live")
  const fragment = (text: string) => page.locator(".talk-side .fragment", { hasText: text })
  const typeNote = async (text: string) => {
    await page.getByRole("button", { name: "type a note", exact: true }).click()
    await page.getByRole("textbox", { name: "Type what was said…" }).fill(text)
    await page.getByRole("button", { name: "Add", exact: true }).click()
  }
  const noteSaved = () =>
    page.waitForResponse((r) => r.url().endsWith("/notes") && r.request().method() === "POST" && r.ok())

  await page.waitForTimeout(Math.max(0, firstSeenAt + 4000 - Date.now()))
  check("the badge is still there four seconds later", (await fresh.count()) === 1)
  check(
    "…and gone after six seconds, with nothing left to announce",
    await fresh.first().waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false) &&
      (await announcements.count()) === 0
  )

  let releaseUpload = () => {}
  await page.route("**/api/sessions/*/recordings*", async (route) => {
    await new Promise<void>((resolve) => (releaseUpload = resolve))
    await route.continue()
  })
  await talkButton(page).click()
  await recording.locator(".waveform").waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1000)
  await page.getByRole("button", { name: "Stop recording" }).click()
  await seen("a second recording waits for Hex", ".talk-side .recorder.transcribing")
  check("…and “Grill us” waits for it", await page.locator(".talk-grill").isDisabled())
  await typeNote("A note typed while Hex works")
  await seen(
    "a note typed meanwhile shows up, just added",
    ".talk-side .fragment.fresh .fragment-text",
    "A note typed while Hex works"
  )
  check("…labelled as typed", (await fragment("A note typed while Hex works").innerText()).includes("Typed"))
  check(
    "…its badge runs out on its own while Hex still works",
    await fresh.first().waitFor({ state: "detached", timeout: 9000 }).then(() => true, () => false) &&
      (await page.locator(".talk-side .recorder.transcribing").count()) === 1
  )
  releaseUpload()
  check(
    "the pending recording lands later and still gets its own badge",
    await until(() => fresh.count(), (n) => n === 1, 10_000) === 1 &&
      (await fresh.first().innerText()).includes("Stub transcript of") &&
      (await page.locator(".talk-side .fragment").first().locator(".fragment-badge").count()) === 1,
    await page.locator(".talk-side .fragments").innerText()
  )
  check(
    "…the recording isn't labelled as typed",
    !(await fresh.first().locator(".fragment-meta").innerText()).includes("Typed")
  )
  check(
    "…and only it is announced",
    JSON.stringify(await announcements.allInnerTexts()) ===
      JSON.stringify([`Added to the discussion: ${await fresh.first().locator(".fragment-text").innerText()}`]),
    await announcements.allInnerTexts()
  )
  await page.unroute("**/api/sessions/*/recordings*")
  await fresh.first().waitFor({ state: "detached", timeout: 9000 }).catch(() => {})

  const heldGets: Array<() => void> = []
  let holding = true
  const sessionUrl = /\/api\/sessions\/[^/]+$/
  await page.route(sessionUrl, async (route) => {
    if (holding && route.request().method() === "GET") {
      await new Promise<void>((resolve) => heldGets.push(resolve))
    }
    await route.continue()
  })
  const savedFirst = noteSaved()
  await typeNote("First of two at once")
  await savedFirst
  const savedSecond = noteSaved()
  await typeNote("Second of two at once")
  await savedSecond
  check("two notes are saved before the page refetches", (await fragment("of two at once").count()) === 0)
  holding = false
  for (const release of heldGets) release()
  check(
    "two additions in one refetch each get a badge",
    await until(() => fresh.count(), (n) => n === 2, 10_000) === 2 &&
      (await fragment("First of two at once").locator(".fragment-badge").count()) === 1 &&
      (await fragment("Second of two at once").locator(".fragment-badge").count()) === 1,
    await page.locator(".talk-side .fragments").innerText()
  )
  check(
    "…and both are announced, nothing older",
    JSON.stringify((await announcements.allInnerTexts()).map((t) => t.replace("Added to the discussion: ", ""))) ===
      JSON.stringify(["First of two at once", "Second of two at once"]),
    await announcements.allInnerTexts()
  )
  await page.unroute(sessionUrl)
  const region = page.locator(".session > [aria-live='polite']")
  check(
    "the announcements region reads additions only, one at a time",
    (await region.getAttribute("aria-atomic")) === "false" &&
      (await region.getAttribute("aria-relevant")) === "additions" &&
      (await region.getAttribute("role")) === null
  )
  const log = await announced()
  check(
    "…and each of the two notes is announced exactly once",
    ["First of two at once", "Second of two at once"].every((text) =>
      log.filter((entry) => entry.includes(text)).length === 1
    ) && log.filter((entry) => entry.includes("Stub transcript of")).length === 2,
    log
  )

  const back = page.locator("a.back")
  await back.click()
  await page.locator("button.issue-row").first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1500)
  await page.goBack()
  await page.locator(".talk-side .fragment").first().waitFor({ timeout: 10_000 })
  check(
    "Back within six seconds keeps the badges that have time left",
    (await fragment("First of two at once").locator(".fragment-badge").count()) === 1 &&
      (await fragment("Second of two at once").locator(".fragment-badge").count()) === 1,
    await page.locator(".talk-side .fragments").innerText()
  )
  check(
    "…without announcing them again",
    (await announcements.count()) === 0 && (await announced()).length === log.length,
    await announced()
  )
  check(
    "…and only for the time they have left",
    await fresh.first().waitFor({ state: "detached", timeout: 6000 }).then(() => true, () => false)
  )

  const savedLeaving = noteSaved()
  await typeNote("A note left behind")
  await savedLeaving
  await seen("a note added just before leaving is just added", ".talk-side .fragment.fresh", "A note left behind")
  await back.click()
  await page.locator("button.issue-row").first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(7000)
  await page.goBack()
  await fragment("A note left behind").waitFor({ timeout: 10_000 })
  let badgeAfterBack = 0
  for (let i = 0; i < 10; i++) {
    badgeAfterBack += await fresh.count() + await announcements.count()
    await page.waitForTimeout(100)
  }
  check("Back after the six seconds ran out shows no badge, not even briefly", badgeAfterBack === 0)

  const long = Array.from({ length: 12 }, (_, i) => `Sentence ${i + 1} of a long remark about the export.`).join(" ")
  const savedLong = noteSaved()
  await typeNote(long)
  await savedLong
  await fragment("Sentence 1 of a long remark").waitFor({ timeout: 10_000 })
  check(
    "every fragment stays listed, newest first",
    (await page.locator(".talk-side .fragment").count()) === 7 &&
      (await page.locator(".talk-side .fragment").first().innerText()).includes("Sentence 1 of a long remark") &&
      (await page.locator(".fragments-more").count()) === 0,
    await page.locator(".talk-side .fragment-text").allInnerTexts()
  )
  const showMore = page.getByRole("button", { name: "Show more" }).first()
  await showMore.waitFor({ timeout: 10_000 })
  await showMore.focus()
  await page.keyboard.press("Space")
  await page.waitForTimeout(500)
  check(
    "Space on “Show more” shows the whole fragment instead of recording",
    (await page.getByRole("button", { name: "Show less" }).count()) === 1 &&
      (await fragment("Sentence 12 of a long remark").count()) === 1 && (await recording.count()) === 0
  )
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("Space")
  check(
    "with nothing focused, Space still records",
    await recording.waitFor({ timeout: 10_000 }).then(() => true, () => false)
  )
  await page.getByRole("button", { name: "Discard" }).click()
  await fresh.first().waitFor({ state: "detached", timeout: 9000 }).catch(() => {})

  await page.route(
    "**/api/sessions/*/recordings*",
    (route) =>
      route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ _tag: "NoSpeech" }) })
  )
  await talkButton(page).click()
  await recording.locator(".waveform").waitFor({ timeout: 10_000 })
  await page.waitForTimeout(800)
  await page.getByRole("button", { name: "Stop recording" }).click()
  await seen("a discussion recording that heard nothing says so", ".talk-side .recorder-error", "No speech")
  check(
    "…right under the record button, not in the top banner",
    (await topBanner.count()) === 0 &&
      await page.locator(".talk-side .talk-recorder + .talk-panels > .recorder-error").isVisible()
  )
  check("…and arms no badge", (await fresh.count()) === 0)
  await page.unroute("**/api/sessions/*/recordings*")
  await recorderError.getByRole("button", { name: "Dismiss" }).click()

  await page.route("**/api/sessions/*/grill*", (route) => route.abort())
  await page.getByRole("button", { name: "Grill us" }).click()
  await seen("a first grill that fails says so in the top banner", ".session > .banner.error")
  check(
    "…and the decisions and transcript panels stay",
    (await page.locator(".decisions-panel").count()) === 1 &&
      ((await page.locator(".transcript-panel").textContent()) ?? "").includes("A note typed while Hex works")
  )
  await page.unroute("**/api/sessions/*/grill*")
  await topBanner.getByRole("button", { name: "Dismiss" }).click()
  await page.getByRole("button", { name: "Grill us" }).click()
  await seen("while Claude works, the page waits with it", ".grill-wait", "Claude is reading the code")
  check(
    "…with only the way back, the issue's title and what Claude works from",
    (await page.locator(".talk-side, .recorder, .decisions-panel, .transcript-panel, .grill, .draft").count()) ===
        0 &&
      ((await page.locator(".grill-wait-issue").textContent()) ?? "").includes("Refining") &&
      (await page.locator(".grill-wait-sources li").allInnerTexts()).includes("The issue")
  )
  await seen("…and shows what Claude is doing", ".grill-wait-status .current", "Reading")
  await seen("…and how long it's been", ".grill-wait-elapsed", "0:0")
  const apiUrl = new URL(`/api${new URL(page.url()).pathname}`, page.url()).href
  const startedAt = ((await (await page.request.get(apiUrl)).json()) as Session).agent.startedAt
  check("…counted from when the server started the run", typeof startedAt === "string", startedAt)
  await page.reload({ waitUntil: "networkidle" })
  await seen("…still counting after a reload", ".grill-wait-elapsed", "0:0")
  check(
    "…with no timer kept in the browser",
    await page.evaluate(() => Object.keys(localStorage).every((key) => !key.includes("grill-start")))
  )
  await seen("the scripted Claude asks its questions", ".asking-question", undefined)
  check(
    "…one at a time, with nothing else on the page",
    (await page.locator(".asking-step").innerText()) === "1 / 3" &&
      (await page.locator(".talk-side, .decisions-panel, .transcript-panel, .grill, .draft").count()) === 0
  )
  check(
    "…with a quiet toggle to the code, closed",
    (await page.locator(".code-toggle").getAttribute("aria-expanded")) === "false" &&
      (await page.locator(".snippet").count()) === 0
  )
  await page.locator(".code-toggle").click()
  check(
    "…that opens on a few numbered lines from the checkout",
    (await page.locator(".snippet .snippet-line").count()) === 5 &&
      (await page.locator(".snippet .line-number").first().innerText()) === "230" &&
      (await page.locator(".snippet-link").first().innerText()).startsWith("src/pages/sessions/SessionPage.ts:230")
  )

  await page.route("**/api/sessions/*/notes", (route) => route.abort())
  await page.locator(".asking-question").getByRole("button", { name: "Type instead" }).click()
  await page.getByRole("textbox", { name: "Type the answer…" }).fill("An answer that won't arrive")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await seen("an answer that fails to save says so", ".banner.error", "Can't reach")
  check(
    "…in the top banner, not under the discussion's record button",
    await topBanner.isVisible() && (await recorderError.count()) === 0
  )
  await page.unroute("**/api/sessions/*/notes")
  await page.screenshot({ path: `${OUT}/0b-hex-answer-error.png` })
  await topBanner.getByRole("button", { name: "Dismiss" }).click()

  await page.getByRole("button", { name: "Answer out loud" }).click()
  await page.locator(".asking-answer .recorder.live .waveform").waitFor({ timeout: 10_000 })
  await page.waitForTimeout(800)
  await page.getByRole("button", { name: "Stop recording" }).click()
  await seen("a spoken answer shows under the question", ".answer-part", "Stub transcript of")
  check(
    "…and the page stays on the question, with “Next question” as the one primary action",
    (await page.locator(".asking-step").innerText()) === "1 / 3" &&
      (await page.locator(".asking-question .primary, .asking-question .record-button:not(.quiet)").count()) === 1 &&
      (await page.getByRole("button", { name: "Next question →" }).count()) === 1 &&
      (await page.getByRole("button", { name: "Skip" }).count()) === 0
  )
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("Space")
  await page.locator(".asking-answer .recorder.live .waveform").waitFor({ timeout: 10_000 })
  await page.waitForTimeout(800)
  await page.keyboard.press("Space")
  check(
    "the space bar adds a second part to the same answer",
    await until(() => page.locator(".answer-part").count(), (n) => n === 2, 10_000) === 2
  )
  await page.locator(".answer-part").first().click()
  await page.getByRole("textbox", { name: "Correct this part of the answer" }).fill("Sanne uses it first.")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await seen("a part can be corrected in place", ".answer-part", "Sanne uses it first.")
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("Enter")
  await seen("Enter moves on to the next question", ".asking-step", "2 / 3")
  check(
    "…and the code stays open there",
    (await page.locator(".code-toggle").getAttribute("aria-expanded")) === "true" &&
      (await page.locator(".snippet").count()) === 1
  )

  await browser.close()
  await vite.close()
}

const verifyBrowserBiscotti = async () => {
  console.log("\nBrowser, Biscotti (the UI against the fake)")
  let fake = await startFakeBiscotti({ port: 0, transcribeSeconds: 3 })
  const port = fake.port
  await fake.close()
  Object.assign(process.env, biscottiSettings({ url: fake.url, port }), {
    DEMO: "1",
    DATA_DIR: join(work, "data-browser"),
    REPO_PATH: process.cwd()
  })
  const vite = await createVite({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" })
  await vite.listen()
  const base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: "light" })
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`))
  const shot = async (name: string) => {
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${OUT}/${name}.png` })
  }
  const seen = async (name: string, selector: string, text?: string, timeout = 15_000) => {
    const locator = text === undefined ? page.locator(selector) : page.locator(selector, { hasText: text })
    const ok = await locator.first().waitFor({ timeout }).then(() => true, () => false)
    check(name, ok)
  }
  const fresh = page.locator(".talk-side .fragment.fresh")

  await page.goto(base, { waitUntil: "networkidle" })
  await passSetup(page)
  await seen("the top bar warns when Biscotti's MCP server is off", ".topbar-status", "Biscotti not ready")
  await page.goto(`${base}/setup`, { waitUntil: "networkidle" })
  await seen("the setup page says how to switch Biscotti on", ".setup-row", "Settings → General → MCP")
  await shot("1-home-biscotti-unavailable")

  fake = await startFakeBiscotti({ port, transcribeSeconds: 3 })
  await page.getByRole("button", { name: "Check again" }).click()
  await seen("the setup page says it records with Biscotti", ".setup-row", "speaker names")
  await page.goto(base, { waitUntil: "networkidle" })
  await seen("…and the top bar is calm", ".topbar-status", "Ready")
  await shot("2-home-biscotti")

  await page.locator("a.pick-row", { hasText: "customer-portal" }).click()
  await page.locator("button.issue-row", { hasText: "Export the transcript" }).click()
  await seen("the session opens with the record button", "button.record-button")
  check(
    "…and the empty fragment list names Biscotti",
    (await page.locator(".talk-side .fragments-empty").innerText()).includes("as Biscotti transcribes it")
  )
  await shot("3-session-idle")

  await talkButton(page).click()
  await seen("pressing record shows “Recording in Biscotti”", ".recorder.capture.recording", "Recording in Biscotti")
  await page.waitForTimeout(2200)
  check(
    "…with a running timer and the way out",
    /0:0[1-9]/.test(await page.locator(".recorder.capture .timer").innerText()) &&
      (await page.getByRole("button", { name: "Don't import" }).count()) === 1
  )
  await shot("4-recording-in-biscotti")

  fake.stop()
  await seen(
    "after stopping in Biscotti it shows “transcribing”",
    ".recorder.capture.transcribing",
    "Biscotti is transcribing"
  )
  await shot("5-biscotti-transcribing")
  await seen(
    "the transcript arrives by itself in the side column, with speaker names",
    ".talk-side .fragment-text .speaker",
    "Speaker 1"
  )
  check("…four turns, three speakers", (await page.locator(".talk-side .fragment-text .turn").count()) === 4)
  check(
    "…named Sanne, Speaker 1 and Daan",
    JSON.stringify([...new Set(await page.locator(".talk-side .fragment-text .speaker").allInnerTexts())]) ===
      JSON.stringify(["Sanne", "Speaker 1", "Daan"]),
    await page.locator(".talk-side .fragment-text .speaker").allInnerTexts()
  )
  check(
    "…marked as just added, and not labelled as typed",
    (await page.locator(".talk-side .fragment.fresh").count()) === 1 &&
      !(await page.locator(".talk-side .fragment-meta").innerText()).includes("Typed")
  )
  check("…and the record button is back, saying “Keep talking”", (await talkButton(page).count()) === 1)
  await shot("6-transcript-imported")

  await talkButton(page).click()
  await seen("a second discussion recording starts", ".recorder.capture.recording", "Recording in Biscotti")
  await page.reload({ waitUntil: "networkidle" })
  await seen("…and is still shown after a reload", ".recorder.capture", "Biscotti")
  fake.stop()
  check(
    "a capture started before the reload is marked just added when it lands",
    await until(() => page.locator(".talk-side .fragment").count(), (n) => n === 2, 15_000) === 2 &&
      (await page.locator(".talk-side .fragment").first().locator(".fragment-badge").count()) === 1 &&
      (await page.locator(".talk-side .fragment.fresh").count()) === 1
  )

  await fresh.first().waitFor({ state: "detached", timeout: 9000 }).catch(() => {})
  await talkButton(page).click()
  await seen("a third discussion recording starts", ".recorder.capture.recording")
  check("…and “Grill us” waits while Biscotti records", await page.locator(".talk-grill").isDisabled())
  fake.stop()
  check(
    "…and while Biscotti transcribes",
    await page.locator(".recorder.capture.transcribing").waitFor({ timeout: 5000 }).then(() => true, () => false) &&
      await page.locator(".talk-grill").isDisabled()
  )
  const tree = await until(
    () => page.locator("body").ariaSnapshot(),
    (snapshot) => snapshot.includes("Added to the discussion: Sanne"),
    15_000
  )
  check(
    "the import is announced",
    tree.includes("Added to the discussion: Sanne") &&
      (await page.locator(".session > [aria-live='polite'] p").count()) === 1,
    tree
  )
  check(
    "…and once it's in, “Grill us” is ready",
    await until(() => page.locator(".talk-grill").isEnabled(), (enabled) => enabled, 5000)
  )
  await page.getByRole("button", { name: "Grill us" }).click()
  await seen("Claude's wait screen takes the page", ".grill-wait", "Claude is reading the code")
  check(
    "…with no recorder on it",
    (await page.locator(".recorder, .talk-side").count()) === 0
  )
  check(
    "…and the chips count the comments and the fragments",
    (await page.locator(".grill-wait-sources li").allInnerTexts()).some((text) => text.endsWith("fragments")),
    await page.locator(".grill-wait-sources li").allInnerTexts()
  )
  await page.keyboard.press("Space")
  check("…where the space bar records nothing", (await page.locator(".recorder").count()) === 0)
  await seen("the scripted Claude asks its questions", ".asking-question", undefined, 20_000)
  check(
    "…and the discussion steps aside for the question",
    (await page.locator(".stage, .talk-side").count()) === 0
  )
  await page.keyboard.press("Space")
  await seen("the space bar starts Biscotti for the current question", ".asking-answer .recorder.capture.recording")
  await shot("7-answer-recording")
  fake.stop()
  check(
    "the answer lands under its question, speaker-labelled",
    await page.locator(".answer-part .speaker", { hasText: "Sanne" }).first()
      .waitFor({ state: "attached", timeout: 15_000 }).then(() => true, () => false)
  )
  await page.waitForTimeout(1000)
  check(
    "…and the page stays on that question until the team moves on",
    (await page.locator(".asking-step").innerText()) === "1 / 3" &&
      (await page.getByRole("button", { name: "Next question →" }).count()) === 1
  )
  await shot("8-answer-imported")
  await page.getByRole("button", { name: "Next question →" }).click()
  await seen("“Next question” moves on", ".asking-step", "2 / 3")

  await page.getByRole("button", { name: "Answer out loud" }).first().click()
  await seen("a second answer starts recording", ".recorder.capture.recording")
  await page.getByRole("button", { name: "Don't import" }).click()
  await seen("cancelling warns that Biscotti is still recording", ".banner.error", "Biscotti is still recording")
  check(
    "…and the capture is gone",
    await page.locator(".recorder.capture").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false)
  )
  await shot("9-cancelled")
  fake.stop("silent")

  await page.getByRole("button", { name: "Dismiss" }).click()
  await page.getByRole("button", { name: "Answer out loud" }).first().click()
  await seen("the next answer starts recording", ".recorder.capture.recording")
  await fake.close()
  await seen(
    "losing the MCP server mid-recording is shown in place",
    ".recorder.capture.unreachable",
    "Can't reach Biscotti"
  )
  await shot("10-mcp-unreachable")

  await browser.close()
  await vite.close()
}

const parts: Record<string, () => Promise<void>> = {
  hex: verifyHex,
  biscotti: verifyBiscotti,
  "browser-hex": verifyBrowserHex,
  "browser-biscotti": verifyBrowserBiscotti
}

if (only === undefined) {
  await rm(OUT, { recursive: true, force: true })
  const failed = Object.keys(parts).filter((part) =>
    spawnSync(process.execPath, [import.meta.filename, part], { stdio: "inherit" }).status !== 0
  )
  await rm(work, { recursive: true, force: true })
  console.log(
    failed.length === 0
      ? `\nBoth transcription engines pass. Screenshots in ${OUT}/`
      : `\nFailed: ${failed.join(", ")}. Screenshots in ${OUT}/`
  )
  process.exit(failed.length === 0 ? 0 : 1)
}

const part = parts[only]
if (part === undefined) {
  console.error(`Unknown part “${only}”. Use one of: ${Object.keys(parts).join(", ")}.`)
  process.exit(2)
}
await mkdir(OUT, { recursive: true })
await part()
await rm(work, { recursive: true, force: true })
if (failures.length > 0) console.log(`\n${failures.length} failure(s):\n${failures.map((f) => `  ${f}`).join("\n")}`)
process.exit(failures.length === 0 ? 0 : 1)
