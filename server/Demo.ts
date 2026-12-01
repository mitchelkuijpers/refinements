import { Config } from "effect"

export const DemoMode = Config.Boolean("DEMO").pipe(Config.withDefault(false))
