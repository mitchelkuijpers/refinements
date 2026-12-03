import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium, type Page } from "playwright"
import { createServer as createVite } from "vite"
import type { Session } from "../src/domain/Session.ts"

const OUT = "test-results/grill-ending"
const ISSUE = "avisi/solutions/customer-portal#29"
const OTHER_ISSUE = "avisi/solutions/customer-portal#41"

const failures: Array<string> = []
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) console.log(`  ok  ${name}`)
  else {
    const shown = typeof detail === "string" ? detail : JSON.stringify(detail)
    console.log(`FAIL  ${name}${shown === "" ? "" : `  ${shown}`}`)
    failures.push(name)
  }
}

await rm(OUT, { recursive: true, force: true })
await mkdir(OUT, { recursive: true })
const work = await mkdtemp(join(tmpdir(), "refinements-grill-ending-"))
Object.assign(process.env, {
  DEMO: "1",
  ISSUE_TRACKER: "gitlab",
  GITLAB_TOKEN: "",
  GITHUB_TOKEN: "",
  DATA_DIR: join(work, "data"),
  XDG_DATA_HOME: join(work, "xdg"),
  XDG_CONFIG_HOME: join(work, "xdg"),
  REPO_PATH: process.cwd()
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

const newSession = async (issue: string) => {
  const session = await api("POST", "/sessions", { issue, repoPath: "", language: "en" })
  await api("POST", `/sessions/${session.id}/notes`, {
    text: "Teams want to fix a wrong answer before it is published.",
    question: null
  })
  return session.id
}

const open = async (
  id: string,
  options: { width?: number; height?: number; dark?: boolean; touch?: boolean } = {}
) => {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1360, height: options.height ?? 900 },
    colorScheme: options.dark ? "dark" : "light",
    ...(options.touch ? { hasTouch: true, isMobile: true } : {})
  })
  const page = await context.newPage()
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`))
  await page.goto(`${base}/sessions/${id}`, { waitUntil: "networkidle" })
  return page
}

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/${name}.png` })
}

const seen = async (page: Page, name: string, selector: string, text?: string, timeout = 20_000) => {
  const locator = text === undefined ? page.locator(selector) : page.locator(selector, { hasText: text })
  check(name, await locator.first().waitFor({ timeout }).then(() => true, () => false))
}

const opacity = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((node) => Number(getComputedStyle(node).opacity))

const settle = (page: Page) => page.waitForTimeout(350)

const restMouse = async (page: Page) => {
  await page.mouse.move(5, 880)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await settle(page)
}

const primaries = (page: Page) => page.locator(".session .button.primary:visible").count()

const answerByTyping = async (page: Page, text: string) => {
  await page.locator(".asking-step").hover()
  await page.getByRole("button", { name: "Type instead" }).click()
  await page.getByRole("textbox", { name: "Type the answer…" }).fill(text)
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await page.locator(".answer-part", { hasText: text }).waitFor()
  await page.getByRole("button", { name: /^(Next question|Done with this round) →$/ }).click()
}

const keyCapHugs = async (page: Page) => {
  const sizes = await page.locator(".asking-record .key").evaluate((node) => ({
    key: node.getBoundingClientRect().width,
    answer: node.closest(".asking-answer")?.getBoundingClientRect().width ?? 0
  }))
  return sizes.key <= 70 && sizes.answer > 200
}

const chipTexts = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((nodes) =>
    nodes.map((node) =>
      [...node.childNodes].filter((child) => !(child instanceof Element && child.matches(".visually-hidden")))
        .map((child) => child.textContent).join("")
    )
  )

console.log("\nThe question screen and the wait screen")
const a = await newSession(ISSUE)
const page = await open(a)
await page.getByRole("button", { name: "Grill us →" }).click()
await seen(page, "round 1 starts on the first question", ".asking-step", "1 / 3")
const ring = page.locator(".asking-ring")
check(
  "the ring shows the checklist count from round 1",
  (await ring.innerText()).trim() === "2/5" && (await ring.getAttribute("aria-label")) === "2 of 5 clear",
  await ring.innerText()
)
const dash = await page.locator(".asking-ring circle.value").getAttribute("stroke-dasharray")
const circumference = 2 * Math.PI * 16
check(
  "…with the matching arc",
  dash !== null && Math.abs(Number(dash.split(" ")[0]) - circumference * 0.4) < 0.01,
  dash
)
await restMouse(page)
check(
  "at rest, “Wrap up”, “Type instead” and “Skip” are hidden",
  (await opacity(page, ".asking-wrap")) === 0 && (await opacity(page, ".asking-aside")) === 0
)
check("the key cap under the mic hugs its text (no explanation)", await keyCapHugs(page))
await shot(page, "1-question-at-rest")
await ring.hover()
await settle(page)
check(
  "hovering the ring reveals “Wrap up” to its left",
  (await opacity(page, ".asking-wrap")) === 1 && (await opacity(page, ".asking-aside")) === 0 &&
    (await page.locator(".asking-wrap").boundingBox())!.x < (await ring.boundingBox())!.x
)
await shot(page, "2-question-hover-ring")
await page.locator(".asking-step").hover()
await settle(page)
const step = await page.locator(".asking-step").boundingBox()
const aside = await page.locator(".asking-aside").boundingBox()
check(
  "hovering the counter reveals “Type instead” and “Skip” right next to it",
  (await opacity(page, ".asking-aside")) === 1 && (await opacity(page, ".asking-wrap")) === 0 &&
    step !== null && aside !== null && aside.x > step.x + step.width && aside.x - (step.x + step.width) < 60
)
await shot(page, "3-question-hover-counter")
await restMouse(page)
await page.locator(".asking-wrap").focus()
await settle(page)
check("keyboard focus reveals “Wrap up”", (await opacity(page, ".asking-wrap")) === 1)
await page.getByRole("button", { name: "Skip" }).focus()
await settle(page)
check("…and “Skip”", (await opacity(page, ".asking-aside")) === 1)
await restMouse(page)

