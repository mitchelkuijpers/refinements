import { NodeServices } from "@effect/platform-node"
import { ConfigProvider, Effect, Exit, Scope } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { chromium } from "playwright"
import { createServer as createVite } from "vite"
import { makeNodeHandler } from "../server/Http.ts"
import { Launch, type LaunchInfo } from "../server/Launch.ts"
import { type Detected, detectProject } from "../server/ProjectFromCheckout.ts"
import type { Config, Session } from "../src/domain/Session.ts"
import type { Setup } from "../src/domain/Setup.ts"

const OUT = "test-results/setup"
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

const work = await mkdtemp(join(tmpdir(), "refinements-setup-"))
const emptyDir = async (name: string) => {
  const dir = join(work, name)
  await mkdir(dir, { recursive: true })
  return dir
}

const realPath = process.env.PATH ?? ""
process.env.GH_CONFIG_DIR = await emptyDir("gh-config")
process.env.GLAB_CONFIG_DIR = await emptyDir("glab-config")
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GITLAB_TOKEN", "GH_HOST", "ANTHROPIC_API_KEY"]) {
  delete process.env[name]
}
const noClaudeLogin = await emptyDir("claude-config")

let dataDirs = 0
const newDataDir = () => join(work, `data-${++dataDirs}`)

const startApp = async (settings: Record<string, string>, launch?: LaunchInfo) => {
  const scope = Scope.makeUnsafe()
  const config = {
    DATA_DIR: newDataDir(),
    REPO_PATH: process.cwd(),
    CLAUDE_CONFIG_DIR: noClaudeLogin,
    HEX_BIN: join(work, "no-such-hex"),
    ...settings
  }
  const handler = await Effect.runPromise(
    makeNodeHandler.pipe(
      Scope.provide(scope),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(config))),
      launch === undefined ? (effect) => effect : Effect.provideService(Launch, launch)
    )
  )
  const server = createHttpServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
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
    setup: async () => (await call("GET", "/setup")).body as Setup,
    config: async () => (await call("GET", "/config")).body as Config,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await Effect.runPromise(Scope.close(scope, Exit.void))
    }
  }
}

const script = async (file: string, body: string) => {
  await writeFile(file, `#!/bin/sh\n${body}`)
  await chmod(file, 0o755)
  return file
}

const cliStubs = async () => {
  const bin = await emptyDir(`bin-${++dataDirs}`)
  const state = await emptyDir(`state-${dataDirs}`)
  await script(
    join(bin, "gh"),
    `logged_in() { [ -f "${state}/gh" ]; }
case "$1 $2" in
  "auth token")
    if logged_in && [ "$4" = "github.com" ]; then echo gho_stub; exit 0; fi
    exit 1 ;;
  "auth status")
    if logged_in; then echo '{"hosts":{"github.com":[{"active":true,"host":"github.com"}]}}'; exit 0; fi
    exit 1 ;;
esac
exit 1
`
  )
  await script(
    join(bin, "glab"),
    `logged_in() { [ -f "${state}/glab" ]; }
case "$1 $2 $3" in
  "config get host")
    if logged_in; then echo gitlab.com; fi
    exit 0 ;;
  "config get token")
    if logged_in && [ "$5" = "gitlab.com" ]; then echo glpat-stub; fi
    exit 0 ;;
  "config get "*) exit 0 ;;
esac
case "$1 $2" in
  "auth status") if logged_in; then exit 0; fi; exit 1 ;;
esac
exit 1
`
  )
  process.env.PATH = `${bin}${delimiter}${realPath}`
  return {
    logIn: (cli: "gh" | "glab") => writeFile(join(state, cli), ""),
    remove: () => {
      process.env.PATH = realPath
    }
  }
}

