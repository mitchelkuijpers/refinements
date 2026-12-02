//! A silent demo of Refinements, shot as a mockumentary, one beat at a time: the app drawn as a
//! schematic (the issue as grey lines, labelled areas, only the important text readable), between
//! black letterbox bars with REC, the step and a running timecode in the top bar. Headings are
//! their own beat over the blurred schematic, a name tag shows alone the first time someone
//! speaks, and only then the subtitles. The label `ready-for-refinement` is the main character.
//!
//! At the end, "the real thing": real screenshots of the app on a 3D wall (`wall.rs`).
pub mod wall;

use fframes::{
    AudioMap, Color, Duration, FFramesContext, FontQuery, Frame, Scene, Scenes, Svgr, Video,
    include_media_dir,
};

// The fonts of `media/`, embedded in the binary.
include_media_dir!(pub struct RefinementsDemoMedia, "media");

pub const WIDTH: usize = 1920;
pub const HEIGHT: usize = 1080;
const FPS: usize = 30;

// The app's palette (src/theme.css).
const PETROL: &str = "#002937";
const GREEN: &str = "#1ad778";
const GREEN_DARK: &str = "#00ae69";
const AMBER: &str = "#ffc46b";
const WHITE: &str = "#ffffff";
const MIST: &str = "#9fb9bf";
const YELLOW: &str = "#ffe066";
const REC_RED: &str = "#ff3b3b";
const BAR_FILL: &str = "#0b0b0b";
const FONT: &str = "Manrope";
const MONO: &str = "IBM Plex Mono";

/// The letterbox: the picture is shown between `BAR` and `HEIGHT - BAR`.
const BAR: f32 = 96.0;
const VIEW_H: f32 = HEIGHT as f32 - 2.0 * BAR;

/// How far the timecode jumps while Marcél "explains it real quick".
const MARCEL_EXPLAINS: f32 = 40.0 * 60.0 + 30.0;

// ---------------------------------------------------------------------------------------------
// Timing

fn clamp01(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}

/// 0 → 1 between `start` and `start + seconds`, eased in and out.
fn ease(t: f32, start: f32, seconds: f32) -> f32 {
    let x = clamp01((t - start) / seconds.max(0.001));
    x * x * (3.0 - 2.0 * x)
}

/// 0 → 1 with a small overshoot, for things that pop in.
fn pop(t: f32, start: f32, seconds: f32) -> f32 {
    let x = clamp01((t - start) / seconds);
    let (c1, c3) = (1.70158, 2.70158);
    1.0 + c3 * (x - 1.0).powi(3) + c1 * (x - 1.0).powi(2)
}

/// Visible from `from` until `to` with a fade of `fade` seconds at both ends.
fn window(t: f32, from: f32, to: f32, fade: f32) -> f32 {
    if t < from || t > to {
        return 0.0;
    }
    ease(t, from, fade) * (1.0 - ease(t, to - fade, fade))
}

fn mix(a: f32, b: f32, p: f32) -> f32 {
    a + (b - a) * p
}

// ---------------------------------------------------------------------------------------------
// Drawing

fn text_width<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, weight: u16, size: f32, text: &'static str) -> f32 {
    let font = FontQuery { family: FONT, size: size.round() as usize, weight, ..Default::default() };
    frame.text_width(ctx, font, text).map_or(text.chars().count() as f32 * size * 0.52, |w| w as f32)
}

/// IBM Plex Mono advances 0.6 em per character.
fn mono_width(text: &str, size: f32, spacing: f32) -> f32 {
    text.chars().count() as f32 * (size * 0.6 + spacing)
}

#[allow(clippy::too_many_arguments)]
fn text<'a>(x: f32, y: f32, size: f32, weight: u16, fill: &'static str, opacity: f32, anchor: &'static str, s: impl Into<String>) -> Svgr<'a> {
    let s: String = s.into();
    fframes::svgr!(<text x={x} y={y} font-family={FONT} font-weight={weight} font-size={size} fill={fill} opacity={opacity} text-anchor={anchor}>{s}</text>)
}

#[allow(clippy::too_many_arguments)]
fn mono<'a>(x: f32, y: f32, size: f32, weight: u16, fill: &'static str, opacity: f32, spacing: f32, anchor: &'static str, s: impl Into<String>) -> Svgr<'a> {
    let s: String = s.into();
    fframes::svgr!(<text x={x} y={y} font-family={MONO} font-weight={weight} font-size={size} letter-spacing={spacing} fill={fill} opacity={opacity} text-anchor={anchor}>{s}</text>)
}

/// A labelled area of the schematic in mono caps, e.g. "THE ISSUE".
fn area<'a>(x: f32, y: f32, label: &'static str, opacity: f32) -> Svgr<'a> {
    mono(x, y, 20.0, 600, WHITE, 0.45 * opacity, 3.0, "start", label)
}

/// A grey line standing for text nobody needs to read.
fn grey<'a>(x: f32, y: f32, w: f32, h: f32, opacity: f32) -> Svgr<'a> {
    if w < 0.5 {
        return Svgr::empty();
    }
    fframes::svgr!(<rect x={x} y={y} width={w} height={h} rx={h / 2.0} fill={WHITE} fill-opacity={0.12 * opacity} />)
}

fn panel<'a>(x: f32, y: f32, w: f32, h: f32, opacity: f32) -> Svgr<'a> {
    fframes::svgr!(<rect x={x} y={y} width={w} height={h} rx="24" fill={WHITE} fill-opacity={0.05 * opacity}
        stroke={WHITE} stroke-opacity={0.1 * opacity} stroke-width="1.5" />)
}

/// A check mark centered on (x, y), drawn `p` of the way.
fn check<'a>(x: f32, y: f32, size: f32, color: &'static str, p: f32) -> Svgr<'a> {
    let s = size / 20.0;
    let len = 32.0 * s;
    fframes::svgr!(<path d={format!("M {} {} L {} {} L {} {}", x - 9.0 * s, y, x - 2.5 * s, y + 6.5 * s, x + 10.0 * s, y - 7.0 * s)}
        fill="none" stroke={color} stroke-width={3.6 * s} stroke-linecap="round" stroke-linejoin="round"
        stroke-dasharray={format!("{} {}", len * p, len)} opacity={if p > 0.0 { 1.0 } else { 0.0 }} />)
}

/// A circle `r` around (x, y) filled `p` of the way, clockwise from 12 o'clock.
fn ring<'a>(x: f32, y: f32, r: f32, width: f32, p: f32, opacity: f32) -> Svgr<'a> {
    let len = std::f32::consts::TAU * r;
    fframes::svgr!(<g opacity={opacity}>
        <circle cx={x} cy={y} r={r} fill="none" stroke={WHITE} stroke-opacity="0.12" stroke-width={width} />
        <circle cx={x} cy={y} r={r} fill="none" stroke={GREEN} stroke-width={width} stroke-linecap="round"
            stroke-dasharray={format!("{} {}", len * clamp01(p), len)} transform={format!("rotate(-90 {x} {y})")} opacity={if p > 0.001 { 1.0 } else { 0.0 }} />
    </g>)
}

/// The green mic button with its two halos, breathing while it listens.
fn mic<'a>(x: f32, y: f32, r: f32, t: f32, listening: bool, opacity: f32) -> Svgr<'a> {
    let breathe = if listening { 0.5 + 0.5 * (t * 3.2).sin() } else { 0.0 };
    let halo = r * 0.33 + breathe * r * 0.12;
    fframes::svgr!(<g opacity={opacity}>
        <circle cx={x} cy={y} r={r + 2.0 * halo} fill={GREEN} fill-opacity="0.07" />
        <circle cx={x} cy={y} r={r + halo} fill={GREEN} fill-opacity="0.15" />
        <circle cx={x} cy={y} r={r} fill={GREEN} />
    </g>)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Label {
    /// `ready-for-refinement`: amber.
    Refine,
    /// `ready-for-development`: green, with a glow.
    Develop,
}

impl Label {
    fn name(self) -> &'static str {
        match self {
            Label::Refine => "ready-for-refinement",
            Label::Develop => "ready-for-development",
        }
    }

    fn color(self) -> &'static str {
        match self {
            Label::Refine => AMBER,
            Label::Develop => GREEN,
        }
    }

    /// The width of the pill at `size`.
    fn width(self, size: f32) -> f32 {
        mono_width(self.name(), size, 0.0) + size * 2.6
    }
}

