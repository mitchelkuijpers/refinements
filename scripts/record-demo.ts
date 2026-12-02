import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium, type Locator, type Page } from "playwright"
import { createServer as createVite } from "vite"
import type { Session } from "../src/domain/Session.ts"
import { type Line, startFakeBiscotti } from "./fake-biscotti.ts"

const OUT = "video/clips"
const ISSUE = "avisi/solutions/customer-portal#41"
const SIZE = { width: 1920, height: 1080 }
const PAGE_ZOOM = 1.5

const MICHEL = 0
const ERIC = 1
const MARCEL = 2
const line = (speaker: number, at: number, text: string): Line => ({
  speaker,
  name: ["Michel", "Eric", "Marcél"][speaker]!,
  at,
  text
})
const FICTIONAL_ARGUMENT: ReadonlyArray<Line> = [
  line(ERIC, 2, "So the question is whether we let people—"),
  line(MICHEL, 4, "Re-record it, or edit it. I already asked Claude."),
  line(ERIC, 8, "I wasn't finished."),
  line(MICHEL, 9, "Claude was."),
  line(MARCEL, 12, "Nobody reads the ticket."),
  line(MICHEL, 15, "And when Hex hears “Eric loves PSV”?"),
  line(MARCEL, 21, "Then we keep the original. For the record.")
]
const FICTIONAL_ANSWER: ReadonlyArray<Line> = [
  line(MICHEL, 2, "Anyone. Claude agrees with me."),
  line(ERIC, 5, "Anyone. Unless they're from Eindhoven."),
  line(MARCEL, 8, "I'm from Eindhoven."),
  line(MICHEL, 12, "Anyone may change it. The transcript says who did.")
]
const INSTRUCTION = "The session list is a follow-up, take it out of scope."

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
interface Mark {
  readonly at: number
  readonly box?: Box
}
const marksForLibRs: Record<string, { duration: number; marks: Record<string, Mark> }> = {}

await rm(OUT, { recursive: true, force: true })
await mkdir(OUT, { recursive: true })
const work = await mkdtemp(join(tmpdir(), "refinements-demo-video-"))
const fake = await startFakeBiscotti({
  port: 0,
  transcribeSeconds: 2,
  talkForTitle: (title) => (title.includes("answer") ? FICTIONAL_ANSWER : FICTIONAL_ARGUMENT)
})
Object.assign(process.env, {
  DEMO: "1",
  DATA_DIR: join(work, "data"),
  XDG_DATA_HOME: join(work, "xdg"),
  XDG_CONFIG_HOME: join(work, "xdg"),
  REPO_PATH: process.cwd(),
  TRANSCRIBER: "biscotti",
  BISCOTTI_MCP_URL: fake.url,
  BISCOTTI_OPEN: `${process.execPath} scripts/fake-biscotti.ts open --port ${fake.port}`
})
const vite = await createVite({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" })
await vite.listen()
const base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
const browser: Browser = await chromium.launch()

const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}/api${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  })
  return (await response.json()) as Session
}
await fetch(`${base}/api/setup/language`, {
  method: "PUT",
  body: JSON.stringify({ language: "en" }),
  headers: { "content-type": "application/json" }
})
const session = await api("POST", "/sessions", { issue: ISSUE, repoPath: "", language: "en" })

const raw = join(work, "raw")

type MarkAt = (name: string, ...boxOf: ReadonlyArray<Locator>) => Promise<void>

