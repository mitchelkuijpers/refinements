import { Config, Context, Effect, Layer, Option } from "effect"
import type { IssueTrackerError } from "../src/domain/Api.ts"
import type { Blocker } from "../src/domain/Project.ts"
import type { Provider } from "../src/domain/Provider.ts"
import type { Draft, Issue } from "../src/domain/Session.ts"
import type { TrackerChosenBy } from "../src/domain/Setup.ts"
import { gitHubLogin, gitLabLogin } from "./CliLogin.ts"
import { DemoMode } from "./Demo.ts"
import { Launch } from "./Launch.ts"

export interface ProjectInfo {
  readonly path: string
  readonly name: string
  readonly group: string
  readonly toRefine: number
}

export interface CandidateInfo {
  readonly iid: number
  readonly title: string
  readonly webUrl: string
  readonly blockedBy: ReadonlyArray<Blocker>
}

export interface Labels {
  readonly toRefine: string
  readonly refined: string
}

export interface IssueRef {
  readonly projectPath: string
  readonly iid: number
}

export const LabelsConfig = Config.all({
  toRefine: Config.String("REFINEMENT_LABEL").pipe(Config.withDefault("ready-for-refinement")),
  refined: Config.String("REFINED_LABEL").pipe(Config.withDefault("ready-for-development"))
})

const isSet = (name: string) => Config.String(name).pipe(Config.withDefault(""), Config.map((value) => value !== ""))

export interface TrackerChoice {
  readonly provider: Provider
  readonly chosenBy: TrackerChosenBy
  readonly chosenDetail: string
}

const TrackerSettings: Config.Config<Option.Option<TrackerChoice>> = Config.all({
  explicit: Config.Literals(["", "gitlab", "github"], "ISSUE_TRACKER").pipe(Config.withDefault("")),
  gitlabToken: isSet("GITLAB_TOKEN"),
  githubToken: isSet("GITHUB_TOKEN")
}).pipe(
  Config.map(({ explicit, githubToken, gitlabToken }): Option.Option<TrackerChoice> =>
    explicit !== ""
      ? Option.some({ provider: explicit, chosenBy: "setting", chosenDetail: "ISSUE_TRACKER" })
      : githubToken && !gitlabToken
      ? Option.some({ provider: "github", chosenBy: "token", chosenDetail: "GITHUB_TOKEN" })
      : gitlabToken
      ? Option.some({ provider: "gitlab", chosenBy: "token", chosenDetail: "GITLAB_TOKEN" })
      : Option.none()
  )
)

const nothingChosen: TrackerChoice = { provider: "gitlab", chosenBy: "nothing", chosenDetail: "" }

export const ProviderConfig: Config.Config<Provider> = TrackerSettings.pipe(
  Config.map((choice) => Option.getOrElse(choice, () => nothingChosen).provider)
)

export const settingsChoice = Effect.gen(function*() {
  return Option.getOrElse(yield* TrackerSettings, () => nothingChosen)
})

export const chooseTracker = Effect.gen(function*() {
  const { checkout } = yield* Launch
  if (checkout !== null) {
    return { provider: checkout.provider, chosenBy: "checkout", chosenDetail: checkout.projectPath } as TrackerChoice
  }
  const settled = yield* TrackerSettings
  if (Option.isSome(settled)) return settled.value
  if ((yield* gitLabLogin).configured) {
    return { provider: "gitlab", chosenBy: "cli", chosenDetail: "glab" } as TrackerChoice
  }
  if ((yield* gitHubLogin).configured) {
    return { provider: "github", chosenBy: "cli", chosenDetail: "gh" } as TrackerChoice
  }
  return nothingChosen
})

export const resolveProvider = Effect.map(chooseTracker, (choice) => choice.provider)

export class IssueTracker extends Context.Service<IssueTracker, {
  readonly provider: Provider
  readonly host: string
  readonly configured: boolean
  readonly labels: Labels
  readonly fetchIssue: (reference: string) => Effect.Effect<Issue, IssueTrackerError>
  readonly updateIssue: (projectPath: string, iid: number, draft: Draft) => Effect.Effect<void, IssueTrackerError>
  readonly addNote: (projectPath: string, iid: number, body: string) => Effect.Effect<void, IssueTrackerError>
  readonly listProjects: (search: string) => Effect.Effect<ReadonlyArray<ProjectInfo>, IssueTrackerError>
  readonly listCandidates: (projectPath: string) => Effect.Effect<ReadonlyArray<CandidateInfo>, IssueTrackerError>
  readonly checkoutProject: (projectPath: string) => Effect.Effect<string, IssueTrackerError>
}>()("refinements/IssueTracker") {
  static readonly layerFor = (provider: Provider) =>
    Layer.unwrap(Effect.gen(function*() {
      if (yield* DemoMode) return (yield* Effect.promise(() => import("./IssueTrackerFake.ts"))).layer
      return provider === "github"
        ? (yield* Effect.promise(() => import("./GitHub.ts"))).layer
        : (yield* Effect.promise(() => import("./GitLab.ts"))).layer
    }))

  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    if (yield* DemoMode) return IssueTracker.layerFor("gitlab")
    return IssueTracker.layerFor(yield* resolveProvider)
  }))
}