/// The label as a pill with its top left corner at (x, y). `width` overrides the natural width,
/// `struck` crosses it out (0..1), `glow` lights it (0..1).
#[allow(clippy::too_many_arguments)]
fn label<'a>(x: f32, y: f32, kind: Label, size: f32, width: Option<f32>, opacity: f32, struck: f32, glow: f32) -> Svgr<'a> {
    let w = width.unwrap_or(kind.width(size));
    let h = size * 2.3;
    let color = kind.color();
    let dim = 1.0 - 0.45 * clamp01(struck * 1.5);
    let text_x = x + size * 1.55;
    let strike_w = mono_width(kind.name(), size, 0.0) * struck;
    let strike = (strike_w > 0.5).then(|| fframes::svgr!(<rect x={text_x} y={y + h / 2.0 - 1.5} width={strike_w} height="3" fill={WHITE} fill-opacity="0.75" />));
    let glow_g = if glow > 0.0 {
        Some(fframes::svgr!(<rect x={x - 6.0} y={y - 6.0} width={w + 12.0} height={h + 12.0} rx={(h + 12.0) / 2.0} fill={color}
            opacity={0.45 * glow} filter="url(#glow)" />))
    } else {
        None
    };
    fframes::svgr!(<g opacity={opacity}>
        {glow_g}
        <g opacity={dim}>
            <rect x={x} y={y} width={w} height={h} rx={h / 2.0} fill={color} fill-opacity={0.16 + 0.04 * glow}
                stroke={color} stroke-opacity={0.45 + 0.2 * glow} stroke-width="2" />
            <circle cx={x + size * 0.95} cy={y + h / 2.0} r={size * 0.25} fill={color} />
            <text x={text_x} y={y + h / 2.0 + size * 0.36} font-family={MONO} font-weight="600" font-size={size} fill={color}>{kind.name()}</text>
        </g>
        {strike}
    </g>)
}

/// The definitions every scene uses: the petrol room with a vignette, the soft glow of a label.
fn defs<'a>(blur: f32) -> Svgr<'a> {
    fframes::svgr!(<defs>
        <radialGradient id="room" cx="50%" cy="48%" r="72%">
            <stop offset="0%" stop-color="#003345" />
            <stop offset="55%" stop-color={PETROL} />
            <stop offset="100%" stop-color="#00141c" />
        </radialGradient>
        <filter id="glow" x="-30%" y="-80%" width="160%" height="260%">
            <feGaussianBlur stdDeviation="18" />
        </filter>
        <filter id="soft" x="-5%" y="-5%" width="110%" height="110%">
            <feGaussianBlur stdDeviation={blur.max(0.01)} />
        </filter>
        <filter id="shadow" x="-5%" y="-50%" width="110%" height="200%">
            <feGaussianBlur stdDeviation="5" />
        </filter>
    </defs>)
}

/// The top and bottom bars with REC, the step and the timecode, all inside the top bar.
fn chrome<'a>(step: &'static str, timecode: f32, flash: f32) -> Svgr<'a> {
    let rec_on = timecode % 1.0 < 0.6;
    let whole = timecode.floor() as u32;
    let frames = ((timecode - timecode.floor()) * FPS as f32) as u32;
    let tc = format!("{:02}:{:02}:{:02}:{:02}", whole / 3600, whole / 60 % 60, whole % 60, frames);
    let tc_fill = if flash > 0.0 { YELLOW } else { WHITE };
    let spacing = 6.6;
    // letter-spacing adds space after the last letter too: shift by half of it to center.
    fframes::svgr!(<g>
        <rect x="0" y="0" width={WIDTH} height={BAR} fill={BAR_FILL} />
        <rect x="0" y={HEIGHT as f32 - BAR} width={WIDTH} height={BAR} fill={BAR_FILL} />
        <circle cx="78" cy="53" r="8" fill={REC_RED} opacity={if rec_on { 1.0 } else { 0.2 }} />
        <text x="98" y="63" font-family={MONO} font-weight="600" font-size="24" fill={WHITE}>{"REC"}</text>
        <text x={960.0 + spacing / 2.0} y="62" text-anchor="middle" font-family={MONO} font-weight="600" font-size="22" letter-spacing={spacing} fill={GREEN}>{step}</text>
        <text x="1850" y="60" text-anchor="end" font-family={MONO} font-weight="500" font-size={24.0 * (1.0 + 0.3 * flash)} fill={tc_fill} opacity={0.85 + 0.15 * flash}>{tc}</text>
    </g>)
}

// ---------------------------------------------------------------------------------------------
// The cast (fictional spellings on purpose)

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Who {
    Michel,
    Eric,
    Marcel,
    Jerome,
}

impl Who {
    fn tag(self) -> &'static str {
        match self {
            Who::Michel => "MICHEL",
            Who::Eric => "ERIC",
            Who::Marcel => "MARCÉL",
            Who::Jerome => "JEROME",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Who::Michel => "Michel",
            Who::Eric => "Eric",
            Who::Marcel => "Marcél",
            Who::Jerome => "Jerome",
        }
    }

    fn said(self) -> &'static str {
        match self {
            Who::Michel => "Michel:",
            Who::Eric => "Eric:",
            Who::Marcel => "Marcél:",
            Who::Jerome => "Jerome:",
        }
    }

    fn role(self) -> &'static str {
        match self {
            Who::Michel => "Developer · oldest in the room · already asked Claude",
            Who::Eric => "Developer · would rather refine the PSV stadium into a parking lot",
            Who::Marcel => "Developer · hasn’t read the ticket · will explain it anyway",
            Who::Jerome => "Requirements engineer · wrote this in 30 seconds · not in this meeting",
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Beats: what is said or shown over the schematic, one at a time

#[derive(Debug, Clone, Copy)]
enum Beat {
    /// A big centred heading over the blurred and dimmed schematic: a white and a green line.
    Heading(&'static str, &'static str),
    /// A name tag in the lower third, its top at `y`.
    Tag(Who, f32),
    /// A subtitle: who said what.
    Sub(Who, &'static str),
    /// One or two big lines where the subtitles go, over the schematic as it is.
    Line(&'static str, &'static str),
}

#[derive(Debug, Clone, Copy)]
struct Timed {
    from: f32,
    to: f32,
    beat: Beat,
}

const fn heading(from: f32, to: f32, a: &'static str, b: &'static str) -> Timed {
    Timed { from, to, beat: Beat::Heading(a, b) }
}
const fn tag(from: f32, to: f32, who: Who) -> Timed {
    Timed { from, to, beat: Beat::Tag(who, 724.0) }
}
const fn sub(from: f32, to: f32, who: Who, line: &'static str) -> Timed {
    Timed { from, to, beat: Beat::Sub(who, line) }
}
const fn line(from: f32, to: f32, a: &'static str, b: &'static str) -> Timed {
    Timed { from, to, beat: Beat::Line(a, b) }
}

fn heading_beat<'a>(t: f32, from: f32, a: &'static str, b: &'static str, opacity: f32) -> Svgr<'a> {
    let rise_a = 30.0 * (1.0 - ease(t, from, 0.5));
    let rise_b = 30.0 * (1.0 - ease(t, from + 0.2, 0.5));
    let (ya, yb) = if b.is_empty() { (568.0, 0.0) } else { (522.0, 614.0) };
    fframes::svgr!(<g opacity={opacity}>
        <text x="960" y={ya + rise_a} text-anchor="middle" font-family={FONT} font-weight="800" font-size="80" letter-spacing="-1.5" fill={WHITE}
            opacity={ease(t, from, 0.4)}>{a}</text>
        <text x="960" y={yb + rise_b} text-anchor="middle" font-family={FONT} font-weight="800" font-size="80" letter-spacing="-1.5" fill={GREEN}
            opacity={ease(t, from + 0.2, 0.4)}>{b}</text>
    </g>)
}

fn tag_beat<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, t: f32, from: f32, who: Who, y: f32, opacity: f32) -> Svgr<'a> {
    let name_w = text_width(frame, ctx, 800, 44.0, who.tag()) * 1.03 + 40.0;
    let role_w = text_width(frame, ctx, 700, 26.0, who.role()) * 1.03 + 40.0;
    let wipe = ease(t, from, 0.3);
    let wipe_role = ease(t, from + 0.15, 0.3);
    let x = 80.0;
    let id = format!("tag-{}", who as u8);
    fframes::svgr!(<g opacity={opacity}>
        <defs>
            <clipPath id={format!("{id}-n")}><rect x={x} y={y} width={(name_w * wipe).max(0.01)} height="72" /></clipPath>
            <clipPath id={format!("{id}-r")}><rect x={x} y={y + 74.0} width={(role_w * wipe_role).max(0.01)} height="52" /></clipPath>
        </defs>
        <g clip-path={format!("url(#{id}-n)")}>
            <rect x={x} y={y} width={name_w} height="72" fill={GREEN} />
            <text x={x + 20.0} y={y + 53.0} font-family={FONT} font-weight="800" font-size="44" fill={PETROL}>{who.tag()}</text>
        </g>
        <g clip-path={format!("url(#{id}-r)")}>
            <rect x={x} y={y + 74.0} width={role_w} height="52" fill={WHITE} />
            <text x={x + 20.0} y={y + 110.0} font-family={FONT} font-weight="700" font-size="26" fill="#111111">{who.role()}</text>
        </g>
    </g>)
}

