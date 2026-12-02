import { transcriberName } from "#domain/Capture"
import type { Config } from "#domain/Session"
import { needsSetup } from "#domain/Setup"
import { GetConfig } from "#queries/GetConfig"
import { Api } from "#services/Api"
import { Command, Component, Head, Router, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { HomePage } from "./pages/HomePage.ts"
import { RepoPage } from "./pages/RepoPage.ts"
import { SessionPage } from "./pages/sessions/SessionPage.ts"
import { SetupPage } from "./pages/SetupPage.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedHome: {}
})

const Logo = <M>(h: Html.H<M>) =>
  h.svg.class("logo-mark").attrs({ viewBox: "0 0 32 32", width: "28", height: "28", "aria-hidden": "true" }).children(
    h.rect.attrs({ x: "1", y: "1", width: "30", height: "30", rx: "9", fill: "currentColor" }),
    h.path.attrs({
      d: "M9 18.5v-5M13 21v-10M17 23V9M21 20v-8M25 17.5v-3",
      stroke: "var(--paper)",
      "stroke-width": "2.4",
      "stroke-linecap": "round"
    })
  )

const status = (config: Config) =>
  !config.trackerConfigured
    ? { tone: "action", text: "Not signed in" }
    : !config.claudeReady
    ? { tone: "action", text: "Claude not ready" }
    : !config.transcriber.available
    ? { tone: "soft", text: `${transcriberName(config.transcriber.engine)} not ready` }
    : { tone: "ok", text: "Ready" }

const SetupStatus = <M>(h: Html.H<M>, config: Config) => {
  const { text, tone } = status(config)
  return h.a.class("topbar-status", `tone-${tone}`).attrs({
    href: AppRoute.Setup.href(),
    title: tone === "ok" ? "Setup: everything is ready" : `Setup: ${text.toLowerCase()}`
  }).children(h.span.class("topbar-dot").attr("aria-hidden", "true"), text)
}

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: {
    config: { query: GetConfig, args: () => ({}) }
  }
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: ({ route }) => ({ route }),
      ClickedHome: () => $.run(AppNavigation.Home.push().pipe(Command.asNoop))
    }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Refinements`), HtmlHead.lang("en")],
  view: (h, { route }) => {
    const config = h.queries.config
    const gate = AsyncResult.isSuccess(config) ? needsSetup(config.value) : AsyncResult.isInitial(config)
    const gated = <A>(page: () => A) =>
      !gate
        ? page()
        : AsyncResult.isInitial(config)
        ? h.p.class("pick-empty app-loading").children(h.span.class("spinner"))
        : SetupPage(h, { key: "setup-gate", props: { gated: true } })
    return h.div.class("app").children(
      h.header.class("topbar").children(
        h.a.class("brand").attr("href", AppRoute.Home.href()).children(Logo(h), h.span("Refinements")),
        AsyncResult.isSuccess(config) && SetupStatus(h, config.value)
      ),
      AppRoute.match(route, {
        Home: (route) => gated(() => HomePage(h, { key: AppRoute.printPath(route) })),
        Setup: () => SetupPage(h, { key: "setup", props: { gated: false } }),
        Repo: (route) =>
          gated(() => RepoPage(h, { key: AppRoute.printPath(route), props: { project: route.params["*"] } })),
        Session: (route) => SessionPage(h, { key: AppRoute.printPath(route), props: { id: route.params.id } }),
        NotFound: () =>
          h.div.class("empty").children(
            h.h1.class("display small").children("Nothing here."),
            h.button.class("button").attr("type", "button").on("click", AppMessage.ClickedHome()).children(
              "Back to start"
            )
          )
      })
    )
  }
})

export const App = AppNoDeps.pipe(Component.provide(GetConfig.layer.pipe(Layer.provide(Api.layer))))
