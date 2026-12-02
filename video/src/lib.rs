//! A silent demo of Refinements, shot as a mockumentary: a title card, the app filmed "on the
//! wall" between black letterbox bars (REC, a running timecode, a film grade, name tags and
//! subtitles of what Michel, Eric and Marcél said), and an end card.
//!
//! The clips and `clips/marks.json` come from `pnpm record:demo` (scripts/record-demo.ts). The
//! marks are the seconds (and boxes on screen) of the moments that matter in each clip, so every
//! cut, zoom, caption and subtitle here is placed relative to a mark instead of a fixed second,
//! and every cut is kept inside the length of its file.
use fframes::{
    AnimateRuntimeInput, AudioMap, Clip, Color, Duration, FFramesContext, FontQuery, Frame,
    Scene, Scenes, Svgr, Video,
    animation::{AnimationRuntime, Easing},
    include_media_dir,
};
use std::collections::HashMap;
use std::sync::LazyLock;

// The fonts of `media/`, embedded in the binary. The clips are read at run time (main.rs).
include_media_dir!(pub struct RefinementsDemoMedia, "media");

pub const WIDTH: usize = 1920;
pub const HEIGHT: usize = 1080;
const FPS: usize = 30;

// The app's palette (src/theme.css).
const PETROL: &str = "#002937";
const GREEN: &str = "#1ad778";
const GREEN_DARK: &str = "#00ae69";
const WHITE: &str = "#ffffff";
const MIST: &str = "#9fb9bf";
const YELLOW: &str = "#ffe066";
const REC_RED: &str = "#ff3b3b";
const FONT: &str = "Manrope";
const MONO: &str = "IBM Plex Mono";

/// The letterbox: the picture is shown between `BAR` and `HEIGHT - BAR`.
const BAR: f32 = 96.0;
const VIEW_TOP: f32 = BAR;
const VIEW_BOTTOM: f32 = HEIGHT as f32 - BAR;
const VIEW_H: f32 = VIEW_BOTTOM - VIEW_TOP;
const VIEW_W: f32 = WIDTH as f32;

/// What the camera's timecode reads at the first frame of the first shot: 00:14:03:00.
const TIMECODE_START: f32 = 14.0 * 60.0 + 3.0;
/// How far the timecode jumps while Marcél "explains it real quick".
const MARCEL_EXPLAINS: f32 = 41.0 * 60.0 + 17.0;

static EASE: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(0.6, &Easing::EaseOut));
static QUICK: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(0.25, &Easing::EaseOut));
static ZOOM: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(1.1, &Easing::EaseInOut));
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
    if frame.seconds() < start || frame.seconds() > end {
        return 0.0;
    }
    run(frame, start, 0.0, 1.0, &QUICK) * run(frame, end - 0.25, 1.0, 0.0, &QUICK)
}

fn text_width<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, family: &'a str, weight: u16, size: usize, text: &'a str) -> f32 {
    let font = FontQuery { family, size, weight, ..Default::default() };
    frame.text_width(ctx, font, text).unwrap_or(text.chars().count() * size / 2) as f32
}

/// Largest size up to `preferred` at which `text` fits `max_width`.
fn fit_size<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, text: &'a str, weight: u16, preferred: usize, max_width: f32) -> usize {
    let mut size = preferred;
    while size > 24 && text_width(frame, ctx, FONT, weight, size, text) > max_width {
        size -= 2;
    }
    size
}

// ---------------------------------------------------------------------------------------------
// The marks of the recording

/// A box on screen, in the clip's 1920x1080 pixels.
#[derive(Debug, Clone, Copy)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// `clips/marks.json`: per clip, its length and its marks (second, box).
#[derive(Debug, Default)]
pub struct Recording {
    clips: HashMap<String, (f64, HashMap<String, (f64, Option<Rect>)>)>,
}