await answerByTyping(page, "Sanne uses it first; today she fixes it in GitLab by hand.")
await seen(page, "question 2 comes next", ".asking-step", "2 / 3")
await page.locator(".asking-question.with-explanation").waitFor()
check("the key cap under the mic hugs its text (with an explanation)", await keyCapHugs(page))
await shot(page, "4-question-with-explanation")
await answerByTyping(page, "Anyone in the session may change an answer.")
await seen(page, "question 3 comes next", ".asking-step", "3 / 3")
await answerByTyping(page, "Only the latest version, marked as changed.")
await seen(page, "round 2 shows the wait screen", ".grill-wait", "Claude is digging into your answers", 10_000)
const chips = page.locator(".grill-wait-checklist li")
check(
  "…with the checklist from round 1 instead of the source chips",
  (await page.locator(".grill-wait-sources").count()) === 0 && (await chips.count()) === 5
)
check(
  "…clear items as “✓” chips, open ones as “?” chips",
  JSON.stringify(await chipTexts(page, ".grill-wait-checklist li.clear")) ===
      JSON.stringify(["✓ Goal and context", "✓ Technical notes"]) &&
    JSON.stringify(await chipTexts(page, ".grill-wait-checklist li.open")) ===
      JSON.stringify(["? Scope", "? Out of scope", "? Acceptance criteria"]),
  await chipTexts(page, ".grill-wait-checklist li")
)
await shot(page, "5-wait-round-2")
const dark = await open(a, { dark: true })
await dark.locator(".grill-wait-checklist").waitFor().catch(() => undefined)
await shot(dark, "5b-wait-round-2-dark")

console.log("\nWrap up, and the end screen with open items")
await seen(page, "round 2 starts on its first question", ".asking-step", "1 / 2")
check("the ring now shows 3/5", (await ring.innerText()).trim() === "3/5", await ring.innerText())
await ring.hover()
await page.getByRole("button", { name: "Wrap up" }).click()
await seen(page, "“Wrap up” leads to the end screen", ".grill-end-title", "Two things are still open")
check(
  "…with the checklist, the open items marked with what is still open",
  (await page.locator(".grill-end-list li").count()) === 5 &&
    JSON.stringify(await page.locator(".grill-end-list li.open strong").allInnerTexts()) ===
      JSON.stringify(["Out of scope", "Acceptance criteria"]) &&
    (await page.locator(".grill-end-list li.open .grill-end-note").first().innerText()).startsWith("Still open:")
)
check(
  "…“Ask about these two →” as the one primary action, “Write the ticket anyway” beside it",
  (await primaries(page)) === 1 &&
    (await page.locator(".button.primary", { hasText: "Ask about these two →" }).count()) === 1 &&
    (await page.locator(".button:not(.primary)", { hasText: "Write the ticket anyway" }).count()) === 1
)
await page.mouse.move(5, 880)
await shot(page, "6-end-open-items")
await page.getByRole("button", { name: "Back to the question" }).click()
await seen(page, "“Back to the question” returns to where they were", ".asking-step", "1 / 2")

await ring.hover()
await page.getByRole("button", { name: "Wrap up" }).click()
await dark.reload({ waitUntil: "networkidle" })
await dark.locator(".asking-ring").hover()
await dark.getByRole("button", { name: "Wrap up" }).click()
await dark.locator(".grill-end").waitFor()
await dark.mouse.move(5, 880)
await shot(dark, "6b-end-open-items-dark")
await page.getByRole("button", { name: "Ask about these two →" }).click()
await seen(page, "“Ask about these two” starts a round", ".grill-wait", "Claude is digging into your answers", 10_000)
await seen(page, "…that asks about the open items only", ".asking-step", "1 / 2")
check(
  "…starting with out of scope",
  (await page.locator(".asking-text").innerText()).includes("version history"),
  await page.locator(".asking-text").innerText()
)
const afterWrap = await api("GET", `/sessions/${a}`)
check(
  "the question the team wrapped up on was closed as skipped",
  afterWrap.questions.filter((q) => q.round === 2).every((q) => q.status === "skipped"),
  afterWrap.questions.map((q) => [q.round, q.status])
)
await answerByTyping(page, "No version history in this ticket.")
await answerByTyping(page, "Support sees fewer corrections by hand.")

