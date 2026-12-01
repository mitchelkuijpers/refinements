import { Config, Context, Effect, Layer } from "effect"
import type { IssueTrackerError } from "../src/domain/Api.ts"
import type { Blocker } from "../src/domain/Project.ts"
import type { Provider } from "../src/domain/Provider.ts"
import type { Draft, Issue } from "../src/domain/Session.ts"
import { DemoMode } from "./Demo.ts"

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

export const ProviderConfig: Config.Config<Provider> = Config.all({
  explicit: Config.Literals(["", "gitlab", "github"], "ISSUE_TRACKER").pipe(Config.withDefault("")),
  gitlabToken: isSet("GITLAB_TOKEN"),
  githubToken: isSet("GITHUB_TOKEN")
}).pipe(
  Config.map(({ explicit, githubToken, gitlabToken }) =>
    explicit !== "" ? explicit : githubToken && !gitlabToken ? "github" : "gitlab"
  )
)

export class IssueTracker extends Context.Service<IssueTracker, {
  readonly provider: Provider
  readonly configured: boolean
  readonly labels: Labels
  readonly fetchIssue: (reference: string) => Effect.Effect<Issue, IssueTrackerError>
  readonly updateIssue: (projectPath: string, iid: number, draft: Draft) => Effect.Effect<void, IssueTrackerError>
  readonly addNote: (projectPath: string, iid: number, body: string) => Effect.Effect<void, IssueTrackerError>
  readonly listProjects: (search: string) => Effect.Effect<ReadonlyArray<ProjectInfo>, IssueTrackerError>
  readonly listCandidates: (projectPath: string) => Effect.Effect<ReadonlyArray<CandidateInfo>, IssueTrackerError>
  readonly checkoutProject: (projectPath: string) => Effect.Effect<string, IssueTrackerError>
}>()("refinements/IssueTracker") {
  static readonly layer = Layer.unwrap(Effect.gen(function*() {
    const provider = yield* ProviderConfig
    if (yield* DemoMode) return (yield* Effect.promise(() => import("./IssueTrackerFake.ts"))).layer
    return provider === "github"
      ? (yield* Effect.promise(() => import("./GitHub.ts"))).layer
      : (yield* Effect.promise(() => import("./GitLab.ts"))).layer
  }))
}
