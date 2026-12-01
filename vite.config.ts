import { defineConfig, loadEnv, type Plugin } from "vite"

// One process: Vite serves the UI and mounts the JSON API in server/ on the
// same port, so the team runs `pnpm dev` and opens one URL.
const api = (): Plugin => ({
  name: "refinements-api",
  async configureServer(server) {
    // Load per request (Vite caches it), so edits to server/ apply without a restart.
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
  // Make .env visible to the server code, not only to import.meta.env.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""), process.env)
  return {
    plugins: [api()],
    // `pnpm build`: the UI into dist/client, and server/main.ts into
    // dist/server for the installed `refinements` command. Everything is
    // bundled except the Agent SDK, which brings Claude's native binary. In
    // `pnpm dev` the server loads its packages from node_modules as they are.
    build: { outDir: isSsrBuild ? "dist/server" : "dist/client", emptyOutDir: true },
    ...(command === "build" ? { ssr: { noExternal: true, external: ["@anthropic-ai/claude-agent-sdk"] } } : {}),
    server: {
      allowedHosts: ["avisi-refinement.exe.xyz"],
      port: Number(process.env.PORT ?? 5180),
      host: process.env.HOST ?? "localhost"
    }
  }
})