impl Recording {
    pub fn from_json(text: &str) -> Result<Self, String> {
        let value: serde_json::Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let mut clips = HashMap::new();
        for (name, clip) in value.as_object().ok_or("marks.json is not an object")? {
            let duration = clip["duration"].as_f64().ok_or(format!("{name} has no duration"))?;
            let mut marks = HashMap::new();
            for (label, mark) in clip["marks"].as_object().into_iter().flatten() {
                let at = mark["at"].as_f64().ok_or(format!("{name}/{label} has no second"))?;
                let rect = mark.get("box").and_then(|b| {
                    Some(Rect {
                        x: b["x"].as_f64()? as f32,
                        y: b["y"].as_f64()? as f32,
                        w: b["width"].as_f64()? as f32,
                        h: b["height"].as_f64()? as f32,
                    })
                });
                marks.insert(label.clone(), (at, rect.filter(|r| r.w > 0.0 && r.h > 0.0)));
            }
            clips.insert(name.clone(), (duration, marks));
        }
        Ok(Self { clips })
    }

    fn clip(&self, clip: &str) -> &(f64, HashMap<String, (f64, Option<Rect>)>) {
        self.clips
            .get(clip)
            .unwrap_or_else(|| panic!("{clip} is not in clips/marks.json: run `pnpm record:demo` again"))
    }

    fn duration(&self, clip: &str) -> f64 {
        self.clip(clip).0
    }

    fn mark(&self, clip: &str, mark: &str) -> (f64, Option<Rect>) {
        *self
            .clip(clip)
            .1
            .get(mark)
            .unwrap_or_else(|| panic!("{clip} has no mark “{mark}”: run `pnpm record:demo` again"))
    }

    fn at(&self, clip: &str, mark: &str) -> f64 {
        self.mark(clip, mark).0
    }
}

/// A part of a clip, from one second to another at a speed, kept inside the file. Turns the
/// marks of the clip into seconds of the scene that plays it.
struct Cut<'r> {
    rec: &'r Recording,
    name: &'static str,
    start: f64,
    end: f64,
    speed: f32,
}

impl<'r> Cut<'r> {
    /// From `from` until `to` (seconds of the clip, usually a mark plus or minus a bit).
    fn new(rec: &'r Recording, name: &'static str, from: f64, to: f64, speed: f32) -> Self {
        // The last frame or two of a recording can be missing: stay a little inside the file.
        let last = (rec.duration(name) - 0.1).max(0.0);
        let start = from.clamp(0.0, (last - 0.5).max(0.0));
        let end = to.min(last).max(start + 0.5).min(last.max(start + 0.1));
        Self { rec, name, start, end, speed }
    }

    fn between(rec: &'r Recording, name: &'static str, from: (&str, f64), to: (&str, f64), speed: f32) -> Self {
        Self::new(rec, name, rec.at(name, from.0) + from.1, rec.at(name, to.0) + to.1, speed)
    }

    /// The second of the scene that shows `seconds` of the clip.
    fn scene(&self, seconds: f64) -> f32 {
        ((seconds - self.start) / f64::from(self.speed)) as f32
    }

    /// The second of the scene of a mark.
    fn m(&self, mark: &str) -> f32 {
        self.scene(self.rec.at(self.name, mark))
    }

    fn rect(&self, mark: &str) -> Rect {
        self.rec
            .mark(self.name, mark)
            .1
            .unwrap_or_else(|| panic!("{} mark “{mark}” has no box: run `pnpm record:demo` again", self.name))
    }

    fn clip(&self) -> Clip<'static> {
        let file: &'static str = Box::leak(format!("{}.mp4", self.name).into_boxed_str());
        Clip::new(file, self.start..self.end).speed(self.speed)
    }
}

// ---------------------------------------------------------------------------------------------
// The cast

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Who {
    Michel,
    Eric,
    Marcel,
}

impl Who {
    fn tag(self) -> &'static str {
        match self {
            Who::Michel => "MICHEL",
            Who::Eric => "ERIC",
            Who::Marcel => "MARCÉL",
        }
    }

    fn said(self) -> &'static str {
        match self {
            Who::Michel => "Michel:",
            Who::Eric => "Eric:",
            Who::Marcel => "Marcél:",
        }
    }

    fn role(self) -> &'static str {
        match self {
            Who::Michel => "Developer · oldest in the room · already asked Claude",
            Who::Eric => "Developer · would rather refine the PSV stadium into a parking lot",
            Who::Marcel => "Developer · hasn’t read the ticket · will explain it anyway",
        }
    }
}

