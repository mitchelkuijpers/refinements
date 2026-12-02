import { type Provider, providerName } from "#domain/Provider"
import { ApiError, Language } from "#domain/Session"
import type { Setup, TrackerLogin, TrackerSetup, TranscriberSetup } from "#domain/Setup"
import { GetConfig } from "#queries/GetConfig"
import { GetSetup } from "#queries/GetSetup"
import { Api } from "#services/Api"
import { MICROPHONE_NOT_ALLOWED, Recorder, RecorderError } from "#services/Recorder"
import { Command, Component, Head, Router, Subscription, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { failureMessage, LanguageToggle, MicIcon } from "../components/Bits.ts"
import { AppRoute } from "../routes.ts"

const AppNavigation = Router.navigable(AppRoute)

const LISTEN_MS = 3000

export const SetupPageMessage = UiSchema.TaggedEnum({
  ClickedCheckAgain: {},
  PickedLanguage: { language: Language },
  ClickedStart: {},
  SucceededSaveLanguage: {},
  FailedSaveLanguage: { message: Schema.String },
  ClickedTestMicrophone: {},
  SucceededStartMicrophone: {},
  FailedStartMicrophone: { message: Schema.String },
  MeasuredLevel: { level: Schema.Finite },
  CompletedListening: {},
  SucceededTestMicrophone: { text: Schema.String },
  FailedTestMicrophone: { message: Schema.String },
  ClickedCopy: { text: Schema.String },
  SucceededCopy: { text: Schema.String },
  FailedCopy: {},
  CompletedCopiedPause: { text: Schema.String }
})
export type SetupPageMessage = typeof SetupPageMessage.Type

export class CheckSetup extends Command.Service<CheckSetup>()("setup/CheckSetup", {
  invalidates: () => [GetSetup, GetConfig]
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

export class SaveLanguage extends Command.Service<SaveLanguage>()("setup/SaveLanguage", {
  args: { language: Language },
  success: SetupPageMessage,
  invalidates: () => [GetSetup, GetConfig]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const api = yield* Api
    return ({ language }) =>
      api.chooseLanguage(language).pipe(
        Effect.match({
          onSuccess: () => SetupPageMessage.SucceededSaveLanguage(),
          onFailure: (error: ApiError) => SetupPageMessage.FailedSaveLanguage({ message: error.message })
        })
      )
  }))
}

export class StartMicrophone extends Command.Service<StartMicrophone>()("setup/StartMicrophone", {
  success: SetupPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const recorder = yield* Recorder
    return () =>
      recorder.start.pipe(
        Effect.match({
          onSuccess: () => SetupPageMessage.SucceededStartMicrophone(),
          onFailure: (error: RecorderError) => SetupPageMessage.FailedStartMicrophone({ message: error.message })
        })
      )
  }))
}

export class WaitWhileListening extends Command.Service<WaitWhileListening>()("setup/WaitWhileListening", {
  success: SetupPageMessage
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.sleep(LISTEN_MS).pipe(Effect.as(SetupPageMessage.CompletedListening())))
  )
}

export class TestMicrophone extends Command.Service<TestMicrophone>()("setup/TestMicrophone", {
  success: SetupPageMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const recorder = yield* Recorder
    const api = yield* Api
    return () =>
      recorder.stop.pipe(
        Effect.flatMap(({ audio }) => api.testMicrophone(audio)),
        Effect.match({
          onSuccess: ({ text }) => SetupPageMessage.SucceededTestMicrophone({ text }),
          onFailure: (error: ApiError | RecorderError) =>
            SetupPageMessage.FailedTestMicrophone({ message: error.message })
        })
      )
  }))
}

export class CopyCommand extends Command.Service<CopyCommand>()("setup/CopyCommand", {
  args: { text: Schema.String },
  success: SetupPageMessage
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
        Effect.match({
          onSuccess: () => SetupPageMessage.SucceededCopy({ text }),
          onFailure: () => SetupPageMessage.FailedCopy()
        })
      )
    )
  )
}

