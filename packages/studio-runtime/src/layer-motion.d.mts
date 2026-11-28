import type {StudioLayerDefinition} from './layer-editor.mjs';

export type StudioMotionProperty = 'x' | 'y' | 'width' | 'height' | 'rotation' | 'scale' | 'opacity';
export type StudioKeyframeEasing = 'linear' | 'ease-in-out' | 'hold';
export type StudioKeyframe = {frame: number; value: number; easing?: StudioKeyframeEasing};
export type StudioBlendMode = 'normal' | 'screen' | 'add' | 'multiply';
export type StudioLayerEffects = {
  blend?: StudioBlendMode;
  glow?: {color: string; radius: number; strength: number};
  particles?: {color: string; count: number; size: number; speed: number};
  mask?: {shape: 'rectangle' | 'ellipse'; x: number; y: number; width: number; height: number};
};
export type StudioLayerMotion = {
  startFrame?: number;
  endFrame?: number;
  tracks?: Partial<Record<StudioMotionProperty, StudioKeyframe[]>>;
  effects?: StudioLayerEffects;
};
export type StudioLayerMotionMap = Record<string, StudioLayerMotion>;
export const STUDIO_MOTION_PROPERTIES: readonly StudioMotionProperty[];
export const MAX_STUDIO_KEYFRAMES: number;
export function validateLayerMotion(input: unknown, registry?: StudioLayerDefinition[]): StudioLayerMotionMap;
export function evaluateKeyframeTrack(track: StudioKeyframe[] | undefined, frame: number): number | undefined;
export function evaluateKeyframeTrack(track: StudioKeyframe[] | undefined, frame: number, fallback: number): number;
export function evaluateLayerOverrides(layers: Record<string, unknown> | undefined, motion: StudioLayerMotionMap, frame: number): Record<string, unknown> | undefined;
export function layerFrameRange(motion: StudioLayerMotion | undefined, compositionLength: number): {start: number; end: number};