fn sub_beat<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, who: Who, said: &'static str, opacity: f32) -> Svgr<'a> {
    let mut size = 48.0;
    let mut name_w;
    let mut line_w;
    loop {
        name_w = text_width(frame, ctx, 800, size, who.said()) + size * 0.3;
        line_w = text_width(frame, ctx, 700, size, said);
        if name_w + line_w < 1700.0 || size <= 30.0 {
            break;
        }
        size -= 2.0;
    }
    let left = 960.0 - (name_w + line_w) / 2.0;
    let y = 938.0;
    let layer = |dy: f32, shadow: bool| {
        let (name_fill, line_fill) = if shadow { ("#000000", "#000000") } else { (YELLOW, WHITE) };
        fframes::svgr!(<g>
            <text x={left} y={y + dy} font-family={FONT} font-weight="800" font-size={size} fill={name_fill}>{who.said()}</text>
            <text x={left + name_w} y={y + dy} font-family={FONT} font-weight="700" font-size={size} fill={line_fill}>{said}</text>
        </g>)
    };
    fframes::svgr!(<g opacity={opacity}>
        <g opacity="0.85" filter="url(#shadow)">{layer(3.0, true)}</g>
        {layer(0.0, false)}
    </g>)
}

fn line_beat<'a>(t: f32, from: f32, a: &'static str, b: &'static str, opacity: f32) -> Svgr<'a> {
    let (size, ya, yb) = if b.is_empty() { (50.0, 938.0, 0.0) } else { (52.0, 848.0, 916.0) };
    let layer = |dy: f32, shadow: bool| {
        let fill = if shadow { "#000000" } else { WHITE };
        fframes::svgr!(<g>
            <text x="960" y={ya + dy} text-anchor="middle" font-family={FONT} font-weight="700" font-size={size} fill={fill}
                opacity={ease(t, from, 0.4)}>{a}</text>
            <text x="960" y={yb + dy} text-anchor="middle" font-family={FONT} font-weight="700" font-size={size} fill={fill}
                opacity={ease(t, from + 0.5, 0.4)}>{b}</text>
        </g>)
    };
    fframes::svgr!(<g opacity={opacity}>
        <g opacity="0.85" filter="url(#shadow)">{layer(3.0, true)}</g>
        {layer(0.0, false)}
    </g>)
}

// ---------------------------------------------------------------------------------------------
// A shot: a schematic and its beats

/// Draws the schematic of a shot at `t` seconds. `top` asks for what stays sharp above a
/// heading (most shots have nothing there).
type Draw = for<'a, 'b> fn(&mut Frame, &FFramesContext<'a, 'b>, f32, bool) -> Svgr<'a>;

struct Shot {
    name: &'static str,
    seconds: f32,
    /// The step in the top bar.
    step: &'static str,
    draw: Draw,
    beats: Vec<Timed>,
    /// (from, to, how much) the schematic is dimmed, next to the dimming of the headings.
    dims: Vec<(f32, f32, f32)>,
    /// The camera jumps to this timecode at the start of the shot. Otherwise it keeps running.
    jump_to: Option<f32>,
    /// A hard cut inside the shot at this second, after which Marcél has explained for 40 minutes.
    cut: Option<f32>,
    /// The timecode at the first frame. Set by [`RefinementsDemoVideo::new`].
    timecode: f32,
}

impl std::fmt::Debug for Shot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Shot").field("name", &self.name).field("seconds", &self.seconds).finish_non_exhaustive()
    }
}

impl Shot {
    fn new(name: &'static str, seconds: f32, step: &'static str, draw: Draw, beats: Vec<Timed>) -> Self {
        // One beat at a time: no heading, name tag, subtitle or line at the same moment.
        for pair in beats.windows(2) {
            assert!(pair[1].from >= pair[0].to, "{name}: a beat at {}s starts before the one before it ends", pair[1].from);
        }
        if let Some(last) = beats.last() {
            assert!(last.to <= seconds + 0.01, "{name}: a beat ends after the shot");
        }
        Self { name, seconds, step, draw, beats, dims: Vec::new(), jump_to: None, cut: None, timecode: 0.0 }
    }

    fn dim(mut self, from: f32, to: f32, amount: f32) -> Self {
        self.dims.push((from, to, amount));
        self
    }

    fn jump_to(mut self, timecode: f32) -> Self {
        self.jump_to = Some(timecode);
        self
    }

    fn cut(mut self, at: f32) -> Self {
        self.cut = Some(at);
        self
    }

    fn timecode_at(&self, t: f32) -> f32 {
        let jumped = self.cut.is_some_and(|c| t >= c);
        self.timecode + t + if jumped { MARCEL_EXPLAINS } else { 0.0 }
    }
}

impl Scene for Shot {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds)
    }

    fn name(&self) -> &'static str {
        self.name
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let fade = ease(t, 0.0, 0.3) * (1.0 - ease(t, self.seconds - 0.25, 0.25));
        // The hard cut: two black frames, then the timecode flashes.
        let black = self.cut.is_some_and(|c| t >= c && t < c + 2.0 / FPS as f32);
        let flash = self.cut.map_or(0.0, |c| if t >= c { 1.0 - clamp01((t - c - 0.6) / 1.4) } else { 0.0 });

        let heading = self
            .beats
            .iter()
            .filter(|b| matches!(b.beat, Beat::Heading(..)))
            .map(|b| window(t, b.from, b.to, 0.35))
            .fold(0.0_f32, f32::max);
        let dim = self
            .dims
            .iter()
            .map(|&(from, to, amount)| window(t, from, to, 0.5) * amount)
            .fold(heading * 0.72, f32::max);

        let mut beats = Vec::new();
        for b in &self.beats {
            let opacity = window(t, b.from, b.to, 0.3);
            if opacity <= 0.0 {
                continue;
            }
            beats.push(match b.beat {
                Beat::Heading(a, c) => heading_beat(t, b.from, a, c, opacity),
                Beat::Tag(who, y) => tag_beat(&mut frame, ctx, t, b.from, who, y, opacity),
                Beat::Sub(who, said) => sub_beat(&mut frame, ctx, who, said, opacity),
                Beat::Line(a, c) => line_beat(t, b.from, a, c, opacity),
            });
        }

        let base = (self.draw)(&mut frame, ctx, t, false);
        let top = (self.draw)(&mut frame, ctx, t, true);
        let base = if heading > 0.01 {
            fframes::svgr!(<g filter="url(#soft)">{base}</g>)
        } else {
            base
        };
        let picture = if black {
            None
        } else {
            Some(fframes::svgr!(<g opacity={fade}>
                {base}
                <rect x="0" y={BAR} width={WIDTH} height={VIEW_H} fill="#00141c" opacity={dim} />
                {top}
                {beats}
            </g>))
        };
        fframes::svgr!(<g>
            {defs(9.0 * heading)}
            <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill={if black { "#000000" } else { "url(#room)" }} />
            {picture}
            {chrome(self.step, self.timecode_at(t), flash)}
        </g>)
    }
}

