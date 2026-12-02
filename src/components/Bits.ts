import type { Language } from "#domain/Session"
import { Component, Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Cause, Effect } from "effect"

const MOVES: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

const MoveWithArrowKeys = Mount.make("MoveWithArrowKeys", {}, (group: HTMLElement) =>
  Effect.callback<never>(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = MOVES[event.key]
      if (step === undefined) return
      const radios = Array.from(group.querySelectorAll<HTMLButtonElement>("[role=radio]"))
      const from = radios.findIndex((radio) => radio === document.activeElement)
      if (from === -1) return
      event.preventDefault()
      const next = radios[(from + step + radios.length) % radios.length]!
      if (next.getAttribute("aria-disabled") === "true") return
      next.focus()
      next.click()
    }
    group.addEventListener("keydown", onKey)
    return Effect.sync(() => group.removeEventListener("keydown", onKey))
  }).pipe(Effect.as(Component.noop)))

export const LanguageToggle = <M>(
  h: Html.H<M>,
  language: Language,
  onPick: (language: Language) => M,
  disabled = false,
  short = false
) =>
  h.div.class("segmented", short && "short").attrs({ role: "radiogroup", "aria-label": "Ticket language" })
    .onMount(MoveWithArrowKeys()).children(
      (["nl", "en"] as const).map((option) =>
        h.button.key(option).attrs({
          type: "button",
          role: "radio",
          "aria-checked": language === option ? "true" : "false",
          tabindex: language === option ? "0" : "-1",
          "aria-disabled": disabled ? "true" : "false",
          ...(short ? { "aria-label": option === "nl" ? "Nederlands" : "English" } : {})
        }).class(language === option && "selected").on("click", onPick(option)).children(
          short ? option.toUpperCase() : option === "nl" ? "Nederlands" : "English"
        )
      )
    )

export const Readiness = <M>(h: Html.H<M>, clear: number, total: number, size: "small" | "large") => {
  const radius = size === "large" ? 30 : 16
  const stroke = size === "large" ? 4 : 3.5
  const box = (radius + stroke) * 2
  const circumference = 2 * Math.PI * radius
  const share = total === 0 ? 0 : clear / total
  const tone = share >= 1 ? "ok" : share >= 0.5 ? "mid" : "low"
  return h.div.class("readiness", `readiness-${size}`, `tone-${tone}`).attrs({
    role: "img",
    "aria-label": `${clear} of ${total} clear`
  }).children(
    h.svg.attrs({ width: String(box), height: String(box), viewBox: `0 0 ${box} ${box}`, "aria-hidden": "true" })
      .children(
        h.circle.class("track").attrs({
          cx: String(box / 2),
          cy: String(box / 2),
          r: String(radius),
          "stroke-width": String(stroke)
        }),
        h.circle.class("value").attrs({
          cx: String(box / 2),
          cy: String(box / 2),
          r: String(radius),
          "stroke-width": String(stroke),
          "stroke-dasharray": `${circumference * share} ${circumference}`,
          transform: `rotate(-90 ${box / 2} ${box / 2})`
        })
      ),
    h.span.class("readiness-value").attr("aria-hidden", "true").children(`${clear}/${total}`),
    size === "large" && h.span.class("readiness-label").attr("aria-hidden", "true").children("clear")
  )
}

export const relativeTime = (iso: string) => {
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  if (seconds < 60) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })
}

export const duration = (ms: number) => {
  const total = Math.floor(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`
}

export const MicIcon = <M>(h: Html.H<M>) =>
  h.svg.class("icon").attrs({ viewBox: "0 0 24 24", width: "20", height: "20", "aria-hidden": "true" }).children(
    h.path.attrs({ d: "M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Z", fill: "currentColor" }),
    h.path.attrs({
      d: "M6 11.5a6 6 0 0 0 12 0M12 17.5V21m-3.5 0h7",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round"
    })
  )

export const StopIcon = <M>(h: Html.H<M>) =>
  h.svg.class("icon").attrs({ viewBox: "0 0 24 24", width: "18", height: "18", "aria-hidden": "true" }).children(
    h.rect.attrs({ x: "6", y: "6", width: "12", height: "12", rx: "2.5", fill: "currentColor" })
  )

export const SparkIcon = <M>(h: Html.H<M>) =>
  h.svg.class("icon").attrs({ viewBox: "0 0 24 24", width: "18", height: "18", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3Zm6.5 11l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z",
      fill: "currentColor"
    })
  )

export const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause)
  return error instanceof Error ? error.message : String(error)
}
