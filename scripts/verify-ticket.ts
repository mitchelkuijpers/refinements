import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium, type Page } from "playwright"
import { createServer as createVite } from "vite"
import type { Session } from "../src/domain/Session.ts"

const OUT = "test-results/ticket"
const ISSUE = "avisi/solutions/customer-portal#29"
const COMMENTED_ISSUE = "avisi/solutions/customer-portal#45"
const SECTIONS = [
  "Goal and context",
  "Scope",
  "Out of scope",
  "Acceptance criteria",
  "Technical notes",
  "Open questions"
]
const INSTRUCTION = "The session list is a follow-up, take it out of scope."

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
const work = await mkdtemp(join(tmpdir(), "refinements-ticket-"))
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

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}/api${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  })
  return { status: response.status, body: await response.json() }
}
const api = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).body as Session

await call("PUT", "/setup/language", { language: "en" })

const settled = async (id: string) => {
  for (let i = 0; i < 100; i++) {
    const session = await api("GET", `/sessions/${id}`)
    if (session.agent.status !== "grilling" && session.agent.status !== "drafting") return session
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error("Claude never finished")
}

const ANSWERS = [
  "Sanne uses it first; today she fixes a wrong answer by hand.",
  "Anyone in the session may change an answer.",
  "Only the latest version, marked as changed.",
  "No version history in this ticket.",
  "Support sees fewer corrections by hand."
]

const grillToTheEnd = async (id: string) => {
  await api("POST", `/sessions/${id}/grill`)
  let session = await settled(id)
  let answered = 0
  while (session.questions.some((q) => q.status === "open")) {
    for (const q of session.questions.filter((q) => q.status === "open")) {
      await api("POST", `/sessions/${id}/notes`, { text: ANSWERS[answered++] ?? "Agreed.", question: q.id })
      await api("POST", `/sessions/${id}/questions/${q.id}/done`)
    }
    session = await settled(id)
  }
  return session
}

const open = async (id: string, options: { width?: number; height?: number; dark?: boolean } = {}) => {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1360, height: options.height ?? 900 },
    colorScheme: options.dark ? "dark" : "light"
  })
  const page = await context.newPage()
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`))
  await page.goto(`${base}/sessions/${id}`, { waitUntil: "networkidle" })
  return page
}

const shot = async (page: Page, name: string, wait = 700) => {
  await page.waitForTimeout(wait)
  await page.screenshot({ path: `${OUT}/${name}.png` })
}

const seen = async (page: Page, name: string, selector: string, text?: string, timeout = 20_000) => {
  const locator = text === undefined ? page.locator(selector) : page.locator(selector, { hasText: text })
  check(name, await locator.first().waitFor({ timeout }).then(() => true, () => false))
}

const primaries = (page: Page) => page.locator(".session .button.primary:visible").allInnerTexts()

const parts = (description: string) =>
  Object.fromEntries(
    description.split(/^## /m).slice(1).map((chunk) => {
      const [heading = "", ...rest] = chunk.split("\n")
      return [heading.trim(), rest.join("\n").trim()]
    })
  )

const publishButton = (page: Page) => page.locator(".ticket-publish")

console.log("\nWriting the ticket")
const created = await api("POST", "/sessions", { issue: ISSUE, repoPath: "", language: "en" })
const id = created.id
await api("POST", `/sessions/${id}/notes`, {
  text: "Teams want to fix a wrong answer before it is published.",
  question: null
})
await grillToTheEnd(id)
const page = await open(id)
await seen(page, "the grill ends on “Ready to write”", ".grill-end-title", "Ready to write")
await page.getByRole("button", { name: "Write the ticket →" }).click()
await seen(
  page,
  "“Write the ticket” shows the full-page wait screen",
  ".grill-wait-title",
  "Claude is writing the ticket"
)
check(
  "…with the issue and the latest thing Claude did, and no old draft card",
  (await page.locator(".grill-wait-issue").innerText()).includes("Export the transcript") &&
    (await page.locator(".grill-wait-status .current").innerText()).trim() !== "" &&
    (await page.locator(".agent-working, .draft-card").count()) === 0
)
await page.mouse.move(5, 880)
await shot(page, "1-writing", 400)

console.log("\nThe ticket screen")
await seen(page, "the ticket arrives as the page", ".ticket .ticket-title")
let session = await api("GET", `/sessions/${id}`)
await writeFile(`${OUT}/draft.md`, `# ${session.draft!.title}\n\n${session.draft!.description}`)
check(
  "…with the back link, the eyebrow and the title",
  (await page.locator(".ticket .talk-crumbs").innerText()).includes("customer-portal · #29") &&
    (await page.locator(".ticket-eyebrow").innerText()) === "The refined ticket" &&
    (await page.locator(".ticket-title").innerText()) === session.draft!.title
)
check(
  "…and one section per heading, in order",
  JSON.stringify(await page.locator(".ticket-section-title").allInnerTexts()) === JSON.stringify(SECTIONS),
  await page.locator(".ticket-section-title").allInnerTexts()
)
check(
  "acceptance criteria show as task-list checkboxes",
  (await page.locator(".ticket-section", { hasText: "Acceptance criteria" }).locator("ul.tasks .box").count()) === 2
)
check(
  "the ticket's own chrome doesn't name GitHub or GitLab",
  await page.locator(".ticket").evaluate((node) => {
    const chrome = node.cloneNode(true) as HTMLElement
    chrome.querySelectorAll(".markdown").forEach((body) => body.remove())
    return !/git(hub|lab)/i.test(chrome.innerText ?? chrome.textContent ?? "")
  })
)
check(
  "the side column says what publishing does",
  JSON.stringify(await page.locator(".ticket-what li").allInnerTexts()) === JSON.stringify([
    "Replaces the issue's title and description",
    "Adds the decisions and the full transcript as a comment",
    "Moves it from ready-for-refinement to ready-for-development"
  ]),
  await page.locator(".ticket-what li").allInnerTexts()
)
check(
  "“Publish to GitLab” is the one primary action, with no confirm step or footnote",
  JSON.stringify(await primaries(page)) === JSON.stringify(["Publish to GitLab"]) &&
    (await page.locator(".publish-review, .confirm").count()) === 0
)
check(
  "“Tell Claude what to change” has a quiet mic, a space key cap and “type instead”",
  (await page.locator(".ticket-change .record-button.quiet").count()) === 1 &&
    (await page.locator(".ticket-change .key").innerText()) === "space" &&
    (await page.locator(".ticket-change .link", { hasText: "type instead" }).count()) === 1 &&
    (await page.getByRole("button", { name: "Rewrite" }).count()) === 0
)
const side = await page.locator(".ticket-side").evaluate((node) => getComputedStyle(node).position)
check("the side column is sticky", side === "sticky", side)
await shot(page, "2-ticket")

