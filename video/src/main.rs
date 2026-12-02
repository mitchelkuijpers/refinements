#[cfg(all(
    not(test),
    feature = "dynamic-linking",
    any(target_os = "macos", target_os = "linux"), not(target_feature = "crt-static"),
))]
use fframes_dylib as _;
use fframes::{CombinedMediaProvider, EncoderOptions, MediaDirectory, MediaProvider, RenderOptions, StaticMediaProvider, cli};
use refinements_demo::{RefinementsDemoMedia, RefinementsDemoVideo, Recording};
use fframes::cli::clap; // the derive below expands to `clap::...`
use std::process::ExitCode;

/// Flags of this video next to the standard ones of `fframes::cli` (render, frame, strip,
/// inspect, audio, ...). Run `cargo run --release -- --help`.
#[derive(Debug, clap::Args)]
struct VideoArgs {
    #[arg(long, default_value = "Refinements", global = true)]
    title: String,
}

fn main() -> ExitCode {
    let args = cli::parse::<VideoArgs>();
    let media = RefinementsDemoMedia::prepare().expect("media");
    // Video files can't be embedded with `include_media_dir!`: they are read at run time from
    // clips/, which `pnpm record:demo` fills.
    let clips_folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("clips");
    let clips_dir = MediaDirectory::read_folder(&clips_folder)
        .expect("video/clips is missing: run `pnpm record:demo` in the repository first");
    let clips = clips_dir.process_media_source().expect("clips");
    let all_media = CombinedMediaProvider::from([&media as &dyn MediaProvider, &clips as &dyn MediaProvider]);
    // The lengths of the clips and the seconds of the moments the video cuts and zooms on.
    let marks = std::fs::read_to_string(clips_folder.join("marks.json"))
        .expect("video/clips/marks.json is missing: run `pnpm record:demo` in the repository first");
    let recording = Recording::from_json(&marks).expect("video/clips/marks.json");
    let title = args.app.title.clone();
    let video = RefinementsDemoVideo::new(&media, &title, &recording);

    cli::new(
        &video,
        RenderOptions {
            media: Some(&all_media),
            video_encoder_options: EncoderOptions {
                preferred_encoder: Some("libx264"),
                codec_params: Some(&[("crf", "20"), ("preset", "medium"), ("tune", "animation")]),
                ..Default::default()
            },
            ..Default::default()
        },
    )
        .args(args)
        .run()
}
