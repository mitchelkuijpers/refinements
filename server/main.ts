import { execFile } from "node:child_process"
import { copyFile, mkdir, readFile, stat } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir } from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"

// The installed `refinements` command: serves the built UI and the same API
// as `pnpm dev`, without Vite. Settings live in ~/.config/refinements/.env
// and sessions and checkouts in ~/.local/share/refinements, so it doesn't
// matter which folder it's started from.

const root = path.resolve(import.meta.dirname, "..", "..")
const client = path.join(root, "dist", "client")

const { values: args } = parseArgs({
  options: {
    demo: { type: "boolean", default: false },
    port: { type: "string" },
    host: { type: "string" },
    "no-open": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
    version: { type: "boolean", short: "v", default: false }
  }
})

const version = async () => (JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string }).version

const xdg = (name: string, fallback: string) => path.join(process.env[name] || path.join(homedir(), fallback), "refinements")
const configDir = xdg("XDG_CONFIG_HOME", ".config")
const configFile = path.join(configDir, ".env")
const dataDir = xdg("XDG_DATA_HOME", path.join(".local", "share"))

if (args.help) {
  console.log(`refinements: talk through a GitLab issue, get grilled by Claude, publish the refined ticket.

Usage: refinements [options]

  --demo        fake GitLab and a scripted Claude, no tokens spent
  --port <n>    port to listen on (default 5180, or PORT)
  --host <h>    host to listen on (default localhost, or HOST)
  --no-open     don't open the browser
  -v, --version
  -h, --help

Settings: ${configFile}
Data:     ${dataDir}`)
  process.exit(0)
}
if (args.version) {
  console.log(await version())
  process.exit(0)
}

// First run: start from the documented example so every setting is visible.
const exists = (file: string) => stat(file).then(() => true, () => false)
await mkdir(configDir, { recursive: true })
if (!(await exists(configFile))) await copyFile(path.join(root, ".env.example"), configFile)

// Real environment variables win over the file.
const shell = { ...process.env }
process.loadEnvFile(configFile)
Object.assign(process.env, shell)
if (args.demo) process.env.DEMO = "1"
// Demo sessions stay apart from real ones.
process.env.DATA_DIR ||= process.env.DEMO === "1" ? path.join(dataDir, "demo") : dataDir
process.env.REPOS_DIR ||= path.join(dataDir, "repos")

// Imported after the environment is set: the store reads DATA_DIR on load.
const { middleware } = await import("./api.ts")

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".map": "application/json"
}

// Built files by path; any other page is the app itself (client-side routes).
const serveStatic = async (pathname: string) => {
  const file = path.join(client, path.normalize(decodeURIComponent(pathname)))
  const inside = file.startsWith(client + path.sep)
  if (inside && (await stat(file).then((s) => s.isFile(), () => false))) {
    return { file, cache: pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" }
  }
  return { file: path.join(client, "index.html"), cache: "no-cache" }
}

const server = createServer((req, res) => {
  middleware(req, res, () => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname
    serveStatic(pathname)
      .then(async ({ cache, file }) => {
        const body = await readFile(file)
        res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": cache })
        res.end(body)
      })
      .catch((error: unknown) => {
        console.error(error)
        res.writeHead(500).end()
      })
  }).catch((error: unknown) => {
    console.error(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const port = Number(args.port ?? process.env.PORT ?? 5180)
const host = args.host ?? process.env.HOST ?? "localhost"

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Try --port ${port + 1}.` : error.message)
  process.exit(1)
})

server.listen(port, host, () => {
  const url = `http://${host}:${port}`
  console.log(`Refinements ${url}${args.demo ? " (demo)" : ""}`)
  console.log(`Settings    ${configFile}`)
  if (!args.demo && !process.env.GITLAB_TOKEN) console.log("            set GITLAB_TOKEN there, or try --demo")
  if (!args["no-open"]) {
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open"
    execFile(opener, [url], () => {})
  }
})