console.log("\nEditing a section in place")
const technical = page.locator(".ticket-section", { hasText: "Technical notes" })
await technical.hover()
await page.waitForTimeout(250)
check(
  "hovering a section shows its ✎",
  (await technical.locator(".ticket-pen").evaluate((node) => Number(getComputedStyle(node).opacity))) === 1
)
await technical.click()
const textarea = page.getByRole("textbox", { name: "Edit Technical notes" })
await textarea.waitFor()
const before = parts(session.draft!.description)
check("a click opens that section's Markdown", (await textarea.inputValue()) === before["Technical notes"])
check("Publish is disabled while a section is being edited", await publishButton(page).isDisabled())
await textarea.fill(`${before["Technical notes"]}\n- Keep the original transcript next to the change.`)
await textarea.evaluate((node) => node.scrollIntoView({ block: "center" }))
await page.mouse.move(5, 880)
await shot(page, "3-section-edit")
await page.getByRole("button", { name: "Save" }).click()
await seen(
  page,
  "Save shows the new text in place",
  ".ticket-section",
  "Keep the original transcript next to the change."
)
session = await api("GET", `/sessions/${id}`)
const afterEdit = parts(session.draft!.description)
check(
  "…saved through the draft endpoint, and the other sections are untouched",
  afterEdit["Technical notes"]!.endsWith("- Keep the original transcript next to the change.") &&
    SECTIONS.filter((s) => s !== "Technical notes").every((s) => afterEdit[s] === before[s])
)
check("Publish is enabled again", await publishButton(page).isEnabled())
await page.locator(".ticket-heading").click()
const title = page.getByRole("textbox", { name: "Title" })
await title.fill("Export the transcript as Markdown")
await title.press("Enter")
await seen(page, "the title is editable in place too", ".ticket-title", "Export the transcript as Markdown")
check(
  "…and saved",
  (await api("GET", `/sessions/${id}`)).draft?.title === "Export the transcript as Markdown"
)

