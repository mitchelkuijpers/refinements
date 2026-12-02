//! A one-minute demo of Refinements: a title card, five screen recordings with captions, an
//! end card. No sound.
//!
//! The clips come from `pnpm record:demo` (scripts/record-demo.ts) and are played with
//! [`Clip`]: a range of seconds of a file in `clips/`, at a speed, drawn with `<image>`.
//! Each scene shows its clip on a card, zooms in on the part worth reading and puts a
//! caption under it.
use fframes::{
    AnimateRuntimeInput, AudioMap, Clip, Color, Duration, FFramesContext, FontQuery, Frame,
    Scene, Scenes, Svgr, Video,
    animation::{AnimationRuntime, Easing},
    include_media_dir,
};
use std::sync::LazyLock;

// The fonts of `media/`, embedded in the binary. The clips are read at run time (main.rs).
include_media_dir!(pub struct RefinementsDemoMedia, "media");

pub const WIDTH: usize = 1920;
pub const HEIGHT: usize = 1080;

// The app's palette (src/theme.css).
const PETROL: &str = "#002937";
const PETROL_LIGHT: &str = "#0b3a48";
const GREEN: &str = "#1ad778";
const GREEN_DARK: &str = "#00ae69";
const WHITE: &str = "#ffffff";
const MIST: &str = "#9fb9bf";
const FONT: &str = "Manrope";

// Where the clip is drawn: 80% of the frame, leaving room for the caption under it.
const CARD_X: f32 = 192.0;
const CARD_Y: f32 = 36.0;
const CARD_W: f32 = 1536.0;
const CARD_H: f32 = 864.0;

static EASE: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(0.6, &Easing::EaseOut));
static QUICK: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(0.3, &Easing::EaseOut));
static ZOOM: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(1.2, &Easing::EaseInOut));
static SPRING: LazyLock<AnimationRuntime> = LazyLock::new(|| {
    AnimationRuntime::new(2.0, &Easing::Spring { mass: 1.0, stiffness: 160.0, damping: 18.0 })
});

fn run(frame: &Frame, start: f32, from: f32, to: f32, runtime: &'static AnimationRuntime) -> f32 {
    frame.animate_runtime(AnimateRuntimeInput { on_second: start, from, to, animation_runtime: runtime })
}

/// 0 → 1 from `start` (seconds into the scene).
fn ramp(frame: &Frame, start: f32) -> f32 {
    run(frame, start, 0.0, 1.0, &EASE)
}

/// Visible from `start` until `end`: a quick fade in and out.
fn window(frame: &Frame, start: f32, end: f32) -> f32 {
    run(frame, start, 0.0, 1.0, &QUICK) * run(frame, end - 0.3, 1.0, 0.0, &QUICK)
}

/// Largest size up to `preferred` at which `text` fits `max_width`.
fn fit_size<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, text: &'a str, weight: u16, preferred: usize, max_width: usize) -> usize {
    let mut size = preferred;
    loop {
        let font = FontQuery { family: FONT, size, weight, ..Default::default() };
        match frame.text_width(ctx, font, text) {
            Some(width) if width > max_width && size > 24 => size -= 2,
            _ => return size,
        }
    }
}

/// A gentle zoom on a point of the clip (in the clip's 1920x1080 pixels).
#[derive(Debug, Clone, Copy)]
struct Zoom {
    from: f32,
    to: f32,
    scale: f32,
    x: f32,
    y: f32,
}

#[derive(Debug)]
struct ClipScene<'a> {
    clip: Clip<'a>,
    /// (second in the scene, text): each caption stays until the next one.
    captions: Vec<(f32, &'a str)>,
    zooms: Vec<Zoom>,
    /// A small label above the caption: the step of the session.
    step: &'a str,
}

impl ClipScene<'_> {
    fn seconds(&self) -> f32 {
        self.clip.seconds() as f32
    }

    /// The transform of the clip on the card: scale around the zoom point, kept inside the card.
    fn camera(&self, frame: &Frame) -> String {
        let (mut scale, mut x, mut y) = (1.0_f32, WIDTH as f32 / 2.0, HEIGHT as f32 / 2.0);
        for zoom in &self.zooms {
            let p = run(frame, zoom.from, 0.0, 1.0, &ZOOM) * run(frame, zoom.to, 1.0, 0.0, &ZOOM);
            if p > 0.0 {
                scale = 1.0 + (zoom.scale - 1.0) * p;
                x += (zoom.x - x) * p;
                y += (zoom.y - y) * p;
            }
        }
        // A slow push-in on top, so nothing is ever completely still.
        scale *= 1.0 + 0.03 * (frame.seconds() / self.seconds()).min(1.0);
        let k = CARD_W / WIDTH as f32;
        let (w, h) = (CARD_W * scale, CARD_H * scale);
        let tx = (CARD_X + CARD_W / 2.0 - x * k * scale).clamp(CARD_X + CARD_W - w, CARD_X);
        let ty = (CARD_Y + CARD_H / 2.0 - y * k * scale).clamp(CARD_Y + CARD_H - h, CARD_Y);
        format!("translate({tx} {ty}) scale({})", k * scale)
    }
}

