import { z } from 'zod';

// Shot library ids (ARCHITECTURE §8 v1.6, ADR 21). The motion itself is implemented in packages/compositions; the ids
// live here so the storyboard step can pick them and the schema can validate a storyboard without the renderer.
// Recipes are ported from video-shotcraft (Apache-2.0, see THIRD_PARTY_NOTICES.md); the source card is named per id.

/** How a scene's hero element (footage panel, badge, logo, CTA pill) enters. */
export const ENTRANCE_SHOTS = [
  'settle', // glass-pill settle: 1.25× and blurred → 1× in 20 f
  'frame-drop', // brand-frame-snap: brand frame grows from the edges, the panel springs up into it
  'hinge-up', // overhead tilt-reveal: the panel hinges up about its bottom edge, small overshoot
  'lift', // contact-shadow-lift: the panel rises off the page while its shadow grows
  'rise-unblur', // list-reveal: scale 0.82 → 1, rise and unblur with a soft back-out
  'drop-in', // row-embed: drops from above, flattens and clicks into place
  'trace-in', // draw-svg-trace: a stroke draws one lap around the panel, then the content inks in
] as const;

/** How the camera moves over footage between the scene's zoom keyframes (and while it holds). */
export const CAMERA_SHOTS = [
  'glide', // PageCam push with bezier(0.33, 0, 0.15, 1), then a calm +3 % drift
  'breath', // PageCam establish + breath: push, then a ±0.5 % breath while holding
  'flyover', // cursor-flyover: the view pulls out 8 % mid-flight between boxes
  'punch', // crash-zoom-punch (toned): small wind-back, fast log-space push, one damped rebound
  'jump-in', // jump-cut-punch-in: hard steps toward the box with a 2 f darken tick
  'parallax', // multiplane: slow lateral pan of the footage over a slower background layer
  'freeze-annotate', // speed-ramp freeze-annotate: footage freezes on the key still, a circle draws round the box
  'crane', // crane-rise-reveal: the camera pulls back on bezier(0.2, 0, 0.25, 1) with zero start speed
] as const;

/** How headline, caption and CTA text reveals. Only opacity and transforms change, never the layout. */
export const TEXT_REVEALS = [
  'blur-rise', // blur-slide: word by word, rise + unblur, 4 f/word
  'mask-rise', // split-text-stagger: units rise from a mask with a 10 % overshoot
  'letterpress', // paper-title-card: words pressed in, scale 1.28 → 1 and blur 7 → 0
  'marker', // marker-underline-title: the title settles, then a marker stroke wipes under one keyword
  'type-on', // typewriter: 2 f/char type-on with a caret, no easing
  'read-along', // karaoke-fill-sync: words fill from a ghost at reading speed
  'scale-in', // TextReveal "scale": per word from 1.6× with blur
  'drop', // TextReveal "drop": per unit drop from above with an overshoot
] as const;

/** How a scene replaces the previous one. */
export const TRANSITIONS = [
  'cut', // hard cut (the entrance animations carry the change)
  'flash', // FlashCut: warm radial bloom 0 → 0.85 → 0 over 10 f straddling the cut
  'portal', // mask-wipe portal: the next scene grows out of a window in the middle
  'push-up', // bottom-push-stack-wipe: the next scene shoves the previous one up
  'iris', // circle-match-iris (generic): a circle opens from the focus point
  'diagonal-wipe', // theme-sweep: a 15° slanted edge sweeps across
  'barn-door', // barn-door-split: the previous scene splits into two doors
  // Q2 (render-time levels only, never picked by the storyboard step; see STORYBOARD_TRANSITIONS):
  'crossfade', // the next scene fades in over the previous one in 12 f ('fewer' transitions)
  'whip', // shot-transitions B whip-pan (brake): both scenes pan sideways, 70 % of the way in 30 % of the time
  'slide-over', // bottom-push-stack-wipe, sideways: the next scene slides over while the previous one recedes
  'sweep-cut', // transition-hidden-cut A invisible-cut: a soft dark foreground sweeps past, the cut hides behind it
  'light-leak', // transition-hidden-cut C light-leak-burn: a warm leak sweeps diagonally, the cut sits at its peak
  'blinds', // wipe-transitions blinds-slice (flat): eight vertical slats open in a quickening wave
  'clock-wipe', // wipe-transitions clock-wipe: a hand sweeps clockwise from 12 o'clock
  'card-flip', // card-flip-reveal: the previous scene turns away on the Y axis, the next one turns in with a small overshoot
  'zoom-through', // the previous scene pushes past the camera and fades, the next one settles from 0.86×
  'split-open', // the next scene opens from a vertical seam in the middle while it settles from 1.06×
] as const;

