import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Setup: Route.make("/setup"),
  Repo: Route.make("/repos/*"),
  Session: Route.make("/sessions/:id", { params: { id: Schema.String } }),
  NotFound: Route.make("/*")
})