const shot = async (name: string, act: (page: Page, mark: MarkAt) => Promise<void>) => {
  const dir = join(raw, name)
  const context = await browser.newContext({ viewport: SIZE, colorScheme: "dark", recordVideo: { dir, size: SIZE } })
  await context.addInitScript((zoom) => {
    document.addEventListener("DOMContentLoaded", () => (document.documentElement.style.zoom = zoom))
  }, String(PAGE_ZOOM))
  const page = await context.newPage()
  const started = Date.now()
  await page.goto(`${base}/sessions/${session.id}`, { waitUntil: "networkidle" })
  await page.mouse.move(SIZE.width - 10, SIZE.height - 10)
  await page.waitForTimeout(400)
  const skip = (Date.now() - started) / 1000
  const shotMarks: Record<string, Mark> = {}
  const mark: MarkAt = async (label, ...boxOf) => {
    const at = (Date.now() - started) / 1000 - skip
    const boxes = await Promise.all(boxOf.map((l) =>
      l.first().evaluate((node) => {
        const r = node.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      })
    ))
    const box = boxes.length === 0 ? undefined : boxes.reduce((a, b) => {
      const x = Math.min(a.x, b.x)
      const y = Math.min(a.y, b.y)
      return {
        x,
        y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y
      }
    })
    shotMarks[label] = {
      at: Number(at.toFixed(2)),
      ...(box === undefined ? {} : {
        box: {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height)
        }
      })
    }
  }
  await act(page, mark)
  await context.close()
  const [webm] = await readdir(dir)
  const file = `${name}.mp4`
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    skip.toFixed(2),
    "-i",
    join(dir, webm!),
    "-vf",
    "fps=30,format=yuv420p",
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "fast",
    "-an",
    join(OUT, file)
  ])
  const seconds = Number(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(OUT, file)])
      .toString().trim()
  )
  marksForLibRs[name] = { duration: seconds, marks: shotMarks }
  console.log(
    `  ${name}: ${seconds.toFixed(1)}s  ${Object.entries(shotMarks).map(([k, v]) => `${k}@${v.at}`).join(" ")}`
  )
}

const hold = (page: Page, ms: number) => page.waitForTimeout(ms)
const transcribed = async (page: Page, text: string) => {
  for (let tries = 0; tries < 100; tries++) {
    const current = await api("GET", `/sessions/${session.id}`)
    if (current.transcript.some((segment) => segment.text.includes(text))) return page.waitForTimeout(600)
    await page.waitForTimeout(300)
  }
  throw new Error(`“${text}” never arrived in the transcript`)
}
const recordFor = async (page: Page, mark: MarkAt, ms: number) => {
  await page.getByText("Recording in Biscotti").first().waitFor({ timeout: 10_000 })
  await mark("recording")
  await hold(page, ms)
  fake.stop()
  await mark("stopped")
}
const away = (page: Page) => page.mouse.move(SIZE.width - 10, SIZE.height - 10)
const typeAnswer = async (page: Page, text: string) => {
  await page.locator(".asking-step").hover()
  await page.getByRole("button", { name: "Type instead" }).click()
  await page.getByRole("textbox", { name: "Type the answer…" }).pressSequentially(text, { delay: 35 })
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await page.locator(".answer-part", { hasText: text }).waitFor()
  await away(page)
  await hold(page, 900)
  await page.getByRole("button", { name: /^(Next question|Done with this round) →$/ }).click()
}

