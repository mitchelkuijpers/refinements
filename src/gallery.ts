// Dev page at /explanations.html: every fixture in a real explanation panel,
// at the width it gets next to a question. `pnpm verify:explanations` reads
// window.explanationResults from here.
import { explanationDocument, followExplanationFrames, type ExplanationReport } from "./components/Explanation.ts"
import { fixtures } from "./components/Explanation.fixtures.ts"
import "./styles.css"
import "./theme.css"

interface Result { height: number | null; errors: Array<string>; blocked: Array<string> }
const results: Record<string, Result> = {}
;(window as unknown as { explanationResults: typeof results }).explanationResults = results

followExplanationFrames()

const root = document.getElementById("gallery")!
root.innerHTML = `<h1>Explanations</h1><p class="muted">${fixtures.length} fixtures · switch the system theme for the other mode</p>`

for (const fixture of fixtures) {
  const result: Result = { height: null, errors: [], blocked: [] }
  results[fixture.name] = result

  const item = document.createElement("section")
  item.className = "gallery-item"
  item.dataset.fixture = fixture.name
  const label = document.createElement("header")
  const status = document.createElement("span")
  label.innerHTML = `<b>${fixture.name}</b>`
  label.append(status)

  const panel = document.createElement("aside")
  panel.className = "explanation"
  const frame = document.createElement("iframe")
  frame.title = fixture.name
  frame.dataset.explanation = ""
  frame.setAttribute("sandbox", "allow-scripts")
  frame.srcdoc = explanationDocument(fixture.html, fixture.name === "dutch" ? "nl" : "en")
  frame.addEventListener("explanation", (event) => {
    const report = (event as CustomEvent<ExplanationReport>).detail
    if (report.kind === "height") result.height = report.height
    else if (report.kind === "error") result.errors.push(report.message)
    else result.blocked.push(report.message)
    status.textContent = [
      result.height !== null && `${result.height}px`,
      result.errors.length > 0 && `${result.errors.length} error(s)`,
      result.blocked.length > 0 && `${result.blocked.length} blocked`
    ].filter(Boolean).join(" · ")
    status.className = result.errors.length > 0 ? "bad" : ""
  })
  panel.append(frame)
  item.append(label, panel)
  root.append(item)
}

const style = document.createElement("style")
style.textContent = `
.gallery { max-width: 1600px; margin: 0 auto; padding: 40px 32px 80px; display: grid; grid-template-columns: repeat(auto-fill, 736px); gap: 40px 32px; justify-content: center; align-items: start; }
.gallery > h1, .gallery > p { grid-column: 1 / -1; margin: 0; }
.gallery-item header { display: flex; justify-content: space-between; font: 500 13px var(--mono); color: var(--muted); margin-bottom: 10px; }
.gallery-item header b { color: var(--ink); }
.gallery-item header .bad { color: #ff7a7a; }
.gallery-item .explanation { animation: none; }
`
document.head.append(style)