console.log("\nReady to write")
await seen(page, "when Claude has no more questions, “Ready to write” appears", ".grill-end-title", "Ready to write")
check(
  "…with all five items clear and the ring full",
  (await page.locator(".grill-end-list li.clear").count()) === 5 &&
    (await page.locator(".grill-end .readiness-value").innerText()) === "5/5"
)
check(
  "…“Write the ticket →” as the one primary action, with quiet links under it",
  (await primaries(page)) === 1 &&
    (await page.locator(".button.primary", { hasText: "Write the ticket →" }).count()) === 1 &&
    JSON.stringify(await page.locator(".grill-end-links .link").allInnerTexts()) ===
      JSON.stringify(["Add something", "Ask Claude for another round"]) &&
    (await page.getByRole("button", { name: "Back to the question" }).count()) === 0
)
await page.mouse.move(5, 880)
await shot(page, "7-end-ready")
await dark.reload({ waitUntil: "networkidle" })
await dark.locator(".grill-end-title", { hasText: "Ready to write" }).waitFor()
await shot(dark, "7b-end-ready-dark")
const narrow = await open(a, { width: 390, height: 844, touch: true })
await narrow.locator(".grill-end-title", { hasText: "Ready to write" }).waitFor()
await narrow.waitForTimeout(700)
await narrow.screenshot({ path: `${OUT}/7c-end-ready-narrow.png`, fullPage: true })
check(
  "the end screen has no sideways scroll at 390px",
  await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
)

await page.getByRole("button", { name: "Add something" }).click()
await seen(page, "“Add something” goes back to the talk step", ".talk-side .recorder")
await page.getByRole("button", { name: "Back to the checklist" }).click()
await seen(page, "…and back to the checklist", ".grill-end-title", "Ready to write")
await page.getByRole("button", { name: "Write the ticket →" }).click()
await seen(page, "“Write the ticket” starts the draft", ".ticket, .grill-wait-title")
await seen(page, "…and the draft arrives", ".ticket")
const readyDraft = (await api("GET", `/sessions/${a}`)).draft?.description ?? ""
check("with all items clear, “Open questions” says none", /## Open questions\n- None\./.test(readyDraft), readyDraft)

console.log("\nWriting the ticket anyway, with items open")
const b = await newSession(OTHER_ISSUE)
const second = await open(b)
await second.getByRole("button", { name: "Grill us →" }).click()
await seen(second, "round 1 starts", ".asking-step", "1 / 3")
await shot(await open(b, { dark: true }), "8-question-dark")
const touch = await open(b, { width: 390, height: 844, touch: true })
await touch.locator(".asking-step").waitFor()
await shot(touch, "9-question-narrow")
check(
  "on a touch screen, hidden actions can't be tapped by accident",
  await touch.locator(".asking-wrap").evaluate((node) => getComputedStyle(node).pointerEvents === "none")
)
await touch.locator(".asking-step").tap()
await settle(touch)
check(
  "…and a tap on the counter reveals “Type instead” and “Skip”",
  (await opacity(touch, ".asking-aside")) === 1 &&
    (await touch.locator(".asking-step").getAttribute("aria-expanded")) === "true"
)
await shot(touch, "9b-question-narrow-tap-counter")
await touch.locator(".asking-ring").tap()
await settle(touch)
check("…and a tap on the ring reveals “Wrap up”", (await opacity(touch, ".asking-wrap")) === 1)
await shot(touch, "9c-question-narrow-tap-ring")
check(
  "the question screen has no sideways scroll at 390px",
  await touch.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
)
await touch.getByRole("button", { name: "Wrap up" }).click()
await seen(touch, "“Wrap up” works by touch", ".grill-end-title", "Three things are still open")
await touch.waitForTimeout(700)
await touch.screenshot({ path: `${OUT}/9d-end-open-narrow.png`, fullPage: true })

await second.locator(".asking-ring").hover()
await second.getByRole("button", { name: "Wrap up" }).click()
await seen(second, "three open items after round 1", ".grill-end-title", "Three things are still open")
await second.getByRole("button", { name: "Write the ticket anyway" }).click()
await seen(second, "“Write the ticket anyway” writes the draft", ".ticket", undefined, 20_000)
const draft = (await api("GET", `/sessions/${b}`)).draft?.description ?? ""
await writeFile(`${OUT}/draft-with-open-items.md`, draft)
const openPart = draft.split("## Open questions")[1]?.split("\n## ")[0] ?? ""
check(
  "the open items land under “Open questions”",
  ["Scope", "Out of scope", "Acceptance criteria"].every((label) => openPart.includes(`**${label}:**`)) &&
    !openPart.includes("Goal and context"),
  openPart
)

await browser.close()
await vite.close()
await rm(work, { recursive: true, force: true })
console.log(
  failures.length === 0
    ? `\nThe end of the grill passes. Screenshots in ${OUT}/`
    : `\n${failures.length} failure(s):\n${failures.map((f) => `  ${f}`).join("\n")}`
)
process.exit(failures.length === 0 ? 0 : 1)
