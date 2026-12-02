import { transcriberName } from "#domain/Capture"
import type { Config } from "#domain/Session"
import { needsSetup } from "#domain/Setup"
import { GetConfig } from "#queries/GetConfig"
import { Api } from "#services/Api"
import { Command, Component, Head, Mount, Router, UiSchema, type View } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { failureMessage } from "./components/Bits.ts"
import { HomePage } from "./pages/HomePage.ts"
import { RepoPage } from "./pages/RepoPage.ts"
import { SessionPage } from "./pages/sessions/SessionPage.ts"
import { SetupPage } from "./pages/SetupPage.ts"
import { AppRoute } from "./routes.ts"

const AppNavigation = Router.navigable(AppRoute)

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedHome: {},
  ClickedRetryConfig: {},
  LoadedConfig: { ready: Schema.Boolean }
})

export class ReloadConfig extends Command.Service<ReloadConfig>()("app/ReloadConfig", {
  invalidates: () => [GetConfig]
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

const FocusHeading = Mount.make("FocusHeading", {}, (page: HTMLElement) =>
  Effect.callback<void>((resume) => {
    const focus = () => {
      const heading = page.querySelector<HTMLElement>("h1")
      if (heading === null) return false
      if (document.activeElement !== null && document.activeElement !== document.body) return true
      heading.setAttribute("tabindex", "-1")
      heading.focus()
      return true
    }
    if (focus()) {
      resume(Effect.void)
      return
    }
    const observer = new MutationObserver(() => {
      if (!focus()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(page, { childList: true, subtree: true })
    return Effect.sync(() => observer.disconnect())
  }).pipe(Effect.timeout("15 seconds"), Effect.ignore, Effect.as(Component.noop)))

const isGatedRoute = (route: typeof AppRoute.Type) => route._tag === "Home" || route._tag === "Repo"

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
    : config.language === null
    ? { tone: "action", text: "Language not chosen" }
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

const SetupLink = <M>(h: Html.H<M>, tone: string, text: string, title: string) =>
  h.a.class("topbar-status", `tone-${tone}`).attrs({ href: AppRoute.Setup.href(), title }).children(
    h.span.class("topbar-dot").attr("aria-hidden", "true"),
    text
  )

type AppConfig = AsyncResult.AsyncResult<Config, unknown>

const TopbarStatus = <M>(h: Html.H<M>, config: AppConfig) =>
  AsyncResult.isSuccess(config)
    ? SetupStatus(h, config.value)
    : AsyncResult.isFailure(config)
    ? SetupLink(h, "action", "Settings not loaded", "Setup: the settings didn't load")
    : SetupLink(h, "neutral", "Setup", "Setup")

const ConfigFailed = <M>(h: Html.H<M>, config: AsyncResult.Failure<Config, unknown>, onRetry: M) =>
  h.div.class("empty app-config-failed").children(
    h.h1.class("display small").children("The settings didn't load."),
    h.p.class("pick-empty error").attr("role", "alert").children(failureMessage(config.cause)),
    h.div.class("app-config-actions").children(
      h.button.class("button primary").attr("type", "button").disabled(config.waiting).on("click", onRetry)
        .children(config.waiting ? h.span.class("spinner") : null, "Try again"),
      h.a.class("button").attr("href", AppRoute.Setup.href()).children("Open setup")
    )
  )

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    returnTo: Schema.NullOr(AppRoute),
    gateShown: Schema.Boolean,
    gateLifted: Schema.Boolean
  }),
  message: AppMessage,
  queries: {
    config: {
      query: GetConfig,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? AppMessage.LoadedConfig({ ready: !needsSetup(result.value) }) : undefined
    }
  }
}).make({
  init: ($) => ({ route: $.props.route, returnTo: null, gateShown: false, gateLifted: false }),
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: ({ route }) =>
        $.evolve({
          route,
          returnTo: route._tag !== "Setup"
            ? null
            : $.model.route._tag === "Setup"
            ? $.model.returnTo
            : $.model.route._tag === "NotFound"
            ? null
            : $.model.route,
          gateShown: false,
          gateLifted: false
        }),
      ClickedHome: () => $.run(AppNavigation.Home.push().pipe(Command.asNoop)),
      ClickedRetryConfig: () => $.run(ReloadConfig.make()),
      LoadedConfig: ({ ready }) =>
        !isGatedRoute($.model.route)
          ? $.model
          : !ready
          ? $.evolve({ gateShown: true, gateLifted: false })
          : $.model.gateShown
          ? $.evolve({ gateShown: false, gateLifted: true })
          : $.model
    }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · Refinements`), HtmlHead.lang("en")],
  view: (h, { route, returnTo, gateLifted }) => {
    const config = h.queries.config
    const gated = <C extends View.Content<typeof AppMessage.Type, any>>(page: () => C) =>
      AsyncResult.isSuccess(config)
        ? needsSetup(config.value)
          ? SetupPage(h, { key: "setup-gate", props: { gated: true, returnTo: null } })
          : gateLifted
          ? h.div.class("app-page").onMount(FocusHeading()).children(page())
          : page()
        : AsyncResult.isFailure(config)
        ? ConfigFailed(h, config, AppMessage.ClickedRetryConfig())
        : h.p.class("pick-empty app-loading").attr("role", "status").children(
          h.span.class("spinner"),
          "Loading your settings…"
        )
    return h.div.class("app").children(
      h.header.class("topbar").children(
        h.a.class("brand").attr("href", AppRoute.Home.href()).children(Logo(h), h.span("Refinements")),
        TopbarStatus(h, config)
      ),
      AppRoute.match(route, {
        Home: (route) => gated(() => HomePage(h, { key: AppRoute.printPath(route) })),
        Setup: () => SetupPage(h, { key: "setup", props: { gated: false, returnTo } }),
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

export const App = AppNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetConfig.layer, ReloadConfig.layer).pipe(Layer.provide(Api.layer)))
)