// ---------------------------------------------------------------------------------------------
// A shot of the app

/// Moves the camera onto `rect` (fitted into the picture, at most `max` times) from `from`
/// until `to`.
#[derive(Debug, Clone, Copy)]
struct Zoom {
    from: f32,
    to: f32,
    rect: Rect,
    max: f32,
}

#[derive(Debug)]
struct Shot {
    clip: Clip<'static>,
    /// The step of the session, in the top bar.
    step: &'static str,
    /// (second, text) in the bottom bar: each stays until the next one.
    captions: Vec<(f32, &'static str)>,
    /// (second, who, what): each stays until the next one, at most 2.8 s.
    subtitles: Vec<(f32, Who, &'static str)>,
    /// (second, who): the name tag the first time someone speaks.
    tags: Vec<(f32, Who)>,
    zooms: Vec<Zoom>,
    /// The timecode at the first frame. Set by [`RefinementsDemoVideo::new`].
    timecode: f32,
    /// Marcél explained something just before this shot: the timecode jumps.
    jump: bool,
    /// Fade in from the title card instead of a hard cut.
    fade_in: bool,
}

impl Shot {
    fn new(cut: &Cut, step: &'static str) -> Self {
        Self {
            clip: cut.clip(),
            step,
            captions: Vec::new(),
            subtitles: Vec::new(),
            tags: Vec::new(),
            zooms: Vec::new(),
            timecode: 0.0,
            jump: false,
            fade_in: false,
        }
    }

    fn seconds(&self) -> f32 {
        self.clip.frames(FPS) as f32 / FPS as f32
    }

    /// The transform of the clip: zooms, a slow push-in and a hand-held wobble, kept inside the
    /// clip so the picture never shows an edge.
    fn camera(&self, frame: &Frame) -> String {
        let (mut scale, mut x, mut y) = (1.0_f32, VIEW_W / 2.0, HEIGHT as f32 / 2.0);
        // A zoom of at most 1 shows the whole width: the camera holds still for it.
        let mut steady = 0.0_f32;
        for zoom in &self.zooms {
            let p = run(frame, zoom.from, 0.0, 1.0, &ZOOM) * run(frame, zoom.to, 1.0, 0.0, &ZOOM);
            if p > 0.0 && zoom.max <= 1.0 {
                steady = steady.max(p);
            }
            if p > 0.0 {
                let r = zoom.rect;
                let fit = (VIEW_W / (r.w * 1.1)).min(VIEW_H / (r.h * 1.1)).clamp(1.0, zoom.max);
                scale += (fit - scale) * p;
                x += (r.x + r.w / 2.0 - x) * p;
                y += (r.y + r.h / 2.0 - y) * p;
            }
        }
        let t = frame.seconds() + self.timecode;
        let hand = 1.0 - steady;
        scale *= 1.0 + hand * (0.035 + 0.025 * (frame.seconds() / self.seconds()).min(1.0));
        let wobble_x = hand * (5.0 * (t * 0.63).sin() + 2.0 * (t * 1.7 + 1.0).sin());
        let wobble_y = hand * (4.0 * (t * 0.81 + 2.0).sin() + 1.5 * (t * 2.1).sin());
        let tx = (VIEW_W / 2.0 - x * scale + wobble_x).clamp(VIEW_W - WIDTH as f32 * scale, 0.0);
        let ty = (VIEW_TOP + VIEW_H / 2.0 - y * scale + wobble_y).clamp(VIEW_BOTTOM - HEIGHT as f32 * scale, VIEW_TOP);
        format!("translate({tx} {ty}) scale({scale})")
    }

    fn timecode(&self, frame: &Frame) -> String {
        let total = self.timecode + frame.seconds();
        let whole = total.floor() as u32;
        let frames = ((total - total.floor()) * FPS as f32) as u32;
        format!("{:02}:{:02}:{:02}:{:02}", whole / 3600, whole / 60 % 60, whole % 60, frames)
    }

    fn name_tag<'a>(&'a self, frame: &mut Frame, ctx: &FFramesContext<'a, '_>) -> Option<Svgr<'a>> {
        let end = self.seconds();
        let (i, &(start, who)) = self.tags.iter().enumerate().find(|(i, (start, _))| {
            let until = self.tags.get(i + 1).map_or(start + 3.6, |next| next.0.min(start + 3.6));
            frame.seconds() >= *start && frame.seconds() < until.min(end)
        })?;
        let until = self.tags.get(i + 1).map_or(start + 3.6, |next| next.0.min(start + 3.6)).min(end + 1.0);
        let out = run(frame, until - 0.3, 1.0, 0.0, &QUICK);
        let name_w = text_width(frame, ctx, FONT, 800, 46, who.tag()) * 1.03 + 48.0;
        let role_w = text_width(frame, ctx, FONT, 700, 28, who.role()) * 1.03 + 48.0;
        let wipe = run(frame, start, 0.0, 1.0, &QUICK);
        let wipe_role = run(frame, start + 0.15, 0.0, 1.0, &QUICK);
        let (x, y) = (80.0, 694.0);
        let id = format!("tag-{i}");
        let id_role = format!("tag-role-{i}");
        Some(fframes::svgr!(<g opacity={out}>
            <defs>
                <clipPath id={id.clone()}><rect x={x} y={y} width={name_w * wipe} height="74" /></clipPath>
                <clipPath id={id_role.clone()}><rect x={x} y={y + 76.0} width={role_w * wipe_role} height="54" /></clipPath>
            </defs>
            <g clip-path={format!("url(#{id})")}>
                <rect x={x} y={y} width={name_w} height="74" fill={GREEN} />
                <text x={x + 22.0} y={y + 55.0} font-family={FONT} font-weight="800" font-size="46" fill={PETROL}>{who.tag()}</text>
            </g>
            <g clip-path={format!("url(#{id_role})")}>
                <rect x={x} y={y + 76.0} width={role_w} height="54" fill={WHITE} />
                <text x={x + 22.0} y={y + 113.0} font-family={FONT} font-weight="700" font-size="28" fill="#111111">{who.role()}</text>
            </g>
        </g>))
    }