// ---------------------------------------------------------------------------------------------
// The schematics

/// Jerome's ticket.
fn draw_ticket<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let p = ease(t, 0.1, 0.7);
    let dy = 40.0 * (1.0 - p);
    fframes::svgr!(<g opacity={p} transform={format!("translate(0 {dy})")}>
        {panel(360.0, 246.0, 1200.0, 376.0, 1.0)}
        {text(413.0, 350.0, 58.0, 700, WHITE, 1.0, "start", "Invoice in English")}
        <text x="413" y="408" font-family={FONT} font-weight="500" font-size="25" fill={WHITE} fill-opacity="0.55">
            "Opened by "<tspan fill={WHITE} fill-opacity="1" font-weight="700">"Jerome"</tspan>" · 3 sprints ago · 0 comments"
        </text>
        {text(413.0, 477.0, 31.0, 500, WHITE, 0.85, "start", "Customers want the invoice in English.")}
        {label(413.0, 521.0, Label::Refine, 24.0, None, 1.0, 0.0, 0.0)}
    </g>)
}

/// The route of a session, from label to label, with the current step lit.
fn route<'a>(t: f32, current: usize, explanation: &'static str) -> Svgr<'a> {
    const STEPS: [&str; 3] = ["Talk", "Grill", "Ticket"];
    const XS: [f32; 3] = [690.0, 960.0, 1230.0];
    let y = 460.0;
    let lit = pop(t, 0.35, 0.6);
    let mut parts = Vec::new();
    parts.push(label(140.0, 432.0 + 2.0, Label::Refine, 22.0, None, 1.0, 0.0, 0.0));
    let rfd_w = Label::Develop.width(22.0);
    parts.push(label(1780.0 - rfd_w, 434.0, Label::Develop, 22.0, None, 0.4, 0.0, 0.0));
    // The segments: from the label to Talk, Talk to Grill, Grill to Ticket, Ticket to the label.
    let ends = [(140.0 + Label::Refine.width(22.0) + 22.0, XS[0] - 40.0), (XS[0] + 40.0, XS[1] - 40.0), (XS[1] + 40.0, XS[2] - 40.0), (XS[2] + 40.0, 1780.0 - rfd_w - 22.0)];
    for (i, &(a, b)) in ends.iter().enumerate() {
        parts.push(grey(a, y - 3.0, b - a, 6.0, 1.4));
        let fill = if i < current {
            1.0
        } else if i == current {
            ease(t, 0.0, 0.5)
        } else {
            0.0
        };
        if fill > 0.0 {
            parts.push(fframes::svgr!(<rect x={a} y={y - 3.0} width={(b - a) * fill} height="6" rx="3" fill={GREEN} />));
        }
    }
    for (i, (&x, &name)) in XS.iter().zip(STEPS.iter()).enumerate() {
        if i < current {
            parts.push(fframes::svgr!(<circle cx={x} cy={y} r="17" fill={GREEN} />));
            parts.push(text(x, y + 76.0, 40.0, 700, WHITE, 0.75, "middle", name));
        } else if i == current {
            parts.push(fframes::svgr!(<g>
                <circle cx={x} cy={y} r={42.0 * lit} fill={GREEN} fill-opacity="0.16" />
                <circle cx={x} cy={y} r={28.0 * lit} fill={GREEN} />
            </g>));
            parts.push(text(x, y + 86.0, 48.0, 800, WHITE, 1.0, "middle", name));
        } else {
            parts.push(fframes::svgr!(<circle cx={x} cy={y} r="16" fill="none" stroke={WHITE} stroke-opacity="0.3" stroke-width="3" />));
            parts.push(text(x, y + 76.0, 40.0, 700, WHITE, 0.35, "middle", name));
        }
    }
    let e = ease(t, 0.8, 0.5);
    parts.push(text(960.0, 760.0 + 16.0 * (1.0 - e), 42.0, 500, WHITE, 0.9 * e, "middle", explanation));
    fframes::svgr!(<g>{parts}</g>)
}

fn draw_route_talk<'a>(_f: &mut Frame, _c: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top { Svgr::empty() } else { route(t, 0, "Hit record and argue like you always do.") }
}

fn draw_route_grill<'a>(_f: &mut Frame, _c: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top { Svgr::empty() } else { route(t, 1, "Claude reads everything. Including the code nobody opened.") }
}

fn draw_route_ticket<'a>(_f: &mut Frame, _c: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top { Svgr::empty() } else { route(t, 2, "Claude writes the ticket. You only say what’s wrong.") }
}

// The talk step: (second, who, subtitle, lines of the fragment card).
const TALK: [(f32, f32, Who, &str, &[&str]); 5] = [
    (6.0, 8.8, Who::Eric, "So the question is whether we let people—", &["So the question is whether we let", "people—"]),
    (11.5, 13.4, Who::Michel, "I already asked Claude.", &["I already asked Claude."]),
    (13.5, 15.1, Who::Eric, "I wasn’t finished.", &["I wasn’t finished."]),
    (15.2, 16.6, Who::Michel, "Claude was.", &["Claude was."]),
    (19.3, 21.4, Who::Marcel, "Nobody reads the ticket.", &["Nobody reads the ticket."]),
];

fn talk_beats() -> Vec<Timed> {
    let mut beats = vec![heading(0.2, 3.2, "Three developers.", "Four opinions."), tag(3.4, 5.9, Who::Eric)];
    beats.push(sub(TALK[0].0, TALK[0].1, Who::Eric, TALK[0].3));
    beats.push(tag(9.0, 11.4, Who::Michel));
    for &(from, to, who, said, _) in &TALK[1..4] {
        beats.push(sub(from, to, who, said));
    }
    beats.push(tag(16.8, 19.2, Who::Marcel));
    beats.push(sub(TALK[4].0, TALK[4].1, Who::Marcel, TALK[4].3));
    beats
}