const startGitHubStub = async () => {
  const requests: Array<{ path: string; authorization: string }> = []
  const issue = {
    number: 1,
    title: "Stub issue",
    body: "From the stub.",
    labels: [{ name: "ready-for-refinement" }],
    html_url: "https://github.com/acme/app/issues/1",
    user: { login: "octocat" }
  }
  const server = createHttpServer(async (req, res) => {
    const path = req.url ?? ""
    requests.push({ path, authorization: req.headers.authorization ?? "" })
    res.writeHead(200, { "content-type": "application/json" })
    if (path === "/graphql") {
      let body = ""
      for await (const chunk of req) body += chunk
      res.end(
        JSON.stringify(
          body.includes("viewer")
            ? {
              data: {
                viewer: {
                  repositories: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ name: "shop", nameWithOwner: "acme/shop", owner: { login: "acme" } }]
                  }
                }
              }
            }
            : { data: { r0: { issues: { totalCount: 3 } } } }
        )
      )
      return
    }
    res.end(
      JSON.stringify(path.startsWith("/repos/acme/app/issues/1?") || path === "/repos/acme/app/issues/1" ? issue : [])
    )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const loginOf = (setup: Setup, provider: "github" | "gitlab") =>
  setup.tracker.logins.find((l) => l.provider === provider)

const verifyNothingConfigured = async () => {
  console.log("\nNothing configured (gh and glab logged out through empty config directories)")
  const app = await startApp({})
  const setup = await app.setup()
  check(
    "the tracker falls back to GitLab, not signed in, chosen by nothing",
    setup.tracker.provider === "gitlab" && !setup.tracker.signedIn && setup.tracker.chosenBy === "nothing" &&
      setup.tracker.chosenDetail === "",
    setup.tracker
  )
  check(
    "two logins, one per provider, neither signed in",
    setup.tracker.logins.length === 2 && loginOf(setup, "github")?.host === "github.com" &&
      loginOf(setup, "gitlab")?.host === "gitlab.com" &&
      setup.tracker.logins.every((l) => !l.signedIn && l.through === null),
    setup.tracker.logins
  )
  check("no ignored checkout", setup.tracker.ignoredCheckout === null, setup.tracker)
  check("not in demo mode", setup.demo === false, setup)
  check("the settings file in dev is .env in the working directory", setup.settingsFile === join(process.cwd(), ".env"))
  const config = await app.config()
  check("config says the tracker isn't configured", config.trackerConfigured === false, config)
  await app.close()
}

const verifySwap = async () => {
  console.log("\nSigning in without a restart (stub gh and glab on PATH)")
  const stubs = await cliStubs()
  const github = await startGitHubStub()
  const app = await startApp({ GITHUB_API_URL: github.url })
  const before = await app.setup()
  check(
    "logged out: GitLab fallback, not signed in",
    before.tracker.provider === "gitlab" && !before.tracker.signedIn && before.tracker.chosenBy === "nothing",
    before.tracker
  )
  const refused = await app.call("GET", "/backlog?project=acme/app")
  check("logged out: the backlog is refused", refused.status >= 400, refused)

  await stubs.logIn("gh")
  const configBeforeRecheck = await app.config()
  check("config alone doesn't re-check", configBeforeRecheck.trackerConfigured === false, configBeforeRecheck)
  const after = await app.setup()
  check(
    "after gh auth login, the next check makes it a signed-in GitHub instance",
    after.tracker.provider === "github" && after.tracker.signedIn && after.tracker.host === "github.com" &&
      after.tracker.chosenBy === "cli" && after.tracker.chosenDetail === "gh",
    after.tracker
  )
  check(
    "the GitHub login reads as signed in through the CLI",
    loginOf(after, "github")?.signedIn === true && loginOf(after, "github")?.through === "cli" &&
      loginOf(after, "gitlab")?.signedIn === false,
    after.tracker.logins
  )
  const config = await app.config()
  check("config follows the swap", config.provider === "github" && config.trackerConfigured, config)
  const backlog = await app.call("GET", "/backlog?project=acme/app")
  check(
    "the backlog goes to GitHub with the gh token",
    backlog.status === 200 &&
      github.requests.some((r) => r.path.startsWith("/repos/acme/app/issues") && r.authorization === "Bearer gho_stub"),
    { backlog, requests: github.requests }
  )
  const created = await app.call("POST", "/sessions", { issue: "acme/app#1", repoPath: work, language: "en" })
  check(
    "a new session is a GitHub one",
    created.status === 200 && (created.body as Session).issue.provider === "github",
    created
  )
  const again = await app.call("POST", "/sessions", { issue: "acme/app#1", repoPath: work, language: "en" })
  check("the same issue reopens that session on the swapped tracker", again.body?.id === created.body?.id, again)

  await stubs.logIn("glab")
  const stays = await app.setup()
  check(
    "once signed in, the tracker stays until restart",
    stays.tracker.provider === "github" && stays.tracker.chosenDetail === "gh",
    stays.tracker
  )
  await app.close()
  await github.close()

  const glabFirst = await cliStubs()
  const gitlabApp = await startApp({})
  await glabFirst.logIn("glab")
  const viaGlab = await gitlabApp.setup()
  check(
    "after glab auth login, the next check makes it a signed-in GitLab instance",
    viaGlab.tracker.provider === "gitlab" && viaGlab.tracker.signedIn && viaGlab.tracker.chosenBy === "cli" &&
      viaGlab.tracker.chosenDetail === "glab" && loginOf(viaGlab, "gitlab")?.through === "cli",
    viaGlab.tracker
  )
  await gitlabApp.close()
  glabFirst.remove()
  stubs.remove()
}