    fn subtitle<'a>(&'a self, frame: &mut Frame, ctx: &FFramesContext<'a, '_>) -> Option<Svgr<'a>> {
        let end = self.seconds() + 1.0;
        let now = frame.seconds();
        let (i, &(start, who, line)) = self.subtitles.iter().enumerate().find(|(i, (start, _, _))| {
            let until = self.subtitles.get(i + 1).map_or(end, |next| next.0).min(start + 2.8).max(start + 0.5);
            now >= *start && now < until
        })?;
        let until = self.subtitles.get(i + 1).map_or(end, |next| next.0).min(start + 2.8).max(start + 0.5);
        let opacity = window(frame, start, until);
        let name_w = text_width(frame, ctx, FONT, 800, 46, who.said()) + 14.0;
        let mut size = 46;
        while size > 28 && name_w * size as f32 / 46.0 + text_width(frame, ctx, FONT, 700, size, line) > 1720.0 {
            size -= 2;
        }
        let name_w = name_w * size as f32 / 46.0;
        let line_w = text_width(frame, ctx, FONT, 700, size, line);
        let left = 960.0 - (name_w + line_w) / 2.0;
        let y = 948.0;
        let text = |dx: f32, dy: f32, shadow: bool| {
            let (name_fill, line_fill) = if shadow { ("#000000", "#000000") } else { (YELLOW, WHITE) };
            fframes::svgr!(<g>
                <text x={left + dx} y={y + dy} font-family={FONT} font-weight="800" font-size={size} fill={name_fill}>{who.said()}</text>
                <text x={left + name_w + dx} y={y + dy} font-family={FONT} font-weight="700" font-size={size} fill={line_fill}>{line}</text>
            </g>)
        };
        Some(fframes::svgr!(<g opacity={opacity}>
            <g opacity="0.85" filter="url(#subtitle-shadow)">{text(0.0, 3.0, true)}</g>
            {text(0.0, 0.0, false)}
        </g>))
    }
}