/// The issue as grey lines on the left, the mic and what it heard on the right.
fn draw_talk<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let mut cards = Vec::new();
    let mut y = 410.0;
    for (i, &(from, _, who, _, lines)) in TALK.iter().enumerate() {
        if t < from {
            break;
        }
        let p = ease(t, from, 0.4);
        let newest = TALK.get(i + 1).is_none_or(|next| t < next.0);
        let h = 30.0 + lines.len() as f32 * 36.0;
        let name_w = text_width(frame, ctx, 700, 26.0, who.name()) + 10.0;
        let mut texts = Vec::new();
        for (j, &l) in lines.iter().enumerate() {
            let x = if j == 0 { 1212.0 + name_w } else { 1212.0 };
            texts.push(text(x, y + 42.0 + j as f32 * 36.0, 26.0, 500, WHITE, 0.9, "start", l));
        }
        let (fill_op, stroke_op) = if newest { (0.0, 0.55) } else { (0.06, 0.0) };
        cards.push(fframes::svgr!(<g opacity={p} transform={format!("translate({} 0)", 30.0 * (1.0 - p))}>
            <rect x="1190" y={y} width="560" height={h} rx="18" fill={WHITE} fill-opacity={fill_op} />
            <rect x="1190" y={y} width="560" height={h} rx="18" fill={GREEN} fill-opacity={if newest { 0.14 } else { 0.0 }}
                stroke={GREEN} stroke-opacity={stroke_op} stroke-width="2" />
            {text(1212.0, y + 42.0, 26.0, 700, GREEN, 1.0, "start", who.name())}
            {texts}
        </g>));
        y += h + 16.0 * p;
    }
    fframes::svgr!(<g>
        {area(170.0, 183.0, "THE ISSUE", 1.0)}
        {text(170.0, 275.0, 56.0, 700, WHITE, 0.92, "start", "Invoice in English")}
        {grey(170.0, 320.0, 865.0, 18.0, 1.0)}
        {grey(170.0, 356.0, 752.0, 18.0, 1.0)}
        {grey(170.0, 392.0, 808.0, 18.0, 1.0)}
        {grey(170.0, 428.0, 517.0, 18.0, 1.0)}
        {area(1190.0, 183.0, "YOU TALK, IT LISTENS", 1.0)}
        {mic(1470.0, 293.0, 55.0, t, true, 1.0)}
        {cards}
    </g>)
}

/// The full-page wait while Claude reads.
fn draw_wait<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    const CHIPS: [&str; 4] = ["the issue", "3 comments", "what you said", "the code"];
    const STATUS: [&str; 4] = ["Reading the issue…", "Reading 3 comments…", "Listening back to what you said…", "Reading src/invoices/InvoicePdf.ts…"];
    const AT: [f32; 4] = [0.4, 1.3, 2.2, 3.1];
    let spin = t * 300.0;
    let len = std::f32::consts::TAU * 58.0;
    let mut chips = Vec::new();
    let widths: Vec<f32> = CHIPS.iter().map(|c| mono_width(c, 22.0, 0.0) + 44.0).collect();
    let total: f32 = widths.iter().sum::<f32>() + 18.0 * 3.0;
    let mut x = 960.0 - total / 2.0;
    for (i, &chip) in CHIPS.iter().enumerate() {
        let p = pop(t, AT[i], 0.5);
        let shown = clamp01((t - AT[i]) / 0.15);
        // Each chip flies in from the edge of the picture on its side.
        let from_x = if i < 2 { -260.0 } else { 260.0 };
        let dx = from_x * (1.0 - p);
        let dy = 80.0 * (1.0 - p);
        let w = widths[i];
        chips.push(fframes::svgr!(<g opacity={shown} transform={format!("translate({dx} {dy})")}>
            <rect x={x} y="676" width={w} height="50" rx="25" fill={GREEN} fill-opacity="0.12" stroke={GREEN} stroke-opacity="0.5" stroke-width="2" />
            <text x={x + w / 2.0} y="709" text-anchor="middle" font-family={MONO} font-weight="600" font-size="22" fill={GREEN}>{chip}</text>
        </g>));
        x += w + 18.0;
    }
    let mut status = Vec::new();
    for (i, &s) in STATUS.iter().enumerate() {
        let until = AT.get(i + 1).copied().unwrap_or(99.0);
        let o = window(t, AT[i], until + 0.05, 0.2);
        if o > 0.0 {
            status.push(text(960.0, 606.0, 30.0, 500, WHITE, 0.6 * o, "middle", s));
        }
    }
    fframes::svgr!(<g>
        {area(960.0 - mono_width("REFINING · INVOICE IN ENGLISH", 20.0, 3.0) / 2.0, 250.0, "REFINING · INVOICE IN ENGLISH", 1.0)}
        <circle cx="960" cy="380" r="58" fill="none" stroke={WHITE} stroke-opacity="0.1" stroke-width="10" />
        <circle cx="960" cy="380" r="58" fill="none" stroke={GREEN} stroke-width="10" stroke-linecap="round"
            stroke-dasharray={format!("{} {}", len * 0.28, len)} transform={format!("rotate({spin} 960 380)")} />
        {text(960.0, 540.0, 58.0, 800, WHITE, 1.0, "middle", "Claude is reading the code")}
        {status}
        {chips}
    </g>)
}

/// The question, its reason and the sketch. `count` of the five checklist items are clear.
fn question_head<'a>(count: f32) -> Svgr<'a> {
    fframes::svgr!(<g>
        {ring(202.0, 218.0, 28.0, 6.0, count / 5.0, 1.0)}
        {mono(202.0, 224.0, 16.0, 600, WHITE, 1.0, 0.0, "middle", format!("{}/5", count.round() as u32))}
        {mono(258.0, 228.0, 24.0, 600, GREEN, 1.0, 0.0, "start", "QUESTION 1 / 3")}
        {area(170.0, 308.0, "CLAUDE ASKS", 1.0)}
        {text(170.0, 390.0, 60.0, 700, WHITE, 1.0, "start", "Who uses this first, and what do")}
        {text(170.0, 458.0, 60.0, 700, WHITE, 1.0, "start", "they do instead today?")}
        <text x="170" y="523" font-family={FONT} font-weight="700" font-size="30" fill={GREEN}>
            "Why: "<tspan font-weight="500" fill={WHITE} fill-opacity="0.65">"decides the smallest useful version."</tspan>
        </text>
        {area(1190.0, 240.0, "CLAUDE SKETCHES IT", 1.0)}
        <rect x="1190" y="266" width="560" height="310" rx="22" fill={WHITE} fill-opacity="0.06" />
        {grey(1220.0, 312.0, 300.0, 16.0, 1.0)}
        <rect x="1220" y="344" width="156" height="90" rx="12" fill={GREEN} fill-opacity="0.18" stroke={GREEN} stroke-opacity="0.5" stroke-width="2" />
        <rect x="1392" y="344" width="156" height="90" rx="12" fill={WHITE} fill-opacity="0.08" />
        <rect x="1564" y="344" width="156" height="90" rx="12" fill={WHITE} fill-opacity="0.08" />
        {grey(1220.0, 450.0, 450.0, 16.0, 1.0)}
        {grey(1220.0, 482.0, 375.0, 16.0, 1.0)}
        {grey(1220.0, 514.0, 200.0, 16.0, 1.0)}
    </g>)
}

fn draw_question<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    fframes::svgr!(<g>
        {question_head(2.0)}
        {area(170.0, 625.0, "YOU ANSWER OUT LOUD", 1.0)}
        {mic(225.0, 706.0, 55.0, t, t > 6.4, 1.0)}
        <rect x="320" y="678" width="104" height="56" rx="10" fill="none" stroke={WHITE} stroke-opacity="0.3" stroke-width="2" />
        <rect x="320" y="729" width="104" height="5" rx="2" fill={WHITE} fill-opacity="0.3" />
        {mono(372.0, 714.0, 22.0, 600, WHITE, 0.8, 0.0, "middle", "space")}
    </g>)
}

// Answering: (second, who, subtitle, the answer under the question or "").
const ANSWERS: [(f32, f32, Who, &str); 4] = [
    (3.4, 5.8, Who::Michel, "Anyone. Claude agrees with me."),
    (5.9, 8.5, Who::Eric, "Anyone. Unless they’re from Eindhoven."),
    (8.6, 10.3, Who::Marcel, "I’m from Eindhoven."),
    (10.4, 12.0, Who::Eric, "[sighs audibly]"),
];

fn answer_beats() -> Vec<Timed> {
    let mut beats = vec![heading(0.2, 3.2, "Answer out loud.", "Disagree out loud.")];
    beats.extend(ANSWERS.iter().map(|&(from, to, who, said)| sub(from, to, who, said)));
    beats.push(heading(12.3, 15.3, "Democracy,", "but with a transcript."));
    beats
}