console.log("\nTelling Claude what to change")
await page.getByRole("button", { name: "type instead" }).click()
await page.getByRole("textbox", { name: /For example/ }).fill(INSTRUCTION)
await page.getByRole("button", { name: "Send", exact: true }).click()
await seen(
  page,
  "the side column says Claude is revising",
  ".ticket-change.revising strong",
  "Claude is revising the ticket"
)
check(
  "…quotes the instruction, and Publish is disabled",
  (await page.locator(".ticket-asked").innerText()).includes(INSTRUCTION) && (await publishButton(page).isDisabled())
)
check("…without the full-page wait", (await page.locator(".grill-wait").count()) === 0)
check("…and nothing to edit meanwhile", (await page.locator(".ticket-section.editable").count()) === 0)
await page.mouse.move(5, 880)
await shot(page, "4-revising", 400)
const draftBefore = (await api("GET", `/sessions/${id}`)).draft!
await seen(page, "after the revision, changed sections are highlighted", ".ticket-section.changed")
await shot(page, "5-changed", 300)
const highlighted = await page.locator(".ticket-section.changed .ticket-section-title").allInnerTexts()
check(
  "…only the ones that changed: Scope and Out of scope",
  JSON.stringify(highlighted) === JSON.stringify(["Scope", "Out of scope"]),
  highlighted
)
session = await api("GET", `/sessions/${id}`)
const revisedParts = parts(session.draft!.description)
const oldParts = parts(draftBefore.description)
check(
  "the session list moved from Scope to Out of scope",
  !revisedParts["Scope"]!.includes("session list") && revisedParts["Out of scope"]!.includes("session list"),
  revisedParts
)
check(
  "everything else stayed word for word",
  SECTIONS.filter((s) => s !== "Scope" && s !== "Out of scope").every((s) => revisedParts[s] === oldParts[s]) &&
    session.draft!.title === draftBefore.title
)
check(
  "the instruction is kept in the transcript, not in the description",
  session.transcript.some((s) => s.kind === "revision" && s.text === INSTRUCTION) &&
    !session.draft!.description.includes(INSTRUCTION)
)
await page.waitForTimeout(3000)
check("the highlight fades out", (await page.locator(".ticket-section.changed").count()) === 0)

console.log("\nDark and narrow")
const dark = await open(id, { dark: true })
await dark.locator(".ticket-title").waitFor()
await dark.mouse.move(5, 880)
await shot(dark, "6-ticket-dark")
const narrow = await open(id, { width: 390, height: 844 })
await narrow.locator(".ticket-title").waitFor()
const bar = await narrow.locator(".ticket-side").evaluate((node) => {
  const box = node.getBoundingClientRect()
  return { position: getComputedStyle(node).position, bottom: window.innerHeight - box.bottom }
})
check("on a narrow window the side column is a bar at the bottom", bar.position === "fixed" && bar.bottom < 40, bar)
check(
  "…with Publish and the mic in it",
  (await narrow.locator(".ticket-side .ticket-publish").isVisible()) &&
    (await narrow.locator(".ticket-side .record-button.quiet").isVisible())
)
check(
  "no sideways scroll at 390px",
  await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
)
await shot(narrow, "7-ticket-narrow")
await narrow.getByRole("button", { name: "type instead" }).click()
await narrow.getByRole("textbox", { name: /For example/ }).fill(INSTRUCTION)
check(
  "while typing a change on a narrow window, Publish is still the only primary action",
  JSON.stringify(await primaries(narrow)) === JSON.stringify(["Publish to GitLab"]),
  await primaries(narrow)
)
await shot(narrow, "7b-ticket-narrow-typing")

