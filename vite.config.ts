import { defineConfig, loadEnv, type Plugin } from "vite"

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

export default defineConfig(({ command, isSsrBuild, mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""), process.env)
  return {
    plugins: [api()],
    build: { outDir: isSsrBuild ? "dist/server" : "dist/client", emptyOutDir: true },
    ...(command === "build" ? { ssr: { noExternal: true, external: ["@anthropic-ai/claude-agent-sdk"] } } : {}),
    server: {
      allowedHosts: [".exe.xyz"],
      port: Number(process.env.PORT ?? 5180),
      host: process.env.HOST ?? "localhost",
      watch: { ignored: ["**/repos/**"] }
    }
  }
})