const verifyBothLoggedIn = async () => {
  console.log("\nBoth CLIs logged in")
  const stubs = await cliStubs()
  await stubs.logIn("gh")
  await stubs.logIn("glab")
  const app = await startApp({})
  const setup = await app.setup()
  check(
    "glab comes first",
    setup.tracker.provider === "gitlab" && setup.tracker.signedIn && setup.tracker.chosenBy === "cli" &&
      setup.tracker.chosenDetail === "glab",
    setup.tracker
  )
  check(
    "both logins read as signed in through the CLI",
    setup.tracker.logins.every((l) => l.signedIn && l.through === "cli"),
    setup.tracker.logins
  )
  await app.close()
  stubs.remove()
}

const verifyToken = async () => {
  console.log("\nA token in the settings")
  const stubs = await cliStubs()
  await stubs.logIn("glab")
  const app = await startApp({ GITHUB_TOKEN: "ghp_settings" })
  const setup = await app.setup()
  check(
    "the token decides the tracker",
    setup.tracker.provider === "github" && setup.tracker.signedIn && setup.tracker.chosenBy === "token" &&
      setup.tracker.chosenDetail === "GITHUB_TOKEN",
    setup.tracker
  )
  check(
    "the GitHub login is through the settings, GitLab's through glab",
    loginOf(setup, "github")?.through === "settings" && loginOf(setup, "gitlab")?.through === "cli",
    setup.tracker.logins
  )
  await app.close()

  const explicit = await startApp({ ISSUE_TRACKER: "github" })
  const chosen = await explicit.setup()
  check(
    "ISSUE_TRACKER decides it as a setting",
    chosen.tracker.provider === "github" && chosen.tracker.chosenBy === "setting" &&
      chosen.tracker.chosenDetail === "ISSUE_TRACKER" && !chosen.tracker.signedIn,
    chosen.tracker
  )
  await explicit.close()
  stubs.remove()
}

const gitRepo = async (name: string, remote: string, files: ReadonlyArray<string> = []) => {
  const dir = await emptyDir(name)
  execFileSync("git", ["init", "-q", dir])
  execFileSync("git", ["-C", dir, "remote", "add", "origin", remote])
  for (const file of files) {
    await mkdir(join(dir, file, ".."), { recursive: true })
    await writeFile(join(dir, file), "")
  }
  return dir
}

