import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { App } from "./App.ts"
import { followExplanationFrames } from "./components/Explanation.ts"
import { AppRoute } from "./routes.ts"
import { Recorder } from "./services/Recorder.ts"
import "./styles.css"
import "./theme.css"

// The microphone is one per page: the root provides it, so a recording
// started on a question card is the one the stop button ends.
const Main = BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer, Recorder.layerBrowser])
)

followExplanationFrames()

Layer.launch(Main).pipe(Effect.runFork)
