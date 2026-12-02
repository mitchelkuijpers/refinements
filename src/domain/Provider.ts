import { Schema } from "effect"

export const Provider = Schema.Literals(["gitlab", "github"])
export type Provider = typeof Provider.Type

export const providerName = (provider: Provider) => (provider === "github" ? "GitHub" : "GitLab")

export const signInHint = (provider: Provider) =>
  provider === "github" ? "run gh auth login, or set GITHUB_TOKEN" : "run glab auth login, or set GITLAB_TOKEN"
