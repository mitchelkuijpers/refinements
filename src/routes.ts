import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Session: Route.make("/sessions/:id", { params: { id: Schema.String } }),
  NotFound: Route.make("/*")
})
