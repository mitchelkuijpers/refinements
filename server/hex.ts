import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import path from "node:path"

// Transcription goes through Hex's CLI: `hex transcribe <file>` uses the
// running Hex app (and its Parakeet v3 model) over Hex's local API, or starts
// an embedded service when Hex isn't running. It decodes WebM/Opus and MP4
// itself, so the browser's MediaRecorder output goes in as-is.

// HEX_BIN when set, else the CLI inside the installed app (Hex doesn't put it
// on PATH), else `hex` on PATH.
const APP_BINS = ["/Applications", path.join(homedir(), "Applications")].map((dir) => path.join(dir, "Hex.app", "Contents", "MacOS", "hex"))
const bin = () => process.env.HEX_BIN || APP_BINS.find((file) => existsSync(file)) || "hex"

export class HexError extends Error {}

const exec = (args: ReadonlyArray<string>, timeout: number) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(bin(), args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(new HexError(`Can't find the hex CLI (${bin()}). Install Hex in Applications, or set HEX_BIN.`))
        return
      }
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0
      resolve({ code, stdout, stderr })
    })
  })

export const check = async (): Promise<{ available: boolean; detail: string }> => {
  try {
    const { code, stdout, stderr } = await exec(["--version"], 5_000)
    return code === 0
      ? { available: true, detail: stdout.trim() || "hex" }
      : { available: false, detail: stderr.trim() || `hex exited with ${code}` }
  } catch (error) {
    return { available: false, detail: (error as Error).message }
  }
}

const extensionFor = (mime: string) =>
  mime.includes("webm") ? "webm"
  : mime.includes("mp4") || mime.includes("m4a") ? "m4a"
  : mime.includes("ogg") ? "ogg"
  : mime.includes("wav") ? "wav"
  : "webm"

export const transcribe = async (audio: Buffer, mime: string): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), "refinements-"))
  const file = path.join(dir, `recording.${extensionFor(mime)}`)
  try {
    await writeFile(file, audio)
    const args = ["transcribe", file]
    if (process.env.HEX_MODEL) args.push("--model", process.env.HEX_MODEL)
    const { code, stderr, stdout } = await exec(args, 10 * 60_000)
    // Exit 4: Hex heard no speech at all.
    if (code === 4) return ""
    if (code !== 0) throw new HexError(stderr.trim() || `hex transcribe exited with ${code}`)
    return stdout.trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