const detect = (directory: string, settings: Record<string, string>) =>
  Effect.runPromise(
    detectProject(directory).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(settings))
    )
  )

const launchFrom = (detected: Detected): LaunchInfo => ({
  checkout: detected._tag === "Found" ? detected.project : null,
  ignoredCheckout: detected._tag === "Ignored" ? { project: detected.project, reason: detected.reason } : null,
  settingsFile: join(work, "settings.env")
})

const verifyCheckouts = async () => {
  console.log("\nStarted inside a checkout")
  const stubs = await cliStubs()
  const github = await gitRepo("github-checkout", "git@github.com:acme/app.git")
  const settings = { ISSUE_TRACKER: "gitlab" }
  const ignored = await detect(github, settings)
  check("a GitHub checkout with ISSUE_TRACKER=gitlab is ignored", ignored._tag === "Ignored", ignored)
  const app = await startApp(settings, launchFrom(ignored))
  const setup = await app.setup()
  check(
    "the ignored checkout is reported with its reason",
    setup.tracker.ignoredCheckout?.projectPath === "acme/app" && setup.tracker.ignoredCheckout.provider === "github" &&
      setup.tracker.ignoredCheckout.reason === "ISSUE_TRACKER is gitlab",
    setup.tracker
  )
  check(
    "the setting chose the tracker",
    setup.tracker.provider === "gitlab" && setup.tracker.chosenBy === "setting",
    setup.tracker
  )
  check("the settings file is the one the CLI passes", setup.settingsFile === join(work, "settings.env"), setup)
  await app.close()

  const gitlab = await gitRepo("gitlab-checkout", "https://gitlab.acme.test/team/app.git", [".gitlab-ci.yml"])
  const found = await detect(gitlab, {})
  check("a self-hosted GitLab checkout is recognised", found._tag === "Found", found)
  const inCheckout = await startApp({}, launchFrom(found))
  const fromCheckout = await inCheckout.setup()
  check(
    "the checkout chose the tracker and its host",
    fromCheckout.tracker.provider === "gitlab" && fromCheckout.tracker.chosenBy === "checkout" &&
      fromCheckout.tracker.chosenDetail === "team/app" && fromCheckout.tracker.host === "gitlab.acme.test",
    fromCheckout.tracker
  )
  check(
    "the checkout's host stays out of the GitHub login",
    loginOf(fromCheckout, "github")?.host === "github.com" &&
      loginOf(fromCheckout, "gitlab")?.host === "gitlab.acme.test",
    fromCheckout.tracker.logins
  )
  check("no ignored checkout", fromCheckout.tracker.ignoredCheckout === null, fromCheckout.tracker)
  await inCheckout.close()
  stubs.remove()
}

const hexStub = async (name: string, version: string) =>
  script(
    join(work, name),
    `${version}
if [ "$1" = "transcribe" ]; then
  if grep -q SILENCE "$2"; then exit 4; fi
  echo "Heard $(wc -c < "$2" | tr -d ' ') bytes"
  exit 0
fi
exit 2
`
  )

