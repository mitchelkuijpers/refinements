# Demo video

A silent demo of Refinements (about 80 s), made with [fframes](https://github.com/dmtrkovalenko/fframes) and
shot as a mockumentary: a title card, the app filmed between letterbox bars with REC, a running timecode, a film
grade, name tags and subtitles of what Michel, Eric and Marcél said, and an end card.

```sh
video/setup-linux.sh                   # once, on Debian/Ubuntu: build tools, Rust, x264 ABI 163 (see below)
pnpm record:demo                       # in the repository root: records video/clips/*.mp4 and marks.json (about 3 minutes)
cd video
cargo run --release -- render -o refinements-mockumentary.mp4   # about 6 minutes on 2 cores
cargo run --release -- frame 2s,10s,30s   # stills in frames/
cargo run --release -- timeline           # the scenes and their lengths
```

- `../scripts/record-demo.ts` runs the app in demo mode, in dark mode, with a stand-in Biscotti that "hears"
  Michel, Eric and Marcél argue, and records each shot with Playwright at 1920×1080 (150% page zoom).
- Next to the clips it writes `clips/marks.json`: the length of each clip and the second (and the box on screen)
  of the moments that matter, such as `q1`, `explanation` or `changed`. `src/lib.rs` cuts, zooms and times every
  caption and subtitle relative to those marks and keeps every cut inside its file, so a re-recording that runs
  a second longer or shorter needs no edits. A zoom starts at its mark (when the content is on screen) and fits
  the marked box; a zoom with `max` 1.0 holds the camera still on the full width.
- The subtitles in `src/lib.rs` follow the lines of the stand-in transcript in `record-demo.ts`: keep them in step.
- Video can't go into `include_media_dir!` (it only takes fonts, images, audio, subtitles and Lottie),
  so `main.rs` reads `clips/` at run time with `MediaDirectory` and combines it with the embedded fonts.
  A scene plays a clip with `Clip::new("1-talk.mp4", 1.0..17.5).speed(1.3)` and draws
  `clip.image(&frame, ctx)` with `<image href={image.href()} …/>`.
- The fonts are static Manrope instances (500, 700, 800) cut from the variable font (`media-OFL.txt`) and
  IBM Plex Mono for REC and the timecode (`media-OFL-IBMPlex.txt`), all under the SIL Open Font License.
- The project uses the CPU renderer (`--backend cpu`): this machine has no GPU.
- Linux link fix: fframes downloads a prebuilt FFmpeg built against x264 ABI 163 (`x264_encoder_open_163`),
  while current Debian ships ABI 164, so linking fails. `setup-linux.sh` installs Debian's `libx264-163`
  next to it and `.cargo/config.toml` puts `/usr/local/lib/x264-163` (a `libx264.so` pointing at it) first
  on the linker path.
- `Cargo.toml` pins fframes to a git commit: the `=1.4.1` that `cargo fframes new` writes is not on crates.io.
- On 2 cores: the first `cargo build --release` takes about 7 minutes, a render about 6 minutes (the film grade
  is an SVG filter over every frame).
