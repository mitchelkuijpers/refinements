import { defineConfig, loadEnv, type Plugin } from "vite"

// One process: Vite serves the UI and mounts the JSON API in server/ on the
// same port, so the team runs `pnpm dev` and opens one URL.
const api = (): Plugin => ({
  name: "refinements-api",
  async configureServer(server) {
    // Load per request (Vite caches it), so edits to server/ apply without a restart.
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith("/api/")) return next()
      server.ssrLoadModule("/server/api.ts").then(
        ({ middleware }) => middleware(req, res, next),
        (error: unknown) => next(error)
      )
    })
  }
})

export default defineConfig(({ mode }) => {
  // Make .env visible to the server code, not only to import.meta.env.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""), process.env)
  return {
    plugins: [api()],
    server: {
	    allowedHosts: ["avisi-refinement.exe.xyz"],
	    port: Number(process.env.PORT ?? 5180), host: process.env.HOST ?? "localhost" }
  }
})
