// Renders every explanation fixture in dark and light and checks it:
// - no script errors, and nothing blocked unless the fixture expects it
// - the panel fits the content, or scrolls when it's taller than the cap
// - nothing sticks out sideways
// - Mermaid drew its diagram, Chart.js drew its chart
// Screenshots go to test-results/explanations/.
//
//   pnpm verify:explanations             starts its own Vite
//   BASE_URL=http://localhost:5180 pnpm verify:explanations
import { mkdir, rm } from "node:fs/promises"
import { chromium, type Frame } from "playwright"
import { createServer, type ViteDevServer } from "vite"
import { fixtures } from "../src/components/Explanation.fixtures.ts"

const OUT = "test-results/explanations"

let vite: ViteDevServer | null = null
let base = process.env.BASE_URL
if (base === undefined) {
  vite = await createServer({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" })
  await vite.listen()
  base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
}

await rm(OUT, { recursive: true, force: true })
const browser = await chromium.launch()
const failures: Array<string> = []

for (const scheme of ["dark", "light"] as const) {
  await mkdir(`${OUT}/${scheme}`, { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, colorScheme: scheme })
  page.on("pageerror", (e) => failures.push(`${scheme}: gallery error: ${e.message}`))
  await page.goto(`${base}/explanations.html`, { waitUntil: "networkidle" })

  // Every frame reports a height once it has laid out.
  await page.waitForFunction(
    (count) => Object.values((window as any).explanationResults).filter((r: any) => r.height !== null).length === count,
    fixtures.length,
    { timeout: 20_000 }
  ).catch(() => {})

  for (const fixture of fixtures) {
    const expect = new Set(fixture.expect ?? [])
    const problems: Array<string> = []
    const item = page.locator(`[data-fixture="${fixture.name}"]`)
    const frame = (await item.locator("iframe").elementHandle().then((e) => e?.contentFrame())) as Frame | null
    if (frame === null) {
      failures.push(`${scheme} ${fixture.name}: no frame`)
      continue
    }

    if (expect.has("svg")) {
      await frame.waitForSelector("pre.mermaid svg", { timeout: 10_000 }).catch(() => problems.push("no Mermaid diagram"))
    }
    if (expect.has("canvas")) {
      await frame.waitForFunction(() => {
        const canvas = document.querySelector("canvas")
        return canvas !== null && (window as any).Chart?.getChart(canvas) !== undefined && canvas.height > 0
      }, null, { timeout: 10_000 }).catch(() => problems.push("no Chart.js chart"))
    }
    // Let late layout (fonts, diagrams) settle and report its height.
    await page.waitForTimeout(400)

    const result = await page.evaluate((name) => (window as any).explanationResults[name], fixture.name)
    const inner = await frame.evaluate(() => ({
      content: Math.ceil(document.body.getBoundingClientRect().height),
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }))
    const frameHeight = await item.locator("iframe").evaluate((f) => f.getBoundingClientRect().height)

    if (result.height === null) problems.push("never reported its height")
    if (result.errors.length > 0) problems.push(`errors: ${result.errors.join("; ")}`)
    if (expect.has("blocked") && result.blocked.length === 0) problems.push("nothing was blocked")
    if (!expect.has("blocked") && result.blocked.length > 0) problems.push(`blocked: ${result.blocked.join("; ")}`)
    if (inner.scrollWidth > inner.clientWidth + 1) problems.push(`sticks out sideways (${inner.scrollWidth} > ${inner.clientWidth})`)
    const scrolls = inner.scrollHeight > inner.clientHeight + 1
    if (expect.has("scrolls") && !scrolls) problems.push("should scroll but doesn't")
    if (!expect.has("scrolls") && scrolls) problems.push(`scrolls (${inner.scrollHeight} > ${inner.clientHeight})`)
    if (!expect.has("scrolls") && Math.abs(frameHeight - inner.content) > 2) {
      problems.push(`panel ${Math.round(frameHeight)}px for ${inner.content}px of content`)
    }
    if (fixture.name === "hostile" && (await page.title()) === "pwned") problems.push("changed the app's title")

    await item.screenshot({ path: `${OUT}/${scheme}/${fixture.name.replace(/\W+/g, "-")}.png` })
    const line = `${scheme.padEnd(5)} ${fixture.name.padEnd(24)} ${String(inner.content).padStart(5)}px`
    if (problems.length === 0) console.log(`  ok  ${line}`)
    else {
      console.log(`FAIL  ${line}  ${problems.join(" · ")}`)
      failures.push(`${scheme} ${fixture.name}: ${problems.join(" · ")}`)
    }
  }
  await page.close()
}

await browser.close()
await vite?.close()
console.log(failures.length === 0
  ? `\nAll ${fixtures.length} explanations pass in dark and light. Screenshots in ${OUT}/`
  : `\n${failures.length} failure(s). Screenshots in ${OUT}/`)
process.exit(failures.length === 0 ? 0 : 1)