const verifyTranscriber = async () => {
  console.log("\nThe transcriber and the microphone test")
  const hex = await hexStub("hex", `if [ "$1" = "--version" ]; then echo "hex 0.0-stub"; exit 0; fi`)
  const app = await startApp({ HEX_BIN: hex })
  const setup = await app.setup()
  check(
    "a working hex is ready",
    setup.transcriber.engine === "hex" && setup.transcriber.state === "ready",
    setup.transcriber
  )
  const audio = new TextEncoder().encode("not really audio")
  const heard = await app.call("POST", "/setup/microphone?mime=audio%2Fwebm", audio)
  check(
    "the microphone test returns what hex heard",
    heard.status === 200 && heard.body.text === `Heard ${audio.length} bytes`,
    heard
  )
  const silent = await app.call("POST", "/setup/microphone?mime=audio%2Fwebm", new TextEncoder().encode("SILENCE"))
  check("silence is NoSpeech", silent.status === 422 && silent.body._tag === "NoSpeech", silent)
  await app.close()

  const missing = await startApp({})
  const notInstalled = await missing.setup()
  check(
    "a missing hex is not installed",
    notInstalled.transcriber.state === "not-installed" && /HEX_BIN/.test(notInstalled.transcriber.detail),
    notInstalled.transcriber
  )
  check("config still reports it as today", (await missing.config()).transcriber.available === false)
  await missing.close()

  const broken = await hexStub("hex-broken", `if [ "$1" = "--version" ]; then echo "license expired" >&2; exit 3; fi`)
  const failing = await startApp({ HEX_BIN: broken })
  const notAnswering = await failing.setup()
  check(
    "a hex that fails is not answering",
    notAnswering.transcriber.state === "not-answering" && notAnswering.transcriber.detail === "license expired",
    notAnswering.transcriber
  )
  await failing.close()

  const biscotti = await startApp({ TRANSCRIBER: "biscotti", BISCOTTI_MCP_URL: "http://127.0.0.1:9/mcp" })
  const unreachable = await biscotti.setup()
  check(
    "an unreachable Biscotti is not answering",
    unreachable.transcriber.engine === "biscotti" && unreachable.transcriber.state === "not-answering" &&
      /isn't answering/.test(unreachable.transcriber.detail),
    unreachable.transcriber
  )
  const refused = await biscotti.call("POST", "/setup/microphone?mime=audio%2Fwebm", audio)
  check("the microphone test is refused under Biscotti", refused.status === 400, refused)
  await biscotti.close()
}

const verifyLanguage = async () => {
  console.log("\nThe ticket language (demo tracker)")
  const dataDir = newDataDir()
  const app = await startApp({ DEMO: "1", DATA_DIR: dataDir })
  const first = await app.setup()
  check("no language until it is chosen", first.language === null && (await app.config()).language === null, first)
  const project = "avisi/solutions/customer-portal"
  const untouched = await app.call("GET", `/backlog?project=${encodeURIComponent(project)}`)
  check("the backlog defaults to Dutch", untouched.body?.language === "nl", untouched)
  const chosen = await app.call("PUT", "/setup/language", { language: "en" })
  check(
    "choosing English returns a fresh setup with it",
    chosen.status === 200 && chosen.body.language === "en",
    chosen
  )
  check("config carries the choice", (await app.config()).language === "en")
  const backlog = await app.call("GET", `/backlog?project=${encodeURIComponent(project)}`)
  check("the backlog uses the stored choice", backlog.body?.language === "en", backlog)
  const session = await app.call("POST", "/sessions", { issue: `${project}#29`, repoPath: work, language: "nl" })
  check("a Dutch session starts", session.status === 200, session)
  const afterSession = await app.call("GET", `/backlog?project=${encodeURIComponent(project)}`)
  check("the backlog follows the latest session in that project", afterSession.body?.language === "nl", afterSession)
  const other = await app.call("GET", `/backlog?project=${encodeURIComponent("avisi/solutions/billing-api")}`)
  check("another project keeps the stored choice", other.body?.language === "en", other)
  await app.close()

  const restarted = await startApp({ DEMO: "1", DATA_DIR: dataDir })
  check("the choice survives a restart", (await restarted.setup()).language === "en")
  await restarted.close()
}

const verifyDemo = async () => {
  console.log("\nDemo mode")
  const app = await startApp({ DEMO: "1" })
  const setup = await app.setup()
  check("demo is on", setup.demo === true, setup)
  check("the tracker counts as signed in", setup.tracker.signedIn, setup.tracker)
  check("Claude counts as ready, scripted", setup.claude.ready && /scripted/i.test(setup.claude.detail), setup.claude)
  await app.close()
}