impl Scene for ClipScene<'_> {
    fn duration(&self) -> Duration<'_> {
        self.clip.duration()
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let end = self.seconds();
        let shown = ramp(&frame, 0.0) * run(&frame, end - 0.35, 1.0, 0.0, &QUICK);
        let rise = run(&frame, 0.0, 40.0, 0.0, &SPRING);
        let picture = self.clip.image(&frame, ctx).map(|image| {
            fframes::svgr!(<image href={image.href()} x="0" y="0" width={WIDTH} height={HEIGHT} preserveAspectRatio="none" />)
        });

        let mut captions = Vec::new();
        for (i, &(start, text)) in self.captions.iter().enumerate() {
            let until = self.captions.get(i + 1).map_or(end + 1.0, |next| next.0);
            let opacity = window(&frame, start, until);
            if opacity <= 0.0 {
                continue;
            }
            let size = fit_size(&mut frame, ctx, text, 800, 58, 1480);
            let slide = run(&frame, start, 24.0, 0.0, &EASE);
            captions.push(fframes::svgr!(
                <text x="960" y={1010.0 + slide} text-anchor="middle" font-family={FONT} font-weight="800" font-size={size} fill={WHITE} opacity={opacity}>{text}</text>
            ));
        }

        fframes::svgr!(<g opacity={shown}>
            <defs>
                <clipPath id="card"><rect x={CARD_X} y={CARD_Y + rise} width={CARD_W} height={CARD_H} rx="22" /></clipPath>
            </defs>
            <rect x={CARD_X - 6.0} y={CARD_Y + rise - 6.0} width={CARD_W + 12.0} height={CARD_H + 12.0} rx="27" fill={PETROL_LIGHT} stroke={GREEN_DARK} stroke-opacity="0.45" stroke-width="2" />
            <g clip-path="url(#card)">
                <rect x={CARD_X} y={CARD_Y + rise} width={CARD_W} height={CARD_H} fill={WHITE} />
                <g transform={format!("translate(0 {rise})")}>
                    <g transform={self.camera(&frame)}>{picture}</g>
                </g>
            </g>
            <text x="960" y="944" text-anchor="middle" font-family={FONT} font-weight="700" font-size="22" letter-spacing="5" fill={GREEN}>{self.step}</text>
            {captions}
        </g>)
    }
}

/// The opening and closing cards: a big line, a small line and a footnote.
#[derive(Debug)]
struct Card<'a> {
    seconds: f32,
    kicker: &'a str,
    title: &'a str,
    lines: Vec<&'a str>,
    footnote: &'a str,
}

impl Scene for Card<'_> {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds)
    }

    fn render_frame<'a>(&'a self, frame: Frame, _ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let out = run(&frame, self.seconds - 0.4, 1.0, 0.0, &QUICK);
        let title_rise = run(&frame, 0.1, 60.0, 0.0, &SPRING);
        let lines: Vec<Svgr> = self
            .lines
            .iter()
            .enumerate()
            .map(|(i, line)| {
                let start = 0.7 + i as f32 * 0.45;
                fframes::svgr!(<text x="960" y={640 + i * 70} text-anchor="middle" font-family={FONT} font-weight="700" font-size="48" fill={WHITE}
                    opacity={ramp(&frame, start)} transform={format!("translate(0 {})", run(&frame, start, 24.0, 0.0, &EASE))}>{*line}</text>)
            })
            .collect();
        let glow = 0.5 + 0.1 * (frame.seconds() * 1.5).sin();
        fframes::svgr!(<g opacity={out}>
            <defs>
                <radialGradient id="glow" cx="50%" cy="45%" r="55%">
                    <stop offset="0%" stop-color={GREEN_DARK} stop-opacity={glow * 0.55} />
                    <stop offset="100%" stop-color={PETROL} stop-opacity="0" />
                </radialGradient>
            </defs>
            <rect width="1920" height="1080" fill="url(#glow)" />
            <text x="960" y="330" text-anchor="middle" font-family={FONT} font-weight="700" font-size="28" letter-spacing="8" fill={GREEN} opacity={ramp(&frame, 0.0)}>{self.kicker}</text>
            <text x="960" y={490.0 + title_rise} text-anchor="middle" font-family={FONT} font-weight="800" font-size="168" letter-spacing="-5" fill={WHITE} opacity={ramp(&frame, 0.1)}>{self.title}</text>
            <rect x="900" y={530.0 + title_rise} width={120.0 * ramp(&frame, 0.4)} height="8" rx="4" fill={GREEN} />
            {lines}
            <text x="960" y="1000" text-anchor="middle" font-family={FONT} font-weight="500" font-size="26" fill={MIST} opacity={ramp(&frame, 1.8)}>{self.footnote}</text>
        </g>)
    }
}

