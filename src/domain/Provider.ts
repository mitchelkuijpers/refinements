import { Schema } from "effect"

export const Provider = Schema.Literals(["gitlab", "github"])
export type Provider = typeof Provider.Type

export const providerName = (provider: Provider) => (provider === "github" ? "GitHub" : "GitLab")

export const tokenSetting = (provider: Provider) => (provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN")
