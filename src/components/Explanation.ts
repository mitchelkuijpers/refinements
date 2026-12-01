// Claude's explanation for a question is freeform HTML. It is shown in an
// iframe with `sandbox="allow-scripts"` and no `allow-same-origin`, so its
// scripts run in an opaque origin: they can't read the app, its cookies or
// its API. The CSP below also blocks every network request except the two
// libraries we load for it (Mermaid and Chart.js) and the fonts.

const MERMAID = "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"
const CHART = "https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"
const FONTS = "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500&display=swap"

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src data:"
].join("; ")

// The Avisi tokens, light and dark, matching the app around the frame.
const STYLE = `
:root {
  --panel: #f6f8f8; --ink: #1a1919; --muted: #5a6476; --line: #dfe3e6;
  --accent: #00ae69; --accent-soft: #dcf6e8; --accent-2: #0096b4;
  --warn: #b7791f; --warn-soft: #fbefd9; --bad: #d14343; --bad-soft: #fbe3e3;
  --card: #ffffff;
  --font: "Manrope", "Inter", system-ui, sans-serif;
  --mono: "IBM Plex Mono", ui-monospace, Menlo, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --panel: #032f3e; --ink: #ffffff; --muted: rgba(255,255,255,.62); --line: rgba(131,168,177,.28);
    --accent: #1ad778; --accent-soft: rgba(26,215,120,.14); --accent-2: #4fd1e8;
    --warn: #f2c14e; --warn-soft: rgba(242,193,78,.14); --bad: #ff7a7a; --bad-soft: rgba(255,122,122,.14);
    --card: rgba(255,255,255,.04);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--panel); color: var(--ink); }
html { scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
body { font: 15px/1.55 var(--font); padding: 28px 30px 32px; }
body > :first-child { margin-top: 0; }
h3 { font-size: 18px; font-weight: 800; letter-spacing: -.02em; margin: 0 0 14px; }
p { margin: 0 0 12px; }
.muted { color: var(--muted); }
table { width: 100%; border-collapse: collapse; margin: 6px 0 14px; font-size: 14px; }
th { text-align: left; font-weight: 700; font-size: 12px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
th, td { overflow-wrap: anywhere; padding: 9px 12px 9px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
code { font-family: var(--mono); font-size: .88em; }
pre { font: 13px/1.6 var(--mono); background: color-mix(in oklab, var(--panel) 80%, var(--ink) 6%); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; overflow: auto; }
pre.mermaid { background: none; border: 0; padding: 0; text-align: center; }
mark { background: var(--accent-soft); color: inherit; border-radius: 3px; padding: 0 2px; }
ul, ol { padding-left: 20px; margin: 0 0 12px; }
canvas { max-width: 100%; }

/* Ready-made blocks, so Claude can stay in the house style without CSS. */
.good { --tone: var(--accent); --tone-soft: var(--accent-soft); }
.warn { --tone: var(--warn); --tone-soft: var(--warn-soft); }
.bad { --tone: var(--bad); --tone-soft: var(--bad-soft); }

/* Cards side by side: options, before and after. */
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin: 6px 0 16px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
.card.good, .card.warn, .card.bad { border-color: color-mix(in oklab, var(--tone) 55%, transparent); background: var(--tone-soft); }
.card h4 { margin: 0 0 6px; font-size: 14px; font-weight: 800; }
.card p, .card ul { margin: 0; font-size: 14px; }
.card p + p { margin-top: 6px; }

/* Big numbers. */
.stats { display: flex; flex-wrap: wrap; gap: 28px; margin: 6px 0 18px; }
.stat b { display: block; font-size: 34px; line-height: 1.05; font-weight: 800; letter-spacing: -.03em; color: var(--accent); }
.stat.warn b, .stat.bad b { color: var(--tone); }
.stat span { font-size: 13px; color: var(--muted); }

/* A short chain of steps: A → B → C. */
.flow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 0; margin: 6px 0 16px; padding: 0; list-style: none; }
.flow > * { position: relative; background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 6px 14px; font-size: 14px; font-weight: 600; }
.flow > *.good, .flow > *.warn, .flow > *.bad { border-color: var(--tone); background: var(--tone-soft); }
.flow > * + *::before { content: "→"; position: absolute; left: -23px; color: var(--muted); font-weight: 400; }
.flow > * + * { margin-left: 30px; }

/* Numbered steps. */
ol.steps { list-style: none; padding: 0; counter-reset: step; }
ol.steps > li { counter-increment: step; position: relative; padding: 2px 0 10px 36px; }
ol.steps > li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 24px; height: 24px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font: 700 12px/24px var(--mono); text-align: center; }

/* Small labels in text or tables. */
.tag { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--tone-soft, var(--accent-soft)); color: var(--tone, var(--accent)); }

/* One thing to notice. */
.callout { border-left: 3px solid var(--tone, var(--accent)); background: var(--tone-soft, var(--accent-soft)); border-radius: 0 12px 12px 0; padding: 10px 14px; margin: 6px 0 14px; }
.callout > :last-child { margin-bottom: 0; }

/* Label and value pairs. */
dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 18px; margin: 6px 0 14px; }
dl.kv dt { color: var(--muted); font-size: 13px; }
dl.kv dd { margin: 0; font-weight: 600; }

/* Code with changed lines. */
pre .add { background: var(--accent-soft); display: inline-block; width: 100%; }
pre .del { background: var(--bad-soft); display: inline-block; width: 100%; text-decoration: line-through; text-decoration-color: color-mix(in oklab, var(--bad) 50%, transparent); }
`