fn draw_answering<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let mut rows = Vec::new();
    // The sigh is not an answer.
    for (i, &(from, _, who, said)) in ANSWERS[..3].iter().enumerate() {
        let p = ease(t, from + 0.1, 0.4);
        if p <= 0.0 {
            continue;
        }
        let y = 680.0 + i as f32 * 62.0;
        let name_w = text_width(frame, ctx, 700, 30.0, who.name()) + 14.0;
        rows.push(fframes::svgr!(<g opacity={p} transform={format!("translate({} 0)", -24.0 * (1.0 - p))}>
            <rect x="170" y={y - 34.0} width="6" height="44" rx="3" fill={GREEN} />
            {text(196.0, y, 30.0, 700, GREEN, 1.0, "start", who.name())}
            {text(196.0 + name_w, y, 30.0, 500, WHITE, 0.9, "start", said)}
        </g>));
    }
    fframes::svgr!(<g>
        {question_head(2.0)}
        {area(170.0, 612.0, "WHAT YOU SAID", 1.0)}
        {rows}
        {area(1190.0, 660.0, "YOU ANSWER OUT LOUD", 1.0)}
        {mic(1250.0, 750.0, 40.0, t, (3.2..12.2).contains(&t), 1.0)}
    </g>)
}

const ITEMS: [&str; 5] = ["Goal and context", "Scope", "Out of scope", "Acceptance criteria", "Technical notes"];

fn tick_at(i: usize) -> f32 {
    0.8 + i as f32 * 0.65
}

/// The five checklist items tick off one by one; the ring fills.
fn draw_checklist<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let count = (0..5).filter(|&i| t >= tick_at(i)).count();
    let shown = (0..5).map(|i| ease(t, tick_at(i), 0.35)).sum::<f32>();
    let mut rows = Vec::new();
    for (i, &item) in ITEMS.iter().enumerate() {
        let y = 330.0 + i as f32 * 100.0;
        let p = ease(t, tick_at(i), 0.35);
        let bump = 1.0 + 0.25 * (pop(t, tick_at(i), 0.4) - ease(t, tick_at(i), 0.4)).abs();
        rows.push(fframes::svgr!(<g>
            <circle cx="920" cy={y} r={24.0 * bump} fill={GREEN} fill-opacity={p} stroke={if p > 0.5 { GREEN } else { WHITE }} stroke-opacity={0.3 + 0.7 * p} stroke-width="3" />
            {check(920.0, y, 26.0, PETROL, p)}
            {text(972.0, y + 15.0, 44.0, 700, WHITE, 0.45 + 0.55 * p, "start", item)}
        </g>));
    }
    fframes::svgr!(<g>
        {area(170.0, 200.0, "READY WHEN ALL FIVE ARE CLEAR", 1.0)}
        {ring(500.0, 530.0, 150.0, 20.0, shown / 5.0, 1.0)}
        {text(500.0, 556.0, 84.0, 800, WHITE, 1.0, "middle", format!("{count}/5"))}
        {rows}
    </g>)
}

// The ticket: when each checkmark flies to its section.
fn fly_at(i: usize) -> f32 {
    0.6 + i as f32 * 0.55
}
const SECTION_Y: [f32; 5] = [300.0, 410.0, 500.0, 590.0, 700.0];
const SECTION_LINES: [&[f32]; 5] = [&[600.0, 480.0], &[560.0], &[420.0], &[620.0, 520.0], &[460.0]];
const CHANGED: f32 = 6.9;

/// The checkmarks fly into the sections of the ticket, then Michel's change.
fn draw_write<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let mut left = Vec::new();
    let mut sections = Vec::new();
    let mut flying = Vec::new();
    for (i, &item) in ITEMS.iter().enumerate() {
        let ly = 300.0 + i as f32 * 74.0;
        let fly = ease(t, fly_at(i), 0.7);
        let gone = clamp01((t - fly_at(i)) / 0.1);
        left.push(fframes::svgr!(<g>
            <circle cx="190" cy={ly} r="18" fill={GREEN} fill-opacity={1.0 - 0.85 * gone} stroke={GREEN} stroke-opacity="0.5" stroke-width="2" />
            {check(190.0, ly, 20.0, PETROL, 1.0 - gone)}
            {text(226.0, ly + 11.0, 32.0, 700, WHITE, 0.85 - 0.35 * fly, "start", item)}
        </g>));
        // From the item on the left to the heading of its section, on an arc.
        let sy = SECTION_Y[i];
        let (x0, y0, x1, y1) = (190.0, ly, 880.0, sy);
        if fly > 0.0 && fly < 1.0 {
            let x = mix(x0, x1, fly);
            let y = mix(y0, y1, fly) - 120.0 * (std::f32::consts::PI * fly).sin();
            flying.push(fframes::svgr!(<g>
                <circle cx={x} cy={y} r="20" fill={GREEN} />
                {check(x, y, 22.0, PETROL, 1.0)}
            </g>));
        }
        let landed = ease(t, fly_at(i) + 0.65, 0.35);
        let changed = i == 1 && t >= CHANGED;
        let flash = if i == 1 { window(t, CHANGED, CHANGED + 1.6, 0.25) } else { 0.0 };
        let mut lines = Vec::new();
        for (j, &w) in SECTION_LINES[i].iter().enumerate() {
            // Michel's change makes the scope one line shorter.
            let w = if changed && j == 0 { mix(w, 300.0, ease(t, CHANGED, 0.5)) } else { w };
            lines.push(grey(866.0, sy + 26.0 + j as f32 * 28.0, w * landed, 14.0, 1.0));
        }
        let badge = if changed {
            let b = ease(t, CHANGED, 0.3);
            Some(fframes::svgr!(<g opacity={b}>
                <rect x="1530" y={sy - 27.0} width="150" height="38" rx="19" fill={AMBER} fill-opacity="0.16" stroke={AMBER} stroke-opacity="0.6" stroke-width="2" />
                {mono(1605.0, sy - 1.0, 18.0, 600, AMBER, 1.0, 1.5, "middle", "CHANGED")}
            </g>))
        } else {
            None
        };
        sections.push(fframes::svgr!(<g>
            <rect x="846" y={sy - 40.0} width="864" height={52.0 + SECTION_LINES[i].len() as f32 * 28.0} rx="14" fill={AMBER} fill-opacity={0.12 * flash}
                stroke={AMBER} stroke-opacity={0.8 * flash} stroke-width="2" />
            <circle cx="880" cy={sy - 8.0} r="14" fill={GREEN} fill-opacity={landed} stroke={WHITE} stroke-opacity={0.25 * (1.0 - landed)} stroke-width="2" />
            {check(880.0, sy - 8.0, 16.0, PETROL, landed)}
            {text(906.0, sy + 2.0, 30.0, 700, WHITE, 0.45 + 0.55 * landed, "start", ITEMS[i])}
            {lines}
            {badge}
        </g>));
    }
    // Michel types what to change.
    let typed = "Just the session list. Nothing else.";
    let chars = (((t - 4.2) / 1.8).clamp(0.0, 1.0) * typed.chars().count() as f32) as usize;
    let input = ease(t, 4.0, 0.4);
    let typed: String = typed.chars().take(chars).collect();
    fframes::svgr!(<g>
        {area(170.0, 230.0, "THE FIVE CHECKMARKS", 1.0)}
        {left}
        <g opacity={input}>
            {area(170.0, 700.0, "TELL CLAUDE WHAT TO CHANGE", 1.0)}
            <rect x="170" y="726" width="560" height="64" rx="14" fill={WHITE} fill-opacity="0.06" stroke={WHITE} stroke-opacity="0.15" stroke-width="2" />
            {text(194.0, 768.0, 26.0, 500, WHITE, 0.9, "start", typed)}
        </g>
        {area(820.0, 180.0, "THE TICKET", 1.0)}
        {panel(820.0, 200.0, 930.0, 640.0, 1.0)}
        {sections}
        {flying}
    </g>)
}

