//! "The real thing": the real app screens on a 3D wall, tilted about 45°, rendered with
//! `fframes::three_d` on the CPU. The camera glides along the screens in the order of the flow
//! and each screen lights up green when the camera reaches it.
//!
//! The screens are `media/wall/*.png`: 1920x1080 screenshots of the app in demo mode, made by
//! `pnpm record:demo` (scripts/record-demo.ts).

// Colors are hex numbers, as in three.js: `0x1ad778`.
#![allow(clippy::unreadable_literal)]

use std::sync::Arc;

use fframes::three_d::{
    Bloom, Camera, Geometry, Material, Node, NodeId, Renderer, Rgb, Scene, Texture, ToneMapping, deg,
    vec3,
};

/// The screens in the order of the flow.
const SCREENS: [&[u8]; 5] = [
    include_bytes!("../media/wall/talk.png"),
    include_bytes!("../media/wall/wait.png"),
    include_bytes!("../media/wall/q.png"),
    include_bytes!("../media/wall/ticket.png"),
    include_bytes!("../media/wall/done.png"),
];

/// A screen is 1.92 x 1.08 meters, the next one starts `STEP` further along X.
const SCREEN_W: f32 = 1.92;
const SCREEN_H: f32 = 1.08;
const STEP: f32 = 2.3;

pub struct Wall {
    scene: Scene,
    screens: Vec<NodeId>,
    frames: Vec<NodeId>,
    textures: Vec<Arc<Texture>>,
    renderer: Renderer,
}

impl std::fmt::Debug for Wall {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Wall").finish_non_exhaustive()
    }
}

impl Wall {
    /// The wall for a picture of `width` x `height` pixels.
    pub fn new(width: u32, height: u32) -> Self {
        let mut scene = Scene::new();
        let textures: Vec<Arc<Texture>> = SCREENS
            .iter()
            .map(|png| Arc::new(Texture::decode(png).expect("media/wall: a PNG")))
            .collect();
        let mut screens = Vec::new();
        let mut frames = Vec::new();
        for (i, texture) in textures.iter().enumerate() {
            let x = i as f32 * STEP;
            // The screens lie on the floor, facing up, the top of the screen away from the camera.
            let frame = scene.add(
                Node::mesh(Geometry::plane(SCREEN_W + 0.05, SCREEN_H + 0.05), Material::glow(0x1ad778, 0.0))
                    .at(x, -0.004, 0.0)
                    .rotate_x(deg(-90.0)),
            );
            let screen = scene.add(
                Node::mesh(Geometry::plane(SCREEN_W, SCREEN_H), Material::unlit(0xffffff).map(texture.clone()))
                    .at(x, 0.0, 0.0)
                    .rotate_x(deg(-90.0)),
            );
            frames.push(frame);
            screens.push(screen);
        }
        let renderer = Renderer::new(width, height)
            .cpu()
            .tone_mapping(ToneMapping::Neutral)
            .bloom(Bloom { strength: 0.55, radius: 0.45, threshold: 0.95 });
        Self { scene, screens, frames, textures, renderer }
    }

    /// The wall `p` (0..1) of the way along the glide.
    pub fn render(&self, p: f32) -> fframes::media::ImageData<'static> {
        let (scene, camera) = self.pose(p);
        self.renderer.render(&scene, &camera)
    }

    /// Straight RGBA pixels of [`Wall::render`], for timing and stills.
    pub fn render_rgba(&self, p: f32) -> Vec<u8> {
        let (scene, camera) = self.pose(p);
        self.renderer.render_pixels(&scene, &camera).to_straight_rgba()
    }

    fn pose(&self, p: f32) -> (Scene, Camera) {
        let mut scene = self.scene.clone();
        // From a little before the first screen to the last one.
        let along = -0.7 * STEP + p * (SCREENS.len() as f32 - 0.3) * STEP;
        for (i, (&screen, &frame)) in self.screens.iter().zip(&self.frames).enumerate() {
            let x = i as f32 * STEP;
            // 0 far ahead of the camera, 1 once the camera has reached it.
            let lit = ((along - x) / (STEP * 0.6) + 1.0).clamp(0.0, 1.0);
            let lit = lit * lit * (3.0 - 2.0 * lit);
            if let Some(material) = scene[frame].material_mut() {
                // A dull edge until the camera gets there, then it lights up green.
                *material = if lit > 0.01 {
                    Material::glow(Rgb::hex(0x1d3c46).lerp(Rgb::hex(0x1ad778), lit), 0.3 + 0.8 * lit)
                } else {
                    Material::unlit(0x1d3c46)
                };
            }
            if let Some(material) = scene[screen].material_mut() {
                let v = 0.55 + 0.6 * lit;
                *material = Material::unlit(Rgb::srgb(v * 0.92, v, v * 0.95))
                    .map(self.textures[i].clone());
            }
        }
        // The camera looks a little ahead, and settles on the last screen.
        let target = vec3(along + 1.0 - p, 0.0, -0.2);
        let camera = Camera::perspective(32.0).orbit(target, 4.2, -35.0, 42.0);
        (scene, camera)
    }
}