export class WaitAfterCopy extends Command.Service<WaitAfterCopy>()("setup/WaitAfterCopy", {
  args: { text: Schema.String },
  success: SetupPageMessage
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) =>
      Effect.sleep("2 seconds").pipe(Effect.as(SetupPageMessage.CompletedCopiedPause({ text })))
    )
  )
}

const MicState = Schema.Literals(["idle", "starting", "listening", "transcribing", "heard", "failed"])

const SetupPageModel = Schema.Struct({
  language: Schema.NullOr(Language),
  mic: MicState,
  micText: Schema.String,
  micLevel: Schema.Finite,
  copied: Schema.NullOr(Schema.String),
  starting: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
type Model = typeof SetupPageModel.Type

type H = Html.H<SetupPageMessage>

type Tone = "ok" | "action" | "soft" | "neutral"

const cliOf = (provider: Provider) => (provider === "github" ? "gh" : "glab")
const tokenOf = (provider: Provider) => (provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN")
const urlOf = (provider: Provider) => (provider === "github" ? "GITHUB_URL" : "GITLAB_URL")
const defaultHost = (provider: Provider) => (provider === "github" ? "github.com" : "gitlab.com")
const loginCommand = (provider: Provider, host: string) =>
  host === "" || host === defaultHost(provider)
    ? `${cliOf(provider)} auth login`
    : `${cliOf(provider)} auth login --hostname ${host}`

const otherProvider = (provider: Provider): Provider => (provider === "github" ? "gitlab" : "github")

const loginFor = (tracker: TrackerSetup, provider: Provider): TrackerLogin =>
  tracker.logins.find((login) => login.provider === provider) ??
    { provider, host: defaultHost(provider), signedIn: false, through: null }

const chosenClause = (h: H, tracker: TrackerSetup) => {
  switch (tracker.chosenBy) {
    case "checkout":
      return ["because you started it in ", h.code.class("setup-path").children(tracker.chosenDetail)]
    case "setting":
      return ["by ", h.code(tracker.chosenDetail), " in the settings file"]
    case "token":
      return ["because ", h.code(tracker.chosenDetail), " is set in the settings file"]
    case "cli":
      return ["because ", h.code(tracker.chosenDetail), " is signed in"]
    case "nothing":
      return null
  }
}

const Through = (h: H, login: { readonly provider: Provider; readonly through: TrackerLogin["through"] }) =>
  login.through === "settings"
    ? ["with ", h.code(tokenOf(login.provider)), " from the settings file"]
    : ["through ", h.code(cliOf(login.provider))]

const trackerTone = (setup: Setup): Tone => (setup.tracker.signedIn ? "ok" : "action")
const claudeTone = (setup: Setup): Tone => (setup.claude.ready ? "ok" : "action")
const transcriberTone = (setup: Setup): Tone => (setup.transcriber.state === "ready" ? "ok" : "soft")

const toDo = (setup: Setup) =>
  [trackerTone(setup), claudeTone(setup), transcriberTone(setup)].filter((tone) => tone !== "ok").length

const StatusIcon = <M>(h: Html.H<M>, tone: Tone) =>
  h.span.class("setup-icon", `tone-${tone}`).attr("aria-hidden", "true").children(
    h.svg.attrs({ viewBox: "0 0 20 20", width: "20", height: "20" }).children(
      tone === "ok"
        ? h.path.attrs({
          d: "M5.5 10.5l3 3 6-7",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2.2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round"
        })
        : tone === "neutral"
        ? h.circle.attrs({ cx: "10", cy: "10", r: "2", fill: "currentColor" })
        : [
          h.path.attrs({
            d: "M10 5.5v5.5",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2.2",
            "stroke-linecap": "round"
          }),
          h.circle.attrs({ cx: "10", cy: "14.5", r: "1.3", fill: "currentColor" })
        ]
    )
  )

const Row = <M, C extends View.Children<M>>(
  h: Html.H<M>,
  options: {
    readonly key: string
    readonly label: string
    readonly tone: Tone
    readonly state: string
    readonly children: C
  }
) =>
  h.li.key(options.key).class("setup-row", `tone-${options.tone}`).children(
    StatusIcon(h, options.tone),
    h.div.class("setup-row-body").children(
      h.div.class("setup-row-head").children(
        h.h2.class("setup-label").children(options.label),
        h.span.class("setup-state", `tone-${options.tone}`).children(options.state)
      ),
      options.children
    )
  )

const CommandLine = <M>(h: Html.H<M>, text: string, copied: string | null, onCopy: M) =>
  h.div.class("setup-command").children(
    h.code.children(h.span.class("setup-prompt").attr("aria-hidden", "true").children("$ "), text),
    h.button.class("setup-copy").attrs({ type: "button", "aria-label": `Copy ${text}` }).on("click", onCopy)
      .children(copied === text ? "Copied" : "Copy")
  )

const Path = <M>(h: Html.H<M>, path: string) => h.code.class("setup-path").children(path)

export const SetupPageNoDeps = Html.component({
  name: "SetupPage",
  props: Schema.Struct({ gated: Schema.Boolean }),
  model: SetupPageModel,
  message: SetupPageMessage,
  queries: {
    setup: { query: GetSetup, args: () => ({}) }
  },
  restore: (model) => ({ ...model, mic: "idle" as const, micLevel: 0, starting: false, copied: null })
}).make({
  init: () => ({
    language: null,
    mic: "idle" as const,
    micText: "",
    micLevel: 0,
    copied: null,
    starting: false,
    error: null
  }),
  update: ($, message) => {
    const setup = AsyncResult.isSuccess($.queries.setup) ? $.queries.setup.value : null
    const chosen = $.model.language ?? setup?.language ?? "nl"
    return SetupPageMessage.match(message, {
      ClickedCheckAgain: () => $.evolve({ error: null }).run(CheckSetup.make()),
      PickedLanguage: ({ language }) =>
        setup !== null && setup.language !== null
          ? $.evolve({ language, error: null }).run(SaveLanguage.make({ language }))
          : $.evolve({ language }),
      ClickedStart: () => {
        if (setup === null || !(setup.demo || setup.tracker.signedIn)) return $.model
        if (setup.language === null || setup.language !== chosen) {
          return $.evolve({ starting: true, error: null }).run(SaveLanguage.make({ language: chosen }))
        }
        if ($.props.gated) return $.run(CheckSetup.make())
        return $.run(AppNavigation.Home.push().pipe(Command.asNoop))
      },
      SucceededSaveLanguage: () =>
        $.model.starting && !$.props.gated
          ? $.evolve({ starting: false }).run(AppNavigation.Home.push().pipe(Command.asNoop))
          : $.evolve({ starting: false }),
      FailedSaveLanguage: ({ message }) => $.evolve({ starting: false, error: message }),
      ClickedTestMicrophone: () =>
        $.model.mic === "starting" || $.model.mic === "listening" || $.model.mic === "transcribing"
          ? $.model
          : $.evolve({ mic: "starting", micText: "", micLevel: 0 }).run(StartMicrophone.make()),
      SucceededStartMicrophone: () => $.evolve({ mic: "listening" }).run(WaitWhileListening.make()),
      FailedStartMicrophone: ({ message }) => $.evolve({ mic: "failed", micText: message }),
      MeasuredLevel: ({ level }) => $.evolve({ micLevel: level }),
      CompletedListening: () =>
        $.model.mic === "listening"
          ? $.evolve({ mic: "transcribing", micLevel: 0 }).run(TestMicrophone.make())
          : $.model,
      SucceededTestMicrophone: ({ text }) => $.evolve({ mic: "heard", micText: text }),
      FailedTestMicrophone: ({ message }) => $.evolve({ mic: "failed", micText: message }),
      ClickedCopy: ({ text }) => $.run(CopyCommand.make({ text })),
      SucceededCopy: ({ text }) => $.evolve({ copied: text }).run(WaitAfterCopy.make({ text })),
      FailedCopy: () => $.model,
      CompletedCopiedPause: ({ text }) => $.model.copied === text ? $.evolve({ copied: null }) : $.model
    })
  },
  subscriptions: ({ model }) => [
    model.mic === "listening" &&
    Subscription.make("levels", "microphone", () =>
      Stream.unwrap(Effect.gen(function*() {
        const recorder = yield* Recorder
        return recorder.levels
      })).pipe(Stream.map(({ level }) => SetupPageMessage.MeasuredLevel({ level }))))
  ],
  head: () => [Head.title("Getting ready")],
  view: (h, model) =>
    h.div.class("pick setup").children(
      h.p.class("pick-step").children("Getting ready"),
      h.h1.class("pick-heading").children("Before the team sits down"),
      AsyncResult.match(h.queries.setup, {
        onInitial: () => h.p.class("pick-empty").children(h.span.class("spinner"), "Checking your setup…"),
        onFailure: ({ cause }) =>
          h.div.class("setup-failed").children(
            h.p.class("pick-empty").attr("role", "alert").children(failureMessage(cause)),
            h.button.class("button").attr("type", "button").on("click", SetupPageMessage.ClickedCheckAgain())
              .children("Check again")
          ),
        onSuccess: ({ value: setup, waiting }) => Checklist(h, setup, model, waiting, h.props.gated)
      })
    )
})

const Checklist = (
  h: H,
  setup: Setup,
  model: Model,
  checking: boolean,
  gated: boolean
) => {
  const signedIn = setup.demo || setup.tracker.signedIn
  const remaining = toDo(setup)
  const language = model.language ?? setup.language ?? "nl"
  const firstVisit = setup.language === null
  const copy = (text: string) => SetupPageMessage.ClickedCopy({ text })
  const status = remaining === 0
    ? "Everything is ready."
    : !signedIn
    ? "Sign in to your issue tracker to start."
    : remaining === 1
    ? "One thing still needs you, but you can start."
    : `${remaining} things still need you, but you can start.`
  const summary = setup.demo ? `Demo mode, with example projects and a scripted Claude. ${status}` : status
  return h.div.class("setup-body").children(
    h.p.class("setup-summary", !signedIn && "blocking").attrs({ role: "status", "aria-live": "polite" }).children(
      checking ? [h.span.class("spinner"), "Checking…"] : summary
    ),
    h.ol.class("setup-list").children(
      TrackerRow(h, setup, model.copied, copy),
      Row(h, {
        key: "claude",
        label: "Claude",
        tone: claudeTone(setup),
        state: claudeTone(setup) === "ok" ? "Ready" : "Action needed",
        children: setup.demo
          ? [h.p.class("setup-line").children("Scripted in demo mode.")]
          : setup.claude.ready
          ? [h.p.class("setup-line").children("Uses ", h.strong(setup.claude.detail), ".")]
          : [
            setup.claude.detail !== "" && h.p.class("setup-line").children(setup.claude.detail),
            h.p.class("setup-line").children("Run Claude Code once and log in:"),
            CommandLine(h, "claude", model.copied, copy("claude")),
            h.p.class("setup-line quiet").children(
              "Or set ",
              h.code("ANTHROPIC_API_KEY"),
              " in ",
              Path(h, setup.settingsFile),
              "."
            )
          ]
      }),
      TranscriberRow(h, setup.transcriber),
      setup.transcriber.engine === "hex" && setup.transcriber.state === "ready" && MicrophoneRow(h, model),
      Row(h, {
        key: "language",
        label: "Ticket language",
        tone: firstVisit ? "neutral" : "ok",
        state: firstVisit ? "Choose one" : "Saved",
        children: [
          h.div.class("setup-language").children(
            h.p.class("setup-line").children(
              firstVisit
                ? "The language Claude asks its questions and writes the ticket in. You can change it per ticket."
                : "Changes are saved right away. You can still change it per ticket."
            ),
            LanguageToggle(h, language, (language) => SetupPageMessage.PickedLanguage({ language }))
          )
        ]
      })
    ),
    model.error !== null && h.p.class("setup-error").attr("role", "alert").children(model.error),
    h.div.class("setup-actions").children(
      h.button.class("button primary large").attr("type", "button").disabled(!signedIn || model.starting)
        .on("click", SetupPageMessage.ClickedStart()).children(
          model.starting ? h.span.class("spinner") : null,
          firstVisit || gated ? "Start refining" : "Back to refining"
        ),
      h.button.class("button large").attr("type", "button").disabled(checking)
        .on("click", SetupPageMessage.ClickedCheckAgain()).children("Check again")
    ),
    !signedIn &&
      h.p.class("setup-hint").children(
        "Signed in somewhere else? Press Check again. No account at hand? ",
        h.code("refinements --demo"),
        " runs it with example projects and a scripted Claude."
      ),
    signedIn && remaining > 0 &&
      h.p.class("setup-hint").children("Claude and the transcriber don't block you: you can start and type notes.")
  )
}

const TrackerRow = (h: H, setup: Setup, copied: string | null, copy: (text: string) => SetupPageMessage) => {
  const tracker = setup.tracker
  const tone = trackerTone(setup)
  const ignored = tracker.ignoredCheckout === null ? null : h.p.class("setup-warning").children(
    "Ignored the ",
    providerName(tracker.ignoredCheckout.provider),
    " checkout in ",
    Path(h, tracker.ignoredCheckout.projectPath),
    " because ",
    tracker.ignoredCheckout.reason,
    ". Change that in ",
    Path(h, setup.settingsFile),
    " to open that project."
  )
  const tokenLine = (providers: ReadonlyArray<Provider>, selfHosted: boolean) =>
    h.p.class("setup-line quiet").children(
      "Or set ",
      ...providers.flatMap((provider, index) => [index > 0 ? " or " : "", h.code(tokenOf(provider))]),
      selfHosted && providers.length === 1 ? [" with ", h.code(urlOf(providers[0]!))] : null,
      " in ",
      Path(h, setup.settingsFile),
      "."
    )

  if (setup.demo) {
    return Row(h, {
      key: "tracker",
      label: "Issue tracker",
      tone,
      state: "Ready",
      children: [h.p.class("setup-line").children(`A pretend ${providerName(tracker.provider)} with example projects.`)]
    })
  }

  if (tracker.chosenBy === "nothing" && !tracker.signedIn) {
    return Row(h, {
      key: "tracker",
      label: "Issue tracker",
      tone,
      state: "Sign in",
      children: [
        ignored,
        h.p.class("setup-line").children("Sign in to the one your tickets live in, with its CLI:"),
        h.div.class("setup-choices").children(
          (["github", "gitlab"] as const).map((provider) => {
            const login = loginFor(tracker, provider)
            const command = loginCommand(provider, login.host)
            return h.div.key(provider).class("setup-choice").children(
              h.strong.class("setup-choice-name").children(providerName(provider)),
              CommandLine(h, command, copied, copy(command))
            )
          })
        ),
        tokenLine(["github", "gitlab"], false)
      ]
    })
  }

  const name = providerName(tracker.provider)
  const clause = chosenClause(h, tracker)
  const other = loginFor(tracker, otherProvider(tracker.provider))
  const otherLine = h.p.class("setup-line quiet setup-other").children(
    providerName(other.provider),
    " on ",
    other.host,
    ": ",
    other.signedIn ? ["signed in ", ...Through(h, other)] : "not signed in"
  )

  if (tracker.signedIn) {
    const through = tracker.logins.find((login) => login.provider === tracker.provider)?.through ?? "cli"
    return Row(h, {
      key: "tracker",
      label: "Issue tracker",
      tone,
      state: "Ready",
      children: [
        ignored,
        h.p.class("setup-line").children(
          h.strong(name),
          " on ",
          h.strong(tracker.host),
          ", signed in ",
          ...Through(h, { provider: tracker.provider, through }),
          "."
        ),
        clause !== null && h.p.class("setup-line quiet").children("Chosen ", ...clause, "."),
        otherLine
      ]
    })
  }

  const command = loginCommand(tracker.provider, tracker.host)
  const selfHosted = tracker.host !== defaultHost(tracker.provider)
  return Row(h, {
    key: "tracker",
    label: "Issue tracker",
    tone,
    state: "Sign in",
    children: [
      ignored,
      h.p.class("setup-line").children(
        "Not signed in to ",
        h.strong(name),
        " on ",
        h.strong(tracker.host),
        clause !== null ? [", chosen ", ...clause] : null,
        ". Run:"
      ),
      CommandLine(h, command, copied, copy(command)),
      tokenLine([tracker.provider], selfHosted),
      otherLine
    ]
  })
}

const TranscriberRow = (h: H, transcriber: TranscriberSetup) => {
  const ready = transcriber.state === "ready"
  const hex = transcriber.engine === "hex"
  const name = hex ? "Hex" : "Biscotti"
  const detail = transcriber.detail !== "" && !ready &&
    h.p.class("setup-line quiet setup-detail").children(transcriber.detail)
  const fallback = h.p.class("setup-line quiet").children("Typed notes still work without it.")
  const children = ready
    ? [
      h.p.class("setup-line").children(
        hex
          ? "Hex turns each recording into text on this Mac."
          : "Biscotti records the room and sends the transcript back with speaker names."
      )
    ]
    : hex && transcriber.state === "not-installed"
    ? [
      h.p.class("setup-line").children(
        "Hex isn't installed. Get it from ",
        h.a.attrs({ href: "https://github.com/anomalyco/hex", target: "_blank", rel: "noreferrer" }).children(
          "github.com/anomalyco/hex"
        ),
        ", put it in Applications and open it once."
      ),
      detail,
      fallback
    ]
    : hex
    ? [
      h.p.class("setup-line").children("Hex is installed but isn't answering. Open Hex, then check again."),
      detail,
      fallback
    ]
    : [
      h.p.class("setup-line").children(
        "Biscotti isn't answering. Start Biscotti and switch on its MCP server (Settings → General → MCP)."
      ),
      detail,
      fallback
    ]
  return Row(h, {
    key: "transcriber",
    label: `Transcriber · ${name}`,
    tone: ready ? "ok" : "soft",
    state: ready ? "Ready" : transcriber.state === "not-installed" ? "Not installed" : "Not answering",
    children
  })
}

const MicrophoneRow = (h: H, model: Model) => {
  const busy = model.mic === "starting" || model.mic === "listening" || model.mic === "transcribing"
  const tone: Tone = model.mic === "heard" ? "ok" : model.mic === "failed" ? "soft" : "neutral"
  const state = model.mic === "heard"
    ? "Works"
    : model.mic === "failed"
    ? "Didn't work"
    : busy
    ? "Testing"
    : "Not tested"
  return Row(h, {
    key: "microphone",
    label: "Microphone",
    tone,
    state,
    children: [
      h.p.class("setup-line").children("Say a sentence; Hex should write it down. Takes three seconds."),
      h.div.class("setup-mic").children(
        h.button.class("button").attr("type", "button").disabled(busy)
          .on("click", SetupPageMessage.ClickedTestMicrophone()).children(
            busy && model.mic !== "listening" ? h.span.class("spinner") : MicIcon(h),
            model.mic === "starting"
              ? "Starting…"
              : model.mic === "listening"
              ? "Listening…"
              : model.mic === "transcribing"
              ? "Transcribing…"
              : model.mic === "idle"
              ? "Test microphone"
              : "Test again"
          ),
        model.mic === "listening" &&
          h.span.class("setup-meter").attr("aria-hidden", "true").children(
            h.span.class("setup-meter-fill").style({ width: `${Math.round(model.micLevel * 100)}%` })
          )
      ),
      h.div.attrs({ "aria-live": "polite" }).children(
        model.mic === "heard" &&
          h.p.class("setup-heard").children(
            h.span.class("setup-heard-label").children("Hex heard"),
            h.q(model.micText)
          ),
        model.mic === "failed" &&
          h.p.class("setup-warning").children(
            model.micText,
            " ",
            model.micText === MICROPHONE_NOT_ALLOWED
              ? "Allow the microphone for this page in the browser's site settings, then test again."
              : "Typed notes still work."
          )
      )
    ]
  })
}

export const SetupPage = SetupPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      CheckSetup.layer,
      SaveLanguage.layer,
      StartMicrophone.layer,
      WaitWhileListening.layer,
      TestMicrophone.layer,
      CopyCommand.layer,
      WaitAfterCopy.layer,
      GetSetup.layer
    ).pipe(Layer.provide(Api.layer))
  )
)