/// Publish: three things, a tracker toggle, and the label moves.
fn draw_publish<'a>(frame: &mut Frame, ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        // The toggle stays sharp above the heading: it flips once, GitLab to GitHub.
        let p = ease(t, 5.2, 0.35);
        let on_a = 1.0 - p;
        let pill = |x: f32, w: f32, name: &'static str, on: f32| {
            fframes::svgr!(<g>
                <rect x={x} y="216" width={w} height="52" rx="26" fill={WHITE} fill-opacity={0.08 + 0.92 * on} />
                <text x={x + w / 2.0} y="250" text-anchor="middle" font-family={MONO} font-weight="600" font-size="22"
                    fill={if on > 0.5 { PETROL } else { WHITE }} fill-opacity={if on > 0.5 { 1.0 } else { 0.5 }}>{name}</text>
            </g>)
        };
        let o = ease(t, 0.2, 0.5);
        return fframes::svgr!(<g opacity={o}>
            {pill(1512.0, 114.0, "GitLab", on_a)}
            {pill(1636.0, 114.0, "GitHub", p)}
        </g>);
    }
    const STEPS: [(f32, &str, &str); 3] = [
        (0.4, "Replaces the title and description", ""),
        (1.3, "Adds the decisions and the full transcript", "as a comment"),
        (2.2, "Moves the label", ""),
    ];
    let mut steps = Vec::new();
    let mut y = 315.0;
    for (i, &(at, a, b)) in STEPS.iter().enumerate() {
        let p = ease(t, at, 0.45);
        let dx = -24.0 * (1.0 - p);
        steps.push(fframes::svgr!(<g opacity={p} transform={format!("translate({dx} 0)")}>
            {mono(170.0, y, 26.0, 600, GREEN, 1.0, 0.0, "start", format!("{}", i + 1))}
            {text(206.0, y, 32.0, 500, WHITE, 0.85, "start", a)}
            {text(206.0, y + 42.0, 32.0, 500, WHITE, 0.85, "start", b)}
        </g>));
        y += if b.is_empty() { 67.0 } else { 109.0 };
    }
    // 1: the new title.
    let renamed = ease(t, 0.7, 0.5);
    let new_title = "Invoices and credit notes in English";
    let mut size = 44.0;
    while size > 30.0 && text_width(frame, ctx, 700, size, new_title) > 736.0 {
        size -= 2.0;
    }
    // 3: the label moves, slowly.
    let struck = ease(t, 7.4, 0.7);
    let arrive = ease(t, 8.3, 1.2);
    let glow = ease(t, 8.8, 1.0);
    fframes::svgr!(<g>
        {area(170.0, 240.0, "PUBLISH DOES THREE THINGS", 1.0)}
        {steps}
        {panel(920.0, 306.0, 830.0, 310.0, 1.0)}
        {text(967.0, 392.0, 44.0, 700, WHITE, 1.0 - renamed, "start", "Invoice in English")}
        {text(967.0, 392.0, size, 700, WHITE, renamed, "start", new_title)}
        {label(967.0, 421.0, Label::Refine, 24.0, Some(736.0), 1.0, struck, 0.0)}
        <g transform={format!("translate(0 {})", 30.0 * (1.0 - arrive))}>
            {label(967.0, 501.0, Label::Develop, 30.0, Some(736.0), arrive, 0.0, glow)}
        </g>
    </g>)
}

/// Before and after.
fn draw_split<'a>(_frame: &mut Frame, _ctx: &FFramesContext<'a, '_>, t: f32, top: bool) -> Svgr<'a> {
    if top {
        return Svgr::empty();
    }
    let a = ease(t, 0.0, 0.5);
    let b = ease(t, 0.4, 0.6);
    let mut sections = Vec::new();
    let mut y = 312.0;
    for (i, &item) in ITEMS.iter().enumerate() {
        let p = ease(t, 0.7 + i as f32 * 0.12, 0.3);
        sections.push(check(1043.0, y - 7.0, 18.0, GREEN, p));
        sections.push(text(1063.0, y, 22.0, 700, WHITE, p, "start", item));
        let lines = SECTION_LINES[i];
        for (j, &w) in lines.iter().enumerate() {
            sections.push(grey(1035.0, y + 22.0 + j as f32 * 18.0, w * 1.05 * p, 11.0, 1.0));
        }
        y += 40.0 + lines.len() as f32 * 18.0;
    }
    fframes::svgr!(<g>
        <g opacity={a}>
            {mono(150.0, 163.0, 22.0, 600, AMBER, 1.0, 4.4, "start", "BEFORE · JEROME")}
            {panel(150.0, 190.0, 780.0, 265.0, 1.0)}
            {text(195.0, 270.0, 40.0, 700, WHITE, 1.0, "start", "Invoice in English")}
            {text(195.0, 325.0, 26.0, 500, WHITE, 0.85, "start", "Customers want the invoice in English.")}
            {label(195.0, 368.0, Label::Refine, 20.0, None, 1.0, 0.0, 0.0)}
        </g>
        <g opacity={b} transform={format!("translate({} 0)", 30.0 * (1.0 - b))}>
            {mono(990.0, 163.0, 22.0, 600, GREEN, 1.0, 4.4, "start", "AFTER · ONE ARGUMENT LATER")}
            {panel(990.0, 190.0, 780.0, 535.0, 1.0)}
            {text(1035.0, 270.0, 40.0, 700, WHITE, 1.0, "start", "Invoices and credit notes in English")}
            {sections}
            {label(1035.0, 640.0, Label::Develop, 20.0, None, 1.0, 0.0, ease(t, 1.4, 0.6))}
        </g>
    </g>)
}

// ---------------------------------------------------------------------------------------------
// The real thing: the 3D wall

struct WallShot {
    seconds: f32,
    wall: wall::Wall,
    timecode: f32,
}

impl std::fmt::Debug for WallShot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WallShot").finish_non_exhaustive()
    }
}

impl Scene for WallShot {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds)
    }

    fn name(&self) -> &'static str {
        "Wall"
    }

    fn render_frame<'a>(&'a self, frame: Frame, _ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let picture = self.wall.render(ease(t, 0.0, self.seconds));
        let fade = ease(t, 0.0, 0.4) * (1.0 - ease(t, self.seconds - 0.3, 0.3));
        let words = ease(t, 0.5, 0.6);
        fframes::svgr!(<g>
            {defs(0.0)}
            <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill="url(#room)" />
            <g opacity={fade}>
                <image href={picture.href()} x="0" y={BAR} width={WIDTH} height={VIEW_H} />
                <g opacity={words}>
                    {mono(150.0, 200.0, 22.0, 600, GREEN, 1.0, 6.6, "start", "THE REAL THING")}
                    <text x="150" y="282" font-family={FONT} font-weight="800" font-size="66" letter-spacing="-1" fill="#000000" opacity="0.6" filter="url(#shadow)">{"No mockups were harmed."}</text>
                    {text(150.0, 280.0, 66.0, 800, WHITE, 1.0, "start", "No mockups were harmed.")}
                </g>
            </g>
            {chrome("REFINEMENTS", self.timecode + t, 0.0)}
        </g>)
    }
}

// ---------------------------------------------------------------------------------------------
// The title and end cards

#[derive(Debug)]
struct Intro<'a> {
    seconds: f32,
    title: &'a str,
}