// Each setup script is its own block, so its names can't clash with
// the ones in Claude's scripts.
const MERMAID_INIT = `
<script>{
  const css = getComputedStyle(document.documentElement)
  const v = (name) => css.getPropertyValue(name).trim()
  mermaid.initialize({
    startOnLoad: true,
    theme: "base",
    fontFamily: v("--font"),
    themeVariables: {
      background: v("--panel"), primaryColor: v("--accent-soft"), primaryTextColor: v("--ink"),
      primaryBorderColor: v("--accent"), lineColor: v("--muted"), textColor: v("--ink"),
      secondaryColor: v("--panel"), tertiaryColor: v("--panel"), noteBkgColor: v("--accent-soft"),
      noteTextColor: v("--ink"), fontSize: "14px"
    }
  })
}</script>`

const CHART_INIT = `
<script>{
  const css = getComputedStyle(document.documentElement)
  Chart.defaults.color = css.getPropertyValue("--muted").trim()
  Chart.defaults.borderColor = css.getPropertyValue("--line").trim()
  Chart.defaults.font.family = css.getPropertyValue("--font").trim()
  Chart.defaults.plugins.legend.labels.usePointStyle = true
  // Datasets without their own colours get the house palette.
  const palette = ["--accent", "--accent-2", "--warn", "--bad", "--muted"].map((name) => css.getPropertyValue(name).trim())
  Chart.register({
    id: "house-colours",
    beforeUpdate(chart) {
      const pie = ["pie", "doughnut", "polarArea"].includes(chart.config.type)
      chart.data.datasets.forEach((dataset, index) => {
        if (dataset.backgroundColor !== undefined) return
        const colours = pie ? chart.data.labels.map((_, i) => palette[i % palette.length]) : palette[index % palette.length]
        dataset.backgroundColor = colours
        dataset.borderColor = pie ? css.getPropertyValue("--panel").trim() : colours
        if (dataset.borderRadius === undefined && !pie) dataset.borderRadius = 6
      })
    }
  })
}</script>`

// The frame tells the app how tall its content is, and about errors and
// blocked requests, through postMessage: the only channel out of the sandbox.
const REPORT = `
<script>{
  const send = (message) => parent.postMessage({ source: "explanation", ...message }, "*")
  addEventListener("error", (e) => send({ kind: "error", message: String(e.message) }))
  addEventListener("securitypolicyviolation", (e) => send({ kind: "blocked", message: e.violatedDirective + " " + e.blockedURI }))
}</script>`

const SIZE = `
<script>{
  let last = 0
  const report = () => {
    const height = Math.ceil(document.body.getBoundingClientRect().height)
    if (height === last) return
    last = height
    parent.postMessage({ source: "explanation", kind: "height", height }, "*")
  }
  new ResizeObserver(report).observe(document.body)
  addEventListener("load", report)
}</script>`

export type ExplanationReport =
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "error" | "blocked"; readonly message: string }

const isReport = (data: unknown): data is ExplanationReport =>
  typeof data === "object" && data !== null && (data as { source?: unknown }).source === "explanation" &&
  (((data as { kind?: unknown }).kind === "height" && typeof (data as { height?: unknown }).height === "number") ||
    (((data as { kind?: unknown }).kind === "error" || (data as { kind?: unknown }).kind === "blocked") &&
      typeof (data as { message?: unknown }).message === "string"))

// Sizes each explanation frame to its content; CSS caps the height, and past
// that the frame scrolls. Each report is also fired as an "explanation" event
// on its frame, so the gallery and the checks can listen.
export const followExplanationFrames = () =>
  window.addEventListener("message", (event) => {
    if (!isReport(event.data)) return
    const frame = [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-explanation]")]
      .find((f) => f.contentWindow === event.source)
    if (frame === undefined) return
    if (event.data.kind === "height") frame.style.height = `${event.data.height}px`
    else console.warn(`Explanation ${event.data.kind}: ${event.data.message}`)
    frame.dispatchEvent(new CustomEvent("explanation", { detail: event.data }))
  })

export const explanationDocument = (html: string, language: "nl" | "en") => {
  const mermaid = /class=["'][^"']*\bmermaid\b/.test(html)
  const chart = /\bnew\s+Chart\b/.test(html)
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<link rel="stylesheet" href="${FONTS}">
<style>${STYLE}</style>
${REPORT}
${mermaid ? `<script src="${MERMAID}"></script>${MERMAID_INIT}` : ""}
${chart ? `<script src="${CHART}"></script>${CHART_INIT}` : ""}
</head>
<body>
${html}
${SIZE}
</body>
</html>`
}
