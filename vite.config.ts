import { defineConfig, loadEnv, type Plugin } from "vite"

// One process: Vite serves the UI and mounts the JSON API in server/ on the
// same port, so the team runs `pnpm dev` and opens one URL.
const api = (): Plugin => ({
  name: "refinements-api",
  async configureServer(server) {
    const { middleware } = await server.ssrLoadModule("/server/api.ts")
    server.middlewares.use((req, res, next) => void middleware(req, res, next))
  }
})

export default defineConfig(({ mode }) => {
  // Make .env visible to the server code, not only to import.meta.env.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""), process.env)
  return {
    plugins: [api()],
    server: { port: Number(process.env.PORT ?? 5180), host: process.env.HOST ?? "localhost" }
  }
})
