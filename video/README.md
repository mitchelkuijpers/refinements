# Demo video

A silent demo of Refinements (about 2:15), made with [fframes](https://github.com/dmtrkovalenko/fframes) and
shot as a mockumentary, one beat at a time: Jerome's one-line ticket, the route from `ready-for-refinement`
to `ready-for-development`, and the steps Talk, Grill and Ticket drawn as schematics of the app (the issue as
grey lines, labelled areas in mono caps, only the important text readable). It ends with the real app on a
3D wall and an end card.

```sh
video/setup-linux.sh                   # once, on Debian/Ubuntu: build tools, Rust, x264 ABI 163 (see below)
pnpm record:demo                       # in the repository root: the screenshots of the 3D wall in media/wall/ (about 1 minute)
cd video
cargo run --release -- render          # refinements-mockumentary-v2.mp4, about 6 minutes on 2 cores
cargo run --release -- frame Talk@20s,Wall@2.5s   # stills in frames/ (scene@second or seconds)
cargo run --release -- timeline        # the scenes and their lengths
```

- One beat at a time: a heading is its own beat, big and centred over the blurred, dimmed schematic. A name tag
  shows alone the first time someone speaks, and only then the subtitles. `Shot::new` in `src/lib.rs` panics
  when two beats of a shot overlap.
- REC, the step and the timecode sit in the top letterbox bar. The timecode jumps between steps and while
  Marcél "explains it real quick" (a hard cut with two black frames).
- The label is the main character: `ready-for-refinement` is amber, `ready-for-development` green with a glow.
- The cast is fictional, spellings included: Michel, Eric and Marcél argue, Jerome wrote the ticket.
- `src/wall.rs` renders "The real thing" with `fframes::three_d` (cargo feature `3d`) on the CPU: the five
  screenshots of `media/wall/` lie on the floor as unlit planes, the camera glides along them in the order of
  the flow, and each one lights up green (a glowing frame and bloom) when the camera reaches it. About 0.25 s
  per frame on 2 cores, so the 5 seconds of the wall add less than a minute to a render.
- `../scripts/record-demo.ts` runs the app in demo mode (fake GitLab, scripted Claude, a stand-in Biscotti that
  "hears" Michel, Eric and Marcél) on `billing-api#7` "Invoice in English" and takes 1920×1080 screenshots at
  100% zoom in dark mode of talk, grill wait, question, ticket and done.
- The fonts are static Manrope instances (500, 700, 800) cut from the variable font (`media-OFL.txt`) and
  IBM Plex Mono (`media-OFL-IBMPlex.txt`), all under the SIL Open Font License.
- Linux link fix: fframes downloads a prebuilt FFmpeg built against x264 ABI 163 (`x264_encoder_open_163`),
  while current Debian ships ABI 164, so linking fails. `setup-linux.sh` installs Debian's `libx264-163`
  next to it and `.cargo/config.toml` puts `/usr/local/lib/x264-163` (a `libx264.so` pointing at it) first
  on the linker path.
- `Cargo.toml` pins fframes to a git commit: the `=1.4.1` that `cargo fframes new` writes is not on crates.io.