impl Scene for Intro<'_> {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds)
    }

    fn name(&self) -> &'static str {
        "Intro"
    }

    fn render_frame<'a>(&'a self, frame: Frame, _ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let out = 1.0 - ease(t, self.seconds - 0.4, 0.4);
        let rise = 60.0 * (1.0 - pop(t, 0.1, 0.9));
        let glow = 0.5 + 0.1 * (t * 1.5).sin();
        let lines = ["Ticket refinement,", "but somebody actually read the code."];
        let lines: Vec<Svgr> = lines
            .iter()
            .enumerate()
            .map(|(i, &l)| {
                let start = 0.7 + i as f32 * 0.45;
                let p = ease(t, start, 0.5);
                text(960.0, 640.0 + i as f32 * 70.0 + 24.0 * (1.0 - p), 48.0, 700, WHITE, p, "middle", l)
            })
            .collect();
        fframes::svgr!(<g opacity={out}>
            <rect width="1920" height="1080" fill={PETROL} />
            <defs>
                <radialGradient id="glow-intro" cx="50%" cy="45%" r="55%">
                    <stop offset="0%" stop-color={GREEN_DARK} stop-opacity={glow * 0.55} />
                    <stop offset="100%" stop-color={PETROL} stop-opacity="0" />
                </radialGradient>
            </defs>
            <rect width="1920" height="1080" fill="url(#glow-intro)" />
            <text x="960" y="330" text-anchor="middle" font-family={FONT} font-weight="700" font-size="28" letter-spacing="8" fill={GREEN} opacity={ease(t, 0.0, 0.5)}>{"AVISI PRESENTS"}</text>
            <text x="960" y={490.0 + rise} text-anchor="middle" font-family={FONT} font-weight="800" font-size="168" letter-spacing="-5" fill={WHITE} opacity={ease(t, 0.1, 0.5)}>{self.title}</text>
            <rect x="900" y={530.0 + rise} width={(120.0 * ease(t, 0.4, 0.5)).max(0.01)} height="8" rx="4" fill={GREEN} />
            {lines}
            <text x="960" y="1000" text-anchor="middle" font-family={FONT} font-weight="500" font-size="26" fill={MIST} opacity={ease(t, 1.8, 0.5)}>{"A silent film. Like most stand-ups."}</text>
        </g>)
    }
}

#[derive(Debug)]
struct Outro {
    seconds: f32,
}

impl Scene for Outro {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(self.seconds)
    }

    fn name(&self) -> &'static str {
        "End"
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let a = ease(t, 0.1, 0.5);
        let b = ease(t, 0.7, 0.6);
        let c = ease(t, 1.6, 0.5);
        let size = 30.0;
        let wa = Label::Refine.width(size);
        let wb = Label::Develop.width(size);
        let from_w = text_width(&mut frame, ctx, 700, 56.0, "From") + 24.0;
        let to_w = text_width(&mut frame, ctx, 700, 56.0, "to") + 24.0;
        let row_a = 960.0 - (from_w + wa) / 2.0;
        let row_b = 960.0 - (to_w + wb + 20.0) / 2.0;
        let fade = 1.0 - ease(t, self.seconds - 0.35, 0.35);
        fframes::svgr!(<g opacity={fade}>
            {defs(0.0)}
            <rect x="0" y="0" width={WIDTH} height={HEIGHT} fill="url(#room)" />
            <g opacity={a}>
                {text(row_a, 400.0, 56.0, 700, WHITE, 0.9, "start", "From")}
                {label(row_a + from_w, 346.0, Label::Refine, size, None, 1.0, 0.0, 0.0)}
            </g>
            <g opacity={b}>
                {text(row_b, 520.0, 56.0, 700, WHITE, 0.9, "start", "to")}
                {label(row_b + to_w, 466.0, Label::Develop, size, None, 1.0, 0.0, b)}
                {text(row_b + to_w + wb + 8.0, 520.0, 56.0, 700, WHITE, 0.9, "start", ".")}
            </g>
            {text(960.0, 700.0 + 20.0 * (1.0 - c), 88.0, 800, GREEN, c, "middle", "Arguing included.")}
            {text(960.0, 960.0, 28.0, 700, WHITE, 0.5 * c, "middle", "REFINEMENTS · AVISI")}
        </g>)
    }
}

// ---------------------------------------------------------------------------------------------
// The storyboard

pub struct RefinementsDemoVideo<'a> {
    pub media: &'a RefinementsDemoMedia,
    intro: Intro<'a>,
    shots: Vec<Shot>,
    wall: WallShot,
    outro: Outro,
}

/// hh:mm:ss as seconds.
const fn tc(h: u32, m: u32, s: u32) -> f32 {
    (h * 3600 + m * 60 + s) as f32
}

impl<'a> RefinementsDemoVideo<'a> {
    pub fn new(media: &'a RefinementsDemoMedia, title: &'a str) -> Self {
        use Who::{Eric, Jerome, Marcel, Michel};
        let shots = vec![
            // 1 · Jerome's ticket.
            Shot::new("Ticket", 12.9, "THE TICKET", draw_ticket, vec![
                line(1.6, 5.2, "This is the ticket.", "That’s it. That’s the whole ticket."),
                Timed { from: 5.6, to: 8.4, beat: Beat::Tag(Jerome, 654.0) },
                sub(8.6, 10.3, Eric, "Who wrote this?"),
                sub(10.4, 12.6, Marcel, "Jerome. He’s on holiday."),
            ])
            .dim(5.4, 13.5, 0.5)
            .jump_to(tc(0, 13, 48)),
            // 2 · Talk.
            Shot::new("RouteTalk", 4.0, "1 · TALK", draw_route_talk, vec![]),
            Shot::new("Talk", 21.8, "1 · TALK", draw_talk, talk_beats()),
            // 3 · Grill.
            Shot::new("RouteGrill", 3.6, "2 · GET GRILLED", draw_route_grill, vec![]).jump_to(tc(0, 31, 30)),
            Shot::new("Wait", 4.6, "2 · GET GRILLED", draw_wait, vec![]),
            // 4 · The question, and Marcél explains.
            Shot::new("Question", 14.7, "2 · GET GRILLED", draw_question, vec![
                heading(0.2, 3.4, "Claude asks what nobody", "asked at planning poker."),
                sub(6.6, 9.2, Marcel, "Okay, let me explain this real quick…"),
                sub(9.8, 12.4, Eric, "That was forty minutes, Marcél."),
                sub(12.5, 14.4, Michel, "So: support."),
            ])
            .cut(9.4),
            // 5 · Answering.
            Shot::new("Answer", 15.6, "2 · GET GRILLED", draw_answering, answer_beats()),
            // 6 · The checklist.
            Shot::new("Checklist", 9.6, "2 · GET GRILLED", draw_checklist, vec![
                heading(5.8, 9.3, "Ready isn’t a feeling.", "It’s five checkmarks."),
            ]),
            // 7 · Ticket.
            Shot::new("RouteTicket", 3.6, "3 · TICKET", draw_route_ticket, vec![]).jump_to(tc(1, 54, 0)),
            Shot::new("Write", 12.4, "3 · TICKET", draw_write, vec![
                sub(4.1, 6.7, Michel, "Just the session list, Claude. Nothing else."),
                heading(8.7, 12.1, "Claude changes only that.", "Unlike Michel’s last PR."),
            ]),
            // 8 · Publish.
            Shot::new("Publish", 12.9, "3 · PUBLISH", draw_publish, vec![
                heading(3.6, 7.0, "Works with GitLab. And GitHub.", "We don’t judge."),
                line(9.9, 12.6, "Refined. Officially.", ""),
            ]),
            // 9 · Before and after.
            Shot::new("BeforeAfter", 6.4, "BEFORE / AFTER", draw_split, vec![
                sub(2.0, 6.1, Marcel, "So… what was this ticket about again?"),
            ]),
        ];
        let mut video = Self {
            media,
            intro: Intro { seconds: 4.0, title },
            shots,
            wall: WallShot { seconds: 5.0, wall: wall::Wall::new(WIDTH as u32, VIEW_H as u32), timecode: 0.0 },
            outro: Outro { seconds: 4.0 },
        };
        // The camera keeps running between shots, except where it jumps.
        let mut at = 0.0;
        for shot in &mut video.shots {
            if let Some(to) = shot.jump_to {
                at = to;
            }
            shot.timecode = at;
            at += shot.seconds + if shot.cut.is_some() { MARCEL_EXPLAINS } else { 0.0 };
        }
        video.wall.timecode = at;
        video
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
        scenes.push(&self.wall);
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