/** The transitions the storyboard step picks from (the Q1 set): the Q2 ones exist for the render-time levels only. */
export const STORYBOARD_TRANSITIONS: readonly TransitionShot[] = [
  'cut',
  'flash',
  'portal',
  'push-up',
  'iris',
  'diagonal-wipe',
  'barn-door',
];

export const EntranceShotSchema = z.enum(ENTRANCE_SHOTS);
export type EntranceShot = z.infer<typeof EntranceShotSchema>;
export const CameraShotSchema = z.enum(CAMERA_SHOTS);
export type CameraShot = z.infer<typeof CameraShotSchema>;
export const TextRevealSchema = z.enum(TEXT_REVEALS);
export type TextReveal = z.infer<typeof TextRevealSchema>;
export const TransitionShotSchema = z.enum(TRANSITIONS);
export type TransitionShot = z.infer<typeof TransitionShotSchema>;

/**
 * Footage framing for a showcase: in a card with the caption below, or full-bleed (16:9 outputs of landscape
 * footage) with the caption on a solid band over the emptier side of the view.
 */
export const FramingSchema = z.enum(['framed', 'bleed']);
export type Framing = z.infer<typeof FramingSchema>;

/**
 * Whole-video transition level (Q2, replaces the UX3.1 motion level), chosen after seeing a result, applied at render
 * time: 'default' is the storyboard as saved; 'varied' is the former bold motion (cuts on the music beat,
 * higher-energy recipes, zoom pushed a little further within the 1.3× upscale cap, faster transitions) with the
 * whole transition pool and never the same transition twice in a row; 'fewer' keeps only cuts and short crossfades
 * and gentle camera moves. A default storyboard leaves `Storyboard.transitions` out, so its hashes never change.
 */
export const TransitionLevelSchema = z.enum(['fewer', 'default', 'varied']);
export type TransitionLevel = z.infer<typeof TransitionLevelSchema>;

export const ShotChoiceSchema = z
  .object({
    entrance: EntranceShotSchema,
    /** Showcase scenes with footage only. */
    camera: CameraShotSchema.optional(),
    text: TextRevealSchema,
    /** Transition into this scene from the previous one (ignored on the first scene). */
    transition: TransitionShotSchema,
    framing: FramingSchema.optional(),
    /** Where the caption sits over full-bleed footage (chosen from frame text density). */
    captionBand: z.enum(['top', 'bottom']).optional(),
    /**
     * Set by the render step's 'varied' plan only (never saved): the transition into this scene plays faster and its
     * camera pushes further in. The cover scene never gets it.
     */
    level: z.literal('varied').optional(),
  })
  .refine((shot) => shot.captionBand === undefined || shot.framing === 'bleed', {
    error: 'captionBand needs framing "bleed"',
    path: ['captionBand'],
  });
export type ShotChoice = z.infer<typeof ShotChoiceSchema>;

/**
 * Energy of each recipe: 'close' storyboards pick only calm ones, 'creative' ones may use all (PRD F-15). Full-frame
 * accents (flash, punch) count toward the shotcraft R4 limit and are used at most once per video.
 */
export const BOLD_SHOTS: ReadonlySet<string> = new Set([
  'frame-drop',
  'hinge-up',
  'drop-in',
  'punch',
  'jump-in',
  'scale-in',
  'drop',
  'flash',
  'barn-door',
  'portal',
]);
export const ONCE_PER_VIDEO: ReadonlySet<string> = new Set([
  'flash',
  'punch',
  'freeze-annotate',
  'light-leak',
]);

/** Text reveals that read well on long captions (word or line paced); the rest are for short headlines. */
export const CAPTION_REVEALS: readonly TextReveal[] = [
  'blur-rise',
  'mask-rise',
  'read-along',
  'type-on',
  'drop',
];
export const HEADLINE_REVEALS: readonly TextReveal[] = [
  'blur-rise',
  'mask-rise',
  'letterpress',
  'marker',
  'type-on',
  'scale-in',
  'drop',
];
/** The CTA scene's text reveals: no marker and no type-on, so the call to action reads at once (T24). */
export const CTA_REVEALS: readonly TextReveal[] = ['blur-rise', 'mask-rise', 'drop', 'scale-in'];

/**
 * Recipes in the shot library (PRD F-6 asks for 20–30; Q2's ten transitions make 39, BACKLOG Doc sync). `cut` is not
 * a recipe.
 */
export const SHOT_RECIPE_COUNT =
  ENTRANCE_SHOTS.length + CAMERA_SHOTS.length + TEXT_REVEALS.length + TRANSITIONS.length - 1;