impl Scene for Shot {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds())
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let end = self.seconds();
        let now = frame.seconds();
        let picture = self.clip.image(&frame, ctx).map(|image| {
            fframes::svgr!(<image href={image.href()} x="0" y="0" width={WIDTH} height={HEIGHT} preserveAspectRatio="none" />)
        });
        // A hard cut, except after the title card. After Marcél's explanation: two black frames.
        let shown = if self.fade_in { ramp(&frame, 0.0) } else if self.jump && now < 0.07 { 0.0 } else { 1.0 };

        let mut captions = Vec::new();
        for (i, &(start, text)) in self.captions.iter().enumerate() {
            let until = self.captions.get(i + 1).map_or(end + 1.0, |next| next.0);
            let opacity = window(&frame, start, until);
            if opacity <= 0.0 {
                continue;
            }
            let size = fit_size(&mut frame, ctx, text, 700, 34, 1760.0);
            captions.push(fframes::svgr!(
                <text x="960" y="1046" text-anchor="middle" font-family={FONT} font-weight="700" font-size={size} fill={WHITE} opacity={opacity * 0.92}>{text}</text>
            ));
        }

        let tag = self.name_tag(&mut frame, ctx);
        let subtitle = self.subtitle(&mut frame, ctx);
        let rec_on = (now + self.timecode) % 1.0 < 0.6;
        // The timecode flashes when it has just jumped.
        let flash = if self.jump { 1.0 - ((now - 0.3) / 1.6).clamp(0.0, 1.0) } else { 0.0 };
        let tc_fill = if flash > 0.0 { YELLOW } else { WHITE };
        let tc_size = 26.0 * (1.0 + 0.35 * flash);

        fframes::svgr!(<g>
            <defs>
                <filter id="grade" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
                    <feColorMatrix type="saturate" values="0.82" />
                    <feComponentTransfer>
                        <feFuncR type="linear" slope="1.04" intercept="0.0" />
                        <feFuncG type="linear" slope="0.99" intercept="0.005" />
                        <feFuncB type="linear" slope="0.9" intercept="0.025" />
                    </feComponentTransfer>
                </filter>
                <filter id="subtitle-shadow" x="-5%" y="-50%" width="110%" height="200%">
                    <feGaussianBlur stdDeviation="5" />
                </filter>
                <linearGradient id="top-shade" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#000000" stop-opacity="0.7" />
                    <stop offset="100%" stop-color="#000000" stop-opacity="0" />
                </linearGradient>
                <radialGradient id="vignette" cx="50%" cy="50%" r="70%">
                    <stop offset="55%" stop-color="#000000" stop-opacity="0" />
                    <stop offset="100%" stop-color="#000000" stop-opacity="0.65" />
                </radialGradient>
            </defs>
            <g opacity={shown}>
                <g filter="url(#grade)">
                    <g transform={self.camera(&frame)}>{picture}</g>
                </g>
                <rect x="0" y={VIEW_TOP} width={WIDTH} height={VIEW_H} fill="url(#vignette)" />
                <rect x="0" y={VIEW_TOP} width={WIDTH} height="120" fill="url(#top-shade)" />
                {tag}
                {subtitle}
                <circle cx="80" cy="141" r="9" fill={REC_RED} opacity={if rec_on { 1.0 } else { 0.15 }} />
                <text x="100" y="150" font-family={MONO} font-weight="600" font-size="26" fill={WHITE}>{"REC"}</text>
                <text x="1850" y="150" text-anchor="end" font-family={MONO} font-weight="500" font-size={tc_size} fill={tc_fill} opacity={0.85 + 0.15 * flash}>{self.timecode(&frame)}</text>
            </g>
            <rect x="0" y="0" width={WIDTH} height={BAR} fill="#000000" />
            <rect x="0" y={VIEW_BOTTOM} width={WIDTH} height={BAR} fill="#000000" />
            <text x="960" y="58" text-anchor="middle" font-family={FONT} font-weight="700" font-size="20" letter-spacing="6" fill={GREEN} opacity="0.9">{self.step}</text>
            {captions}
        </g>)
    }
}

// ---------------------------------------------------------------------------------------------
// The title and end cards

/// The opening and closing cards, in the app's style: a big line, small lines and a footnote.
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
            <rect width="1920" height="1080" fill={PETROL} />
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

