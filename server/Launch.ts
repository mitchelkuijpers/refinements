import { Context } from "effect"
import { resolve } from "node:path"
import type { CheckoutProject } from "./ProjectFromCheckout.ts"

export interface IgnoredCheckout {
  readonly project: CheckoutProject
  readonly reason: string
}

export interface LaunchInfo {
  readonly checkout: CheckoutProject | null
  readonly ignoredCheckout: IgnoredCheckout | null
  readonly settingsFile: string
}

export const Launch = Context.Reference<LaunchInfo>("refinements/Launch", {
  defaultValue: () => ({ checkout: null, ignoredCheckout: null, settingsFile: resolve(".env") })
})
