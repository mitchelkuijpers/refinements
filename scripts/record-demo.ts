// Screenshots of the real app for the 3D wall at the end of the demo video ("The real thing").
// Runs the app in demo mode (fake GitLab, scripted Claude, a stand-in Biscotti that "hears" Michel,
// Eric and Marcél argue) and saves full 1920x1080 screenshots at 100% zoom in dark mode of the steps
// of the flow: talk, grill wait, question, ticket and done. `video/src/wall.rs` embeds them.
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, type Page } from "playwright"
import { createServer as createVite } from "vite"
import type { Session } from "../src/domain/Session.ts"
import { type Line, startFakeBiscotti } from "./fake-biscotti.ts"

const OUT = "video/media/wall"
const ISSUE = "avisi/solutions/billing-api#7"
const SIZE = { width: 1920, height: 1080 }

const MICHEL = 0
const ERIC = 1
const MARCEL = 2
const line = (speaker: number, at: number, text: string): Line => ({
  speaker,
  name: ["Michel", "Eric", "Marcél"][speaker]!,
  at,
  text
})
// The lines of the talk step in the video (video/src/lib.rs).
const FICTIONAL_ARGUMENT: ReadonlyArray<Line> = [
  line(ERIC, 2, "So the question is whether we let people—"),
  line(MICHEL, 4, "I already asked Claude."),
  line(ERIC, 6, "I wasn't finished."),
  line(MICHEL, 7, "Claude was."),
  line(MARCEL, 9, "Nobody reads the ticket.")
]

await mkdir(OUT, { recursive: true })
const work = await mkdtemp(join(tmpdir(), "refinements-demo-wall-"))
const fake = await startFakeBiscotti({ port: 0, transcribeSeconds: 2, talkForTitle: () => FICTIONAL_ARGUMENT })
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
const browser = await chromium.launch()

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

const transcribed = async (page: Page, text: string) => {
  for (let tries = 0; tries < 100; tries++) {
    const current = await api("GET", `/sessions/${session.id}`)
    if (current.transcript.some((segment) => segment.text.includes(text))) return page.waitForTimeout(600)
    await page.waitForTimeout(300)
  }
  throw new Error(`“${text}” never arrived in the transcript`)
}
const away = (page: Page) => page.mouse.move(SIZE.width - 10, SIZE.height - 10)
const snap = async (page: Page, name: string) => {
  await away(page)
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: "disabled" })
  console.log(`  ${OUT}/${name}.png`)
}

const context = await browser.newContext({ viewport: SIZE, colorScheme: "dark" })
const page = await context.newPage()
await page.goto(`${base}/sessions/${session.id}`, { waitUntil: "networkidle" })
console.log("Screenshots")

// Talk: the argument, transcribed into fragments.
await page.getByRole("button", { name: "Start talking" }).click()
await page.getByText("Recording in Biscotti").first().waitFor({ timeout: 10_000 })
await page.waitForTimeout(10_500)
fake.stop()
await transcribed(page, "Nobody reads the ticket")
await page.locator(".talk-fragments", { hasText: "Nobody reads the ticket" }).waitFor()
await page.waitForTimeout(800)
await snap(page, "talk")

// Grill: Claude reads the code.
await page.getByRole("button", { name: "Grill us →" }).click()
await page.locator(".grill-wait").waitFor({ timeout: 10_000 })
await page.waitForTimeout(150)
await snap(page, "wait")

// The first question.
await page.locator(".asking-step", { hasText: "1 / 3" }).waitFor({ timeout: 30_000 })
await page.waitForTimeout(900)
await snap(page, "q")

// The ticket.
await page.locator(".asking-ring").hover()
await page.waitForTimeout(500)
await page.getByRole("button", { name: "Wrap up" }).click()
await page.locator(".grill-end-title").waitFor()
await page.getByRole("button", { name: "Write the ticket anyway" }).click()
await page.locator(".ticket-title").waitFor({ timeout: 30_000 })
await page.waitForTimeout(900)
await snap(page, "ticket")

// Published.
await page.locator(".ticket-publish").click()
await page.locator(".ticket-done-title").waitFor({ timeout: 20_000 })
await page.waitForTimeout(900)
await snap(page, "done")

await context.close()
await browser.close()
await vite.close()
await fake.close()
await rm(work, { recursive: true, force: true })