console.log("Recording shots")
await shot("1-talk", async (page, mark) => {
  await hold(page, 1200)
  await mark("start", page.locator(".talk-issue"))
  await page.getByRole("button", { name: "Start talking" }).click()
  await recordFor(page, mark, 13_000)
  await transcribed(page, "Nobody reads the ticket")
  await page.locator(".talk-fragments", { hasText: "Nobody reads the ticket" }).waitFor()
  await hold(page, 400)
  await mark("transcript", page.locator(".talk-side"))
  await hold(page, 5000)
})
await shot("2-grill", async (page, mark) => {
  await hold(page, 800)
  await mark("grill")
  await page.getByRole("button", { name: "Grill us →" }).click()
  await page.locator(".grill-wait").waitFor({ timeout: 10_000 }).catch(() => undefined)
  await mark("waiting", page.locator(".grill-wait"))
  await page.locator(".asking-step", { hasText: "1 / 3" }).waitFor({ timeout: 30_000 })
  await hold(page, 300)
  await mark("q1", page.locator(".asking-main"))
  await hold(page, 3500)
  await mark("typing")
  await typeAnswer(page, "Support. Today they fix it in GitLab by hand.")
  await page.locator(".asking-question.with-explanation").waitFor()
  await hold(page, 300)
  await mark("explanation", page.locator(".asking-question.with-explanation"))
  await hold(page, 1500)
  await mark("panel", page.locator(".explanation"))
  await hold(page, 3000)
})
await shot("3-answer", async (page, mark) => {
  await page.locator(".asking-question.with-explanation").waitFor()
  await hold(page, 1000)
  await mark("question", page.locator(".asking-main"))
  await page.getByRole("button", { name: "Answer out loud" }).click()
  await recordFor(page, mark, 8000)
  await transcribed(page, "The transcript says who did")
  await page.locator(".answer-part", { hasText: "The transcript says who did" }).waitFor()
  await hold(page, 300)
  await mark("answers", page.locator(".asking-main"))
  await hold(page, 3500)
  await page.getByRole("button", { name: "Next question →" }).click()
  await page.locator(".asking-step", { hasText: "3 / 3" }).waitFor()
  await mark("q3")
  await hold(page, 1000)
  await typeAnswer(page, "Only the latest version, marked as changed.")
  await page.locator(".grill-wait").waitFor({ timeout: 10_000 })
  await mark("waiting")
  await page.locator(".asking-step", { hasText: "1 / 2" }).waitFor({ timeout: 30_000 })
  await mark("round2", page.locator(".asking-main"))
  await hold(page, 2000)
})
await shot("4-end", async (page, mark) => {
  await page.locator(".asking-ring").hover()
  await hold(page, 700)
  await page.getByRole("button", { name: "Wrap up" }).click()
  await page.locator(".grill-end-title").waitFor()
  await away(page)
  await mark("end", page.locator(".grill-end-center"))
  await hold(page, 3500)
  await page.getByRole("button", { name: "Write the ticket anyway" }).click()
  await page.locator(".grill-wait").waitFor({ timeout: 10_000 }).catch(() => undefined)
  await mark("writing")
  await page.locator(".ticket-title").waitFor({ timeout: 30_000 })
  await hold(page, 300)
  await mark("ticket", page.locator(".ticket-heading"))
  await hold(page, 3000)
})
await shot("5-revise", async (page, mark) => {
  await page.locator(".ticket-title").waitFor()
  const scope = page.locator(".ticket-section", { hasText: /^\s*Scope/ })
  const out = page.locator(".ticket-section", { hasText: "Out of scope" })
  await hold(page, 600)
  await scope.first().evaluate((node) => {
    const top = node.getBoundingClientRect().top + window.scrollY - 160
    window.scrollTo({ top, behavior: "smooth" })
  })
  await hold(page, 1200)
  await mark("scrolled", page.locator(".ticket-change"))
  await page.getByRole("button", { name: "type instead" }).click()
  await mark("typing", page.locator(".ticket-change"))
  await page.getByRole("textbox", { name: /For example/ }).pressSequentially(INSTRUCTION, { delay: 30 })
  await hold(page, 500)
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await page.locator(".ticket-change.revising").waitFor()
  await away(page)
  await mark("revising", page.locator(".ticket-change"))
  await page.locator(".ticket-section.changed").first().waitFor({ timeout: 30_000 })
  await mark("changed", scope.first(), out.first())
  await hold(page, 3500)
})
await shot("6-publish", async (page, mark) => {
  await page.locator(".ticket-title").waitFor()
  await hold(page, 800)
  await mark("ready", page.locator(".ticket-publish"))
  await page.locator(".ticket-publish").click()
  await page.locator(".ticket-done-title").waitFor({ timeout: 20_000 })
  await away(page)
  await hold(page, 200)
  await mark("done", page.locator(".ticket-done"))
  await hold(page, 4000)
})

await writeFile(join(OUT, "marks.json"), `${JSON.stringify(marksForLibRs, null, 2)}\n`)
await browser.close()
await vite.close()
await fake.close()
await rm(work, { recursive: true, force: true })
console.log(`Clips and marks.json in ${OUT}/`)
