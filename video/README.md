# Demo video

A one-minute, silent demo of Refinements, made with [fframes](https://github.com/dmtrkovalenko/fframes):
a title card, five screen recordings with captions and zooms, and an end card.

```sh
video/setup-linux.sh                   # once, on Debian/Ubuntu: build tools, Rust, x264 ABI 163 (see below)
pnpm record:demo                       # in the repository root: records video/clips/*.mp4 (about 2 minutes)
cd video
cargo run --release -- render -o refinements-demo.mp4
cargo run --release -- frame 2s,10s,30s   # stills in frames/
cargo run --release -- timeline           # the scenes and their lengths
```

- `../scripts/record-demo.ts` runs the app in demo mode with a stand-in Biscotti that "hears" Sanne,
  Joris and Priya argue, and records each shot with Playwright at 1920×1080 (150% page zoom).
- `src/lib.rs` has the storyboard: which seconds of which clip, at what speed, the captions and where
  to zoom. The cuts are by the second, so re-check them with `frame` after changing the shots.
- Video can't go into `include_media_dir!` (it only takes fonts, images, audio, subtitles and Lottie),
  so `main.rs` reads `clips/` at run time with `MediaDirectory` and combines it with the embedded fonts.
  A scene plays a clip with `Clip::new("1-talk.mp4", 1.0..17.5).speed(1.3)` and draws
  `clip.image(&frame, ctx)` with `<image href={image.href()} …/>`.
- The fonts are static Manrope instances (500, 700, 800) cut from the variable font, under the
  SIL Open Font License (`media-OFL.txt`).
- The project uses the CPU renderer (`--backend cpu`): this machine has no GPU.
- Linux link fix: fframes downloads a prebuilt FFmpeg built against x264 ABI 163 (`x264_encoder_open_163`),
  while current Debian ships ABI 164, so linking fails. `setup-linux.sh` installs Debian's `libx264-163`
  next to it and `.cargo/config.toml` puts `/usr/local/lib/x264-163` (a `libx264.so` pointing at it) first
  on the linker path.
- `Cargo.toml` pins fframes to a git commit: the `=1.4.1` that `cargo fframes new` writes is not on crates.io.
- The recordings vary by a second or so between runs (Claude's scripted "thinking", Biscotti's stand-in).
  A cut past the end of a file shows an empty card, so check the lengths `pnpm record:demo` prints against
  the ranges in `src/lib.rs`.
- On 2 cores: the first `cargo build --release` takes about 7 minutes, a render about 2.5 to 3.5 minutes.
