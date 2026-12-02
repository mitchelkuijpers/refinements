import { Schema } from "effect"
import { TranscriberEngine } from "./Capture.ts"
import { Provider } from "./Provider.ts"
import { Language } from "./Session.ts"

export const SignedInThrough = Schema.Literals(["cli", "settings"])
export type SignedInThrough = typeof SignedInThrough.Type

export const TrackerLogin = Schema.Struct({
  provider: Provider,
  host: Schema.String,
  signedIn: Schema.Boolean,
  through: Schema.NullOr(SignedInThrough)
})
export type TrackerLogin = typeof TrackerLogin.Type

export const TrackerChosenBy = Schema.Literals(["checkout", "setting", "token", "cli", "nothing"])
export type TrackerChosenBy = typeof TrackerChosenBy.Type

export const IgnoredCheckout = Schema.Struct({
  projectPath: Schema.String,
  provider: Provider,
  reason: Schema.String
})
export type IgnoredCheckout = typeof IgnoredCheckout.Type

export const TrackerSetup = Schema.Struct({
  provider: Provider,
  host: Schema.String,
  signedIn: Schema.Boolean,
  chosenBy: TrackerChosenBy,
  chosenDetail: Schema.String,
  ignoredCheckout: Schema.NullOr(IgnoredCheckout),
  logins: Schema.Array(TrackerLogin)
})
export type TrackerSetup = typeof TrackerSetup.Type

export const ClaudeSetup = Schema.Struct({
  ready: Schema.Boolean,
  detail: Schema.String
})
export type ClaudeSetup = typeof ClaudeSetup.Type

export const TranscriberState = Schema.Literals(["ready", "not-installed", "not-answering"])
export type TranscriberState = typeof TranscriberState.Type

export const TranscriberSetup = Schema.Struct({
  engine: TranscriberEngine,
  state: TranscriberState,
  detail: Schema.String
})
export type TranscriberSetup = typeof TranscriberSetup.Type

export const Setup = Schema.Struct({
  demo: Schema.Boolean,
  settingsFile: Schema.String,
  tracker: TrackerSetup,
  claude: ClaudeSetup,
  transcriber: TranscriberSetup,
  language: Schema.NullOr(Language)
})
export type Setup = typeof Setup.Type

export const SCRIPTED_BISCOTTI = "Demo mode: a scripted Biscotti"

export const MicrophoneTest = Schema.Struct({ text: Schema.String })
export type MicrophoneTest = typeof MicrophoneTest.Type

export const needsSetup = (config: { readonly trackerConfigured: boolean; readonly language: Language | null }) =>
  !config.trackerConfigured || config.language === null