// ---------------------------------------------------------------------------------------------
// The storyboard

pub struct RefinementsDemoVideo<'a> {
    pub media: &'a RefinementsDemoMedia,
    intro: Card<'a>,
    shots: Vec<Shot>,
    outro: Card<'a>,
}

impl<'a> RefinementsDemoVideo<'a> {
    pub fn new(media: &'a RefinementsDemoMedia, title: &'a str, rec: &Recording) -> Self {
        use Who::{Eric, Marcel, Michel};
        let zoom = |from: f32, to: f32, rect: Rect, max: f32| Zoom { from, to, rect, max };
        let mut shots = Vec::new();

        // 1 · Talk: the argument while Biscotti records, then the transcript.
        let cut = Cut::between(rec, "1-talk", ("start", -0.1), ("stopped", 0.3), 1.0);
        let r = cut.m("recording");
        let mut shot = Shot::new(&cut, "1 · TALK");
        shot.fade_in = true;
        shot.captions = vec![(0.0, "Three developers. Four opinions."), (r + 6.4, "Hit record and argue like you always do.")];
        shot.subtitles = vec![
            (r + 0.3, Eric, "So the question is whether we let people—"),
            (r + 2.9, Michel, "Re-record it, or edit it. I already asked Claude."),
            (r + 5.0, Eric, "I wasn’t finished."),
            (r + 6.1, Michel, "Claude was."),
            (r + 7.3, Marcel, "Nobody reads the ticket."),
            (r + 9.0, Michel, "And when Hex hears “Eric loves PSV”?"),
            (r + 10.8, Eric, "[sighs audibly]"),
            (r + 11.7, Marcel, "Then we keep the original. For the record."),
        ];
        shot.tags = vec![(r + 0.3, Eric), (r + 2.9, Michel), (r + 7.3, Marcel)];
        shots.push(shot);

        let cut = Cut::between(rec, "1-talk", ("transcript", -1.0), ("transcript", 3.4), 1.0);
        let mut shot = Shot::new(&cut, "1 · TALK");
        shot.captions = vec![(0.0, "It even writes down who started it.")];
        shot.zooms = vec![zoom(cut.m("transcript"), 99.0, cut.rect("transcript"), 1.5)];
        shots.push(shot);

        // 2 · Get grilled: Claude reads the code, asks, and Marcél explains. For 41 minutes.
        let cut = Cut::between(rec, "2-grill", ("grill", -0.4), ("q1", -1.0), 2.0);
        let mut shot = Shot::new(&cut, "2 · GET GRILLED");
        shot.captions = vec![(0.0, "“Grill us.” Famous last words.")];
        shots.push(shot);

        let cut = Cut::between(rec, "2-grill", ("q1", -1.0), ("q1", 2.9), 1.0);
        let q1 = cut.m("q1");
        let mut shot = Shot::new(&cut, "2 · GET GRILLED");
        shot.captions = vec![(0.0, "Claude asks what nobody asked at planning poker.")];
        shot.subtitles = vec![(q1 + 0.5, Marcel, "Okay, let me explain this real quick…")];
        shot.zooms = vec![zoom(q1, 99.0, cut.rect("q1"), 1.35)];
        shots.push(shot);

        let cut = Cut::between(rec, "2-grill", ("typing", -0.2), ("panel", 3.0), 1.3);
        let mut shot = Shot::new(&cut, "2 · GET GRILLED");
        shot.jump = true;
        shot.subtitles = vec![(0.3, Eric, "That was forty minutes, Marcél."), (2.3, Michel, "So: support.")];
        shot.captions = vec![(cut.m("panel"), "Claude has read the code. Have you?")];
        // The whole question with its explanation, from when it is on screen.
        shot.zooms = vec![zoom(cut.m("explanation"), 99.0, cut.rect("explanation"), 1.0)];
        shots.push(shot);

        // 3 · Answer out loud.
        let cut = Cut::between(rec, "3-answer", ("question", -0.6), ("stopped", 0.3), 1.0);
        let r = cut.m("recording");
        let mut shot = Shot::new(&cut, "3 · ANSWER OUT LOUD");
        shot.captions = vec![(0.0, "Answer out loud. Disagree out loud.")];
        shot.subtitles = vec![
            (r + 0.3, Michel, "Anyone. Claude agrees with me."),
            (r + 2.2, Eric, "Anyone. Unless they’re from Eindhoven."),
            (r + 4.4, Marcel, "I’m from Eindhoven."),
            (r + 5.7, Eric, "[sighs audibly]"),
            (r + 6.6, Michel, "Anyone may change it. The transcript says who did."),
        ];
        shot.zooms = vec![zoom(cut.m("question"), 99.0, cut.rect("question"), 1.12)];
        shots.push(shot);

        let cut = Cut::between(rec, "3-answer", ("answers", -0.8), ("answers", 3.0), 1.0);
        let mut shot = Shot::new(&cut, "3 · ANSWER OUT LOUD");
        shot.captions = vec![(0.0, "Democracy, but with a transcript.")];
        shot.zooms = vec![zoom(cut.m("answers"), 99.0, cut.rect("answers"), 1.4)];
        shots.push(shot);

        let cut = Cut::between(rec, "3-answer", ("waiting", -0.6), ("round2", 2.0), 1.5);
        let mut shot = Shot::new(&cut, "ROUND TWO");
        shot.captions = vec![(0.0, "Round two. Claude is not done with you.")];
        shot.zooms = vec![zoom(cut.m("round2"), 99.0, cut.rect("round2"), 1.3)];
        shots.push(shot);

        // 4 · Wrap up and write the ticket.
        let cut = Cut::between(rec, "4-end", ("end", -0.6), ("ticket", 2.6), 1.3);
        let mut shot = Shot::new(&cut, "4 · WRAP UP");
        shot.captions = vec![
            (0.0, "Nobody leaves until the acceptance criteria are clear."),
            (cut.m("writing"), "…or until five o’clock. Write it anyway."),
        ];
        shots.push(shot);

        // 5 · Tell Claude what to change.
        let cut = Cut::between(rec, "5-revise", ("scrolled", -0.6), ("changed", 3.0), 1.3);
        let mut shot = Shot::new(&cut, "5 · TELL CLAUDE WHAT TO CHANGE");
        shot.captions = vec![
            (0.0, "Michel tells Claude what to change."),
            (cut.m("changed"), "Claude changes only that. Unlike Michel’s last PR."),
        ];
        shot.subtitles = vec![(cut.m("typing") + 0.3, Michel, "Just the session list, Claude. Nothing else.")];
        shot.zooms = vec![
            zoom(cut.m("typing"), cut.m("changed") - 0.6, cut.rect("typing"), 1.6),
            zoom(cut.m("changed"), 99.0, cut.rect("changed"), 1.35),
        ];
        shots.push(shot);

        // 6 · Publish.
        let cut = Cut::between(rec, "6-publish", ("ready", -0.7), ("done", 3.0), 1.0);
        let mut shot = Shot::new(&cut, "6 · PUBLISH");
        shot.captions = vec![
            (0.0, "One click. Straight into GitLab. No “are you sure?”"),
            (cut.m("done") + 0.4, "Ticket refined. Everybody still thinks they were right."),
        ];
        shots.push(shot);

        let intro = Card {
            seconds: 4.2,
            kicker: "AVISI PRESENTS",
            title,
            lines: vec!["Ticket refinement,", "but somebody actually read the code."],
            footnote: "A silent film. Like most stand-ups.",
        };

        // The camera keeps running between shots, except while Marcél explains.
        let mut at = TIMECODE_START;
        for shot in &mut shots {
            if shot.jump {
                at += MARCEL_EXPLAINS;
            }
            shot.timecode = at;
            at += shot.seconds();
        }

        Self {
            media,
            intro,
            shots,
            outro: Card {
                seconds: 5.0,
                kicker: "TALK · GET GRILLED · TELL CLAUDE · PUBLISH",
                title,
                lines: vec!["Better tickets. Shorter arguments.", "Well, better tickets."],
                footnote: "Michel, Eric and Marcél are fictional. The arguing is not.",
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
    const FPS: usize = FPS;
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
        scenes.extend(self.shots.iter().map(|shot| shot as &dyn Scene));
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
