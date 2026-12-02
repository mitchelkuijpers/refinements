import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium, type Page } from "playwright"
import { createServer as createVite } from "vite"
import type { Session } from "../src/domain/Session.ts"
import { type Line, startFakeBiscotti } from "./fake-biscotti.ts"

const OUT = "video/clips"
const ISSUE = "avisi/solutions/customer-portal#41"
const SIZE = { width: 1920, height: 1080 }
const PAGE_ZOOM = "1.5"

const line = (speaker: number, name: string, at: number, text: string): Line => ({ speaker, name, at, text })
const FICTIONAL_ARGUMENT: ReadonlyArray<Line> = [
  line(0, "Sanne", 2, "Easy one. Put an edit button on the answer and we're done."),
  line(1, "Joris", 6, "That's not what the ticket says. It says re-record."),
  line(0, "Sanne", 10, "Nobody reads the ticket, Joris."),
  line(2, "Priya", 13, "I wrote the ticket."),
  line(1, "Joris", 16, "And when Hex hears “deploy on Friday” and I said “never deploy on Friday”?"),
  line(2, "Priya", 21, "Then we keep the original. For the record. And for the retro.")
]
const FICTIONAL_ANSWER: ReadonlyArray<Line> = [
  line(1, "Joris", 2, "Only who said it. My words, my typos."),
  line(0, "Sanne", 6, "It's one laptop. Whoever holds the mouse wins."),
  line(2, "Priya", 10, "Fine: anyone may change it, and the transcript says who did.")
]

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

const shot = async (name: string, act: (page: Page) => Promise<void>) => {
  const dir = join(raw, name)
  const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir, size: SIZE } })
  const started = Date.now()
  await context.addInitScript((zoom) => {
    document.addEventListener("DOMContentLoaded", () => (document.documentElement.style.zoom = zoom))
  }, PAGE_ZOOM)
  const page = await context.newPage()
  await page.goto(`${base}/sessions/${session.id}`, { waitUntil: "networkidle" })
  await page.mouse.move(SIZE.width - 10, SIZE.height - 10)
  await page.waitForTimeout(400)
  const skip = (Date.now() - started) / 1000
  await act(page)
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
  console.log(`  ${name}: ${seconds.toFixed(1)}s`)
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
const stopBiscottiAfter = async (page: Page, ms: number) => {
  await page.getByText("Recording in Biscotti").first().waitFor({ timeout: 10_000 }).catch(() => undefined)
  await hold(page, ms)
  fake.stop()
}
const typeAnswer = async (page: Page, text: string) => {
  await page.locator(".asking-step").hover()
  await page.getByRole("button", { name: "Type instead" }).click()
  await page.getByRole("textbox", { name: "Type the answer…" }).pressSequentially(text, { delay: 35 })
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await page.locator(".answer-part", { hasText: text }).waitFor()
  await page.mouse.move(SIZE.width - 10, SIZE.height - 10)
  await hold(page, 900)
  await page.getByRole("button", { name: /^(Next question|Done with this round) →$/ }).click()
}

console.log("Recording shots")
await shot("1-talk", async (page) => {
  await hold(page, 1500)
  await page.getByRole("button", { name: "Start talking" }).click()
  await stopBiscottiAfter(page, 4000)
  await transcribed(page, "Nobody reads the ticket")
  await hold(page, 5000)
})
await shot("2-grill", async (page) => {
  await hold(page, 800)
  await page.getByRole("button", { name: "Grill us →" }).click()
  await page.locator(".asking-step", { hasText: "1 / 3" }).waitFor({ timeout: 30_000 })
  await hold(page, 2500)
  await typeAnswer(page, "Support, today they fix it in GitLab by hand.")
  await page.locator(".asking-question.with-explanation").waitFor()
  await hold(page, 4000)
})
await shot("3-answer", async (page) => {
  await page.locator(".asking-question.with-explanation").waitFor()
  await hold(page, 1000)
  await page.getByRole("button", { name: "Answer out loud" }).click()
  await stopBiscottiAfter(page, 3000)
  await transcribed(page, "Whoever holds the mouse wins")
  await hold(page, 3500)
  await page.getByRole("button", { name: "Next question →" }).click()
  await page.locator(".asking-step", { hasText: "3 / 3" }).waitFor()
  await hold(page, 1000)
  await typeAnswer(page, "Only the latest version, marked as changed.")
  await page.locator(".grill-wait").waitFor({ timeout: 10_000 })
  await page.locator(".asking-step", { hasText: "1 / 2" }).waitFor({ timeout: 30_000 })
  await hold(page, 1500)
})
await shot("4-end", async (page) => {
  await page.locator(".asking-ring").hover()
  await hold(page, 700)
  await page.getByRole("button", { name: "Wrap up" }).click()
  await page.locator(".grill-end-title").waitFor()
  await page.mouse.move(SIZE.width - 10, SIZE.height - 10)
  await hold(page, 3500)
  await page.getByRole("button", { name: "Write the ticket anyway" }).click()
  await page.locator(".draft-card").waitFor({ timeout: 30_000 })
  await hold(page, 3000)
})
await shot("5-publish", async (page) => {
  await page.locator(".draft-card").scrollIntoViewIfNeeded()
  await hold(page, 800)
  await page.getByRole("button", { name: /^Publish to / }).click()
  await hold(page, 2000)
  await page.getByRole("button", { name: "Publish", exact: true }).click()
  const refined = page.getByText(/#41 is refined/)
  await refined.waitFor({ timeout: 20_000 })
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }))
  await hold(page, 800)
  await refined.scrollIntoViewIfNeeded()
  await hold(page, 3500)
})

await browser.close()
await vite.close()
await fake.close()
await rm(work, { recursive: true, force: true })
console.log(`Clips in ${OUT}/`)