pub struct RefinementsDemoVideo<'a> {
    pub media: &'a RefinementsDemoMedia,
    intro: Card<'a>,
    scenes: Vec<ClipScene<'a>>,
    outro: Card<'a>,
}

impl<'a> RefinementsDemoVideo<'a> {
    pub fn new(media: &'a RefinementsDemoMedia, title: &'a str) -> Self {
        let zoom = |from, to, scale, x, y| Zoom { from, to, scale, x, y };
        Self {
            media,
            intro: Card {
                seconds: 4.5,
                kicker: "AVISI PRESENTS",
                title,
                lines: vec!["Ticket refinement,", "but somebody actually read the code."],
                footnote: "A silent film. Like most stand-ups.",
            },
            scenes: vec![
                ClipScene {
                    clip: Clip::new("1-talk.mp4", 1.0..16.9).speed(1.3),
                    step: "1 · TALK",
                    captions: vec![
                        (0.0, "Three developers. Four opinions."),
                        (4.0, "Hit record and argue like you always do."),
                        (8.0, "It even writes down who started it."),
                    ],
                    zooms: vec![zoom(6.6, 13.0, 1.6, 1530.0, 720.0)],
                },
                ClipScene {
                    clip: Clip::new("2-grill.mp4", 0.6..15.2).speed(1.25),
                    step: "2 · GET GRILLED",
                    captions: vec![
                        (0.0, "“Grill us.” Famous last words."),
                        (3.4, "Claude asks what nobody asked at planning poker."),
                        (8.6, "Claude has read the code. Have you?"),
                    ],
                    zooms: vec![zoom(3.6, 7.4, 1.45, 960.0, 760.0), zoom(9.0, 13.0, 1.18, 1000.0, 400.0)],
                },
                ClipScene {
                    clip: Clip::new("3-answer.mp4", 0.6..16.6).speed(1.4),
                    step: "3 · ANSWER OUT LOUD",
                    captions: vec![
                        (0.0, "Answer out loud. Disagree out loud."),
                        (7.4, "Democracy, but with a transcript."),
                    ],
                    zooms: vec![zoom(7.6, 13.0, 1.7, 500.0, 850.0)],
                },
                ClipScene {
                    clip: Clip::new("3-answer.mp4", 16.6..24.0).speed(1.6),
                    step: "ROUND TWO",
                    captions: vec![(0.0, "Round two. Claude is not done with you.")],
                    zooms: vec![],
                },
                ClipScene {
                    clip: Clip::new("4-end.mp4", 0.3..9.5).speed(1.2),
                    step: "4 · WRAP UP",
                    captions: vec![
                        (0.0, "Nobody leaves until the acceptance criteria are clear."),
                        (3.8, "…or until five o’clock. Write it anyway."),
                    ],
                    zooms: vec![zoom(0.4, 3.6, 1.4, 960.0, 700.0)],
                },
                ClipScene {
                    clip: Clip::new("5-publish.mp4", 0.3..8.0).speed(1.1),
                    step: "5 · PUBLISH",
                    captions: vec![
                        (0.0, "One click. Straight into GitLab."),
                        (3.6, "Ticket refined. Sanne still thinks she was right."),
                    ],
                    zooms: vec![zoom(3.4, 9.0, 1.5, 960.0, 560.0)],
                },
            ],
            outro: Card {
                seconds: 5.0,
                kicker: "TALK · GET GRILLED · PUBLISH",
                title,
                lines: vec!["Better tickets. Shorter arguments.", "Well, better tickets."],
                footnote: "Sanne, Joris and Priya are fictional. The arguing is not.",
            },
        }
    }
}

impl std::fmt::Debug for RefinementsDemoVideo<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RefinementsDemoVideo").finish()
    }
}

impl Video for RefinementsDemoVideo<'_> {
    const FPS: usize = 30;
    const WIDTH: usize = WIDTH;
    const HEIGHT: usize = HEIGHT;
    const BACKGROUND_COLOR: Color = Color::BLACK;

    fn duration(&self) -> Duration<'_> {
        Duration::Auto
    }

    fn audio(&self) -> AudioMap<'_> {
        AudioMap::none()
    }

    fn define_scenes(&self) -> Scenes<'_> {
        let mut scenes: Vec<&dyn Scene> = vec![&self.intro];
        scenes.extend(self.scenes.iter().map(|scene| scene as &dyn Scene));
        scenes.push(&self.outro);
        Scenes::from(scenes)
    }

    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        fframes::svgr!(
            <svg xmlns="http://www.w3.org/2000/svg" width={WIDTH} height={HEIGHT} viewBox="0 0 1920 1080">
                <rect width="1920" height="1080" fill={PETROL} />
                {ctx.render_scenes(&frame)}
            </svg>
        )
    }
}