const verifyClaude = async () => {
  console.log("\nClaude (the real Agent SDK, initialize only, no model turn)")
  const app = await startApp({})
  const setup = await app.setup()
  check(
    "without a login or API key Claude isn't ready",
    !setup.claude.ready && /ANTHROPIC_API_KEY/.test(setup.claude.detail),
    setup.claude
  )
  check("config reports the last known result", (await app.config()).claudeReady === false)
  await app.close()

  const keyed = await startApp({ ANTHROPIC_API_KEY: "sk-ant-verify-setup" })
  const withKey = await keyed.setup()
  check("an API key makes it ready", withKey.claude.ready && /API key/.test(withKey.claude.detail), withKey.claude)
  await keyed.close()

  const ownLogin = await startApp({ CLAUDE_CONFIG_DIR: "" })
  const signedIn = (await ownLogin.setup()).claude
  await ownLogin.close()
  if (!signedIn.ready) {
    console.log("  skip  a login wins over an API key (this machine has no Claude login)")
    return
  }
  const both = await startApp({ CLAUDE_CONFIG_DIR: "", ANTHROPIC_API_KEY: "sk-ant-verify-setup" })
  const preferred = (await both.setup()).claude
  check(
    "a login wins over an API key, and says the key is not used",
    preferred.ready && preferred.detail.startsWith(signedIn.detail) && /not used/.test(preferred.detail),
    preferred
  )
  await both.close()
}

const browserSession = async (settings: Record<string, string>) => {
  const stubs = await cliStubs()
  const github = await startGitHubStub()
  Object.assign(process.env, { DATA_DIR: newDataDir(), REPO_PATH: process.cwd(), GITHUB_API_URL: github.url }, settings)
  const vite = await createVite({ server: { port: 0, host: "127.0.0.1" }, logLevel: "error" })
  await vite.listen()
  const base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
  })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: "dark",
    permissions: ["microphone"]
  })
  const page = await context.newPage()
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`))
  const shot = async (name: string) => {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true })
    await page.emulateMedia({ colorScheme: "light" })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${OUT}/${name}-light.png`, fullPage: true })
    await page.emulateMedia({ colorScheme: "dark" })
  }
  const seen = (selector: string, text?: string, timeout = 15_000) =>
    (text === undefined ? page.locator(selector) : page.locator(selector, { hasText: text })).first()
      .waitFor({ timeout }).then(() => true, () => false)
  const row = (label: string) => page.locator(".setup-row", { has: page.locator(".setup-label", { hasText: label }) })
  const rowText = async (label: string) => (await row(label).first().textContent().catch(() => "")) ?? ""
  const status = async () => (await page.locator(".topbar-status").innerText()).trim()
  const start = page.getByRole("button", { name: /Start refining|Back to refining/ })
  const path = () => new URL(page.url()).pathname
  return {
    base,
    page,
    stubs,
    shot,
    seen,
    row,
    rowText,
    status,
    start,
    path,
    close: async () => {
      await browser.close()
      await vite.close()
      await github.close()
      stubs.remove()
      for (const name of Object.keys(settings)) delete process.env[name]
    }
  }
}

