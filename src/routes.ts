import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Repo: Route.make("/repos/*"),
  Session: Route.make("/sessions/:id", { params: { id: Schema.String } }),
  NotFound: Route.make("/*")
})