console.log("\nDecisions on the ticket screen")
const other = (await api("POST", "/sessions", { issue: COMMENTED_ISSUE, repoPath: "", language: "en" })).id
await api("POST", `/sessions/${other}/notes`, { text: "Leads need more rights than members.", question: null })
await grillToTheEnd(other)
await api("POST", `/sessions/${other}/draft`)
await settled(other)
const decisions = await open(other)
await decisions.locator(".ticket-title").waitFor()
const note = decisions.locator(".ticket-note")
check(
  "a proposal from a comment is a quiet line: it stays out until confirmed",
  (await note.count()) === 1 &&
    (await note.innerText()).startsWith("1 proposal from comments stays out of the comment until you confirm it."),
  await note.allInnerTexts()
)
await decisions.getByRole("button", { name: "Review" }).click()
await decisions.locator(".ticket-proposals .decision").waitFor()
await shot(decisions, "9-proposal")
await decisions.locator(".ticket-proposals").getByRole("button", { name: "Confirm" }).click()
await seen(
  decisions,
  "once confirmed, a quiet line says the decisions changed since the ticket was written",
  ".ticket-note",
  "Decisions changed since this ticket was written."
)
check(
  "…not a banner, and Publish stays the only primary action",
  (await decisions.locator(".banner").count()) === 0 &&
    JSON.stringify(await primaries(decisions)) === JSON.stringify(["Publish to GitLab"])
)
await shot(decisions, "9b-decisions-changed")
await decisions.getByRole("button", { name: "Ask Claude to update it" }).click()
await seen(decisions, "“Ask Claude to update it” revises the ticket", ".ticket-change.revising")
await seen(decisions, "…and the changed section lights up", ".ticket-section.changed", "Scope")
const confirmed = await api("GET", `/sessions/${other}`)
check(
  "…which now follows the decision, and the line is gone",
  confirmed.draft!.description.includes("Asked the customer which roles they use") &&
    (await decisions.locator(".ticket-note", { hasText: "Decisions changed" }).count()) === 0
)

console.log("\nPublishing")
await publishButton(page).click()
await seen(page, "Publish leads straight to the done screen", ".ticket-done-title", "#29 is refined")
check(
  "…which says where it went",
  (await page.locator(".ticket-done-sub").innerText()) ===
    "Published to GitLab, with the decisions and transcript as a comment."
)
check("…doesn't show the ticket again", (await page.locator(".ticket, .ticket-side").count()) === 0)
check(
  "…has “Next ticket →” as the one primary action",
  JSON.stringify(await primaries(page)) === JSON.stringify(["Next ticket →"]) &&
    (await page.locator(".button.primary").getAttribute("href")) === "/repos/avisi/solutions/customer-portal"
)
const view = page.locator(".ticket-done-view")
session = await api("GET", `/sessions/${id}`)
check(
  "…and a quiet “View on GitLab ↗” link to the issue",
  (await view.innerText()) === "View on GitLab ↗" && (await view.getAttribute("href")) === session.issue.webUrl &&
    (await view.getAttribute("target")) === "_blank"
)
check("“Publish again” is gone", (await page.getByRole("button", { name: "Publish again" }).count()) === 0)
await shot(page, "8-done")
await dark.reload({ waitUntil: "networkidle" })
await dark.locator(".ticket-done-title").waitFor()
await shot(dark, "8b-done-dark")
await narrow.reload({ waitUntil: "networkidle" })
await narrow.locator(".ticket-done-title").waitFor()
await shot(narrow, "8c-done-narrow")

const again = await call("POST", `/sessions/${id}/publish`)
check("publishing the same session again is refused", again.status === 400, again)
const fresh = await open(id)
await seen(fresh, "reopening a published session shows the done screen", ".ticket-done-title", "#29 is refined")

const published = await api("POST", "/sessions", { issue: ISSUE, repoPath: "", language: "en" })
check(
  "the fake tracker got the new title and description",
  published.id !== id && published.issue.title === session.draft!.title &&
    published.issue.description === session.draft!.description,
  published.issue.title
)
check(
  "…moved it to ready-for-development",
  published.issue.labels.includes("ready-for-development") && !published.issue.labels.includes("ready-for-refinement")
)
const comment = published.issue.comments.at(-1)?.body ?? ""
await writeFile(`${OUT}/comment.md`, comment)
check(
  "…and got the transcript as a comment, with the change asked for",
  comment.includes("<!-- refinements:decisions -->") && comment.includes(INSTRUCTION)
)

await browser.close()
await vite.close()
await rm(work, { recursive: true, force: true })
console.log(
  failures.length === 0
    ? `\nThe ticket and publishing pass. Screenshots in ${OUT}/`
    : `\n${failures.length} failure(s):\n${failures.map((f) => `  ${f}`).join("\n")}`
)
process.exit(failures.length === 0 ? 0 : 1)
