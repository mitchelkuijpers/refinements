import { lookup, lookupService } from "node:dns/promises"
import { hostname } from "node:os"
import { defineConfig, loadEnv, type Plugin, type UserConfig } from "vite"

const api = (): Plugin => ({
  name: "refinements-api",
  async configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith("/api/")) return next()
      server.ssrLoadModule("/server/dev.ts").then(
        async ({ handler }) => (await handler)(req, res),
        (error: unknown) => next(error)
      )
    })
  }
})

const fullHostname = async () => {
  try {
    const { address } = await lookup(hostname())
    return (await lookupService(address, 0)).hostname
  } catch {
    return undefined
  }
}

const allowedHosts = async () => {
  const configured = (process.env.ALLOWED_HOSTS ?? "").split(",").map((host) => host.trim()).filter(Boolean)
  const own = await fullHostname()
  return [...new Set([".exe.xyz", ...configured, ...(own ? [own] : [])])]
}

export default defineConfig(async ({ command, isSsrBuild, mode }): Promise<UserConfig> => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""), process.env)
  return {
    plugins: [api()],
    build: { outDir: isSsrBuild ? "dist/server" : "dist/client", emptyOutDir: true },
    ...(command === "build" ? { ssr: { noExternal: true, external: ["@anthropic-ai/claude-agent-sdk"] } } : {}),
    server: {
      allowedHosts: command === "serve" ? await allowedHosts() : [],
      port: Number(process.env.PORT ?? 5180),
      host: process.env.HOST ?? "localhost"
    }
  }
})