const verifyBrowser = async () => {
  console.log("\nBrowser: signing in, no Claude login, no Hex (the real page against the real server)")
  await rm(OUT, { recursive: true, force: true })
  await mkdir(OUT, { recursive: true })
  const hexFile = join(work, "hex-installed-later")
  const t = await browserSession({ CLAUDE_CONFIG_DIR: noClaudeLogin, HEX_BIN: hexFile })
  const { page, base } = t

  await page.goto(base, { waitUntil: "networkidle" })
  check(
    "nothing configured: / shows the setup screen",
    await t.seen(".setup .pick-heading", "Before the team sits down")
  )
  check("the top bar says Not signed in", (await t.status()) === "Not signed in")
  const tracker = await t.rowText("Issue tracker")
  check(
    "GitHub and GitLab are offered with their login commands",
    (await page.locator(".setup-choice").count()) === 2 && tracker.includes("GitHub") && tracker.includes("GitLab") &&
      tracker.includes("gh auth login") && tracker.includes("glab auth login"),
    tracker
  )
  const [left, right] = await Promise.all([
    page.locator(".setup-choice").nth(0).boundingBox(),
    page.locator(".setup-choice").nth(1).boundingBox()
  ])
  check("…side by side", left !== null && right !== null && Math.abs(left.y - right.y) < 4 && right.x > left.x, {
    left,
    right
  })
  check("Start refining is disabled", await t.start.isDisabled())
  await page.goto(`${base}/repos/acme/shop`, { waitUntil: "networkidle" })
  check(
    "a repository URL shows the setup screen too",
    await t.seen(".setup .pick-heading", "Before the team sits down") && (await page.locator(".repo-bar").count()) === 0
  )
  check("…and keeps the URL", t.path() === "/repos/acme/shop", page.url())
  check("…with Start refining still disabled", await t.start.isDisabled())
  await t.shot("1-nothing-configured")

  await t.stubs.logIn("gh")
  await page.getByRole("button", { name: "Check again" }).click()
  check(
    "after gh logs in, Check again turns the issue tracker ready",
    await t.seen(".setup-row.tone-ok .setup-state", "Ready") &&
      (await t.rowText("Issue tracker")).includes("signed in"),
    await t.rowText("Issue tracker")
  )
  check("Start refining is enabled", await t.start.isEnabled())
  const claude = await t.rowText("Claude")
  check(
    "no Claude login: the Claude row shows the fix",
    claude.includes("Action needed") && claude.includes("claude") && claude.includes("ANTHROPIC_API_KEY"),
    claude
  )
  await page.locator(".topbar-status", { hasText: "Claude not ready" }).waitFor({ timeout: 5000 }).catch(() => {})
  check("the top bar then says Claude is not ready", (await t.status()) === "Claude not ready", await t.status())
  await t.shot("2-signed-in-claude-missing")

  const transcriber = await t.rowText("Transcriber")
  check(
    "no Hex: the transcriber row says so and that typed notes still work",
    transcriber.includes("Not installed") && transcriber.includes("Hex isn't installed") &&
      transcriber.includes("Typed notes still work"),
    transcriber
  )
  check("…and there is no microphone row", (await t.row("Microphone").count()) === 0)
  await t.shot("3-hex-not-installed")

  await page.getByRole("radio", { name: "English" }).click()
  await t.start.click()
  check(
    "English and Start refining lead to the page the user came for",
    await t.seen(".pick-heading", "All refined.") && t.path() === "/repos/acme/shop" &&
      (await page.locator(".setup").count()) === 0,
    page.url()
  )
  await page.reload({ waitUntil: "networkidle" })
  check(
    "a reload stays there",
    await t.seen(".repo-bar") && (await page.locator(".setup").count()) === 0 && t.path() === "/repos/acme/shop",
    page.url()
  )
  await page.goto(`${base}/setup`, { waitUntil: "networkidle" })
  await t.seen(".setup-row")
  check("/setup later: the button leads back", (await t.start.innerText()).trim() === "Back to refining")
  check(
    "…and the language is the stored one",
    (await page.getByRole("radio", { name: "English" }).getAttribute("aria-checked")) === "true" &&
      (await page.getByRole("radio", { name: "Nederlands" }).getAttribute("aria-checked")) === "false"
  )
  check("…and the language row says Saved", (await t.rowText("Ticket language")).includes("Saved"))
  await t.start.click()
  check("…and Back to refining returns to the home page", await t.seen(".pick-heading", "What are we refining today?"))
  await t.close()

  const ready = spawnSync(process.execPath, [process.argv[1]!, "browser-ready"], { stdio: "inherit" })
  check(
    "the everything-ready scenario passes (it needs a server of its own)",
    ready.status === 0,
    `exit ${ready.status}`
  )
}

const verifyBrowserReady = async () => {
  console.log("\nBrowser: everything ready (a stub hex, a fake microphone and an API key)")
  await mkdir(OUT, { recursive: true })
  const hex = await hexStub("hex", `if [ "$1" = "--version" ]; then echo "hex 0.0-stub"; exit 0; fi`)
  const t = await browserSession({
    CLAUDE_CONFIG_DIR: noClaudeLogin,
    HEX_BIN: hex,
    ANTHROPIC_API_KEY: "sk-ant-verify-setup"
  })
  const { page, base } = t
  await t.stubs.logIn("gh")

  await page.goto(base, { waitUntil: "networkidle" })
  await t.seen(".setup .pick-heading", "Before the team sits down")
  check(
    "with a language still to choose, the first visit gates the home page",
    (await t.start.innerText()).trim() === "Start refining"
  )
  check("a working hex: the transcriber row is ready", await t.seen(".setup-row.tone-ok", "Transcriber"))
  check("…and a microphone row appears", (await t.row("Microphone").count()) === 1)
  await page.getByRole("button", { name: "Test microphone" }).click()
  check(
    "the microphone test records and shows what Hex heard",
    await t.seen(".setup-heard q", "Heard ", 20_000) &&
      /^.?Heard \d+ bytes.?$/.test(await page.locator(".setup-heard q").innerText()),
    await page.locator(".setup-mic").innerText().catch(() => "")
  )
  check("…and the microphone row says Works", (await t.rowText("Microphone")).includes("Works"))
  await t.shot("4-microphone-heard")

  const claude = await t.rowText("Claude")
  check("with an API key and no login, Claude is ready", claude.includes("Ready") && claude.includes("API key"), claude)
  check(
    "the Claude row reads cleanly, without a repeated word",
    !/\b(\w+) \1\b/i.test(
      ((await t.row("Claude").first().innerText()) ?? "").replace(/\.+/g, " ")
    ),
    await t.row("Claude").first().innerText()
  )
  check("the top bar status reads Ready", (await t.status()) === "Ready", await t.status())
  check(
    "the summary says everything is ready",
    (await page.locator(".setup-summary").innerText()).includes("Everything is ready")
  )
  await t.shot("5-everything-ready")

  await page.getByRole("radio", { name: "English" }).click()
  await t.start.click()
  await t.seen(".pick-heading", "What are we refining today?")
  check("English and Start refining lead to the home page", t.path() === "/")
  check("the home page keeps the Ready status in the top bar", (await t.status()) === "Ready")
  await t.shot("6-home-with-status")
  await page.locator(".topbar-status").click()
  check("…which links to /setup", await t.seen(".setup .pick-heading") && t.path() === "/setup")
  await t.close()
}

const parts: Record<string, () => Promise<void>> = {
  nothing: verifyNothingConfigured,
  swap: verifySwap,
  both: verifyBothLoggedIn,
  token: verifyToken,
  checkout: verifyCheckouts,
  transcriber: verifyTranscriber,
  language: verifyLanguage,
  demo: verifyDemo,
  claude: verifyClaude,
  browser: verifyBrowser,
  "browser-ready": verifyBrowserReady
}

const chosen = only === undefined ? Object.keys(parts).filter((name) => name !== "browser-ready") : [only]
const unknown = chosen.filter((name) => parts[name] === undefined)
if (unknown.length > 0) {
  console.error(`Unknown part “${unknown.join(", ")}”. Use one of: ${Object.keys(parts).join(", ")}.`)
  process.exit(2)
}
for (const name of chosen) await parts[name]!()
await rm(work, { recursive: true, force: true })
if (only === "browser-ready") process.exit(failures.length === 0 ? 0 : 1)
console.log(
  failures.length === 0
    ? "\nThe setup check passes."
    : `\n${failures.length} failure(s):\n${failures.map((f) => `  ${f}`).join("\n")}`
)
process.exit(failures.length === 0 ? 0 : 1)
