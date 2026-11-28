import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateKeyframeTrack, evaluateLayerOverrides, renderLayerMotionCss, validateLayerMotion} from '../packages/studio-runtime/src/layer-motion.mjs';

const registry = [{id: 'figure', type: 'media', label: '캐릭터', editable: ['x', 'opacity'], defaults: {x: 0, opacity: 1}}];

test('motion normalizes ordering and interpolates numeric overrides without mutating authored values', () => {
  const motion = validateLayerMotion({figure: {tracks: {x: [
    {frame: 12, value: 36}, {frame: 0, value: 0, easing: 'hold'}, {frame: 4, value: 4, easing: 'ease-in-out'},
  ]}}}, registry);
  const track = motion.figure.tracks.x;
  assert.deepEqual(track.map((point) => point.frame), [0, 4, 12]);
  assert.equal(evaluateKeyframeTrack(track, 3), 0);
  assert.equal(evaluateKeyframeTrack(track, 6), 9);
  assert.equal(evaluateKeyframeTrack(track, 12), 36);
  assert.equal(evaluateKeyframeTrack(track, 30), 36);
  const layers = {figure: {x: 200, y: 12}};
  assert.deepEqual(evaluateLayerOverrides(layers, motion, 8), {figure: {x: 20, y: 12}});
  assert.deepEqual(layers, {figure: {x: 200, y: 12}});
});

test('motion rejects incompatible, duplicate and out-of-range controls', () => {
  assert.throws(() => validateLayerMotion({absent: {startFrame: 1}}, registry), /등록되지/);
  assert.throws(() => validateLayerMotion({figure: {tracks: {y: [{frame: 0, value: 4}]}}}, registry), /키프레임/);
  assert.throws(() => validateLayerMotion({figure: {tracks: {x: [{frame: 0, value: 4}, {frame: 0, value: 8}]}}}, registry), /겹치는/);
  assert.throws(() => validateLayerMotion({figure: {startFrame: 4, endFrame: 4}}, registry), /종료/);
  assert.throws(() => validateLayerMotion({figure: {effects: {glow: {color: '#f00', radius: 10, strength: 1}}}}, registry), /색상/);
});

test('visibility boundaries and particle positions are deterministic regardless of seek order', () => {
  const motion = validateLayerMotion({figure: {startFrame: 1, endFrame: 6, effects: {blend: 'add',
    glow: {color: '#FF0000', strength: 0.5, radius: 4},
    mask: {shape: 'ellipse', x: 20, y: 10, width: 60, height: 80},
    particles: {color: '#ffffff', count: 3, size: 4, speed: 2},
  }}}, registry);
  const composition = {durationInFrames: 6, fps: 4};
  assert.match(renderLayerMotionCss(motion, 0, composition), /visibility:hidden/);
  assert.match(renderLayerMotionCss(motion, 6, composition), /visibility:hidden/);
  const first = renderLayerMotionCss(motion, 1, composition);
  const last = renderLayerMotionCss(motion, 5, composition);
  assert.match(first, /mix-blend-mode:plus-lighter/);
  assert.match(first, /drop-shadow\(0 0 4px #ff000080\)/);
  assert.match(first, /ellipse\(30% 40% at 50% 50%\)/);
  assert.equal((first.match(/radial-gradient/g) ?? []).length, 3);
  assert.notEqual(first, last);
  assert.equal(renderLayerMotionCss(motion, 1, composition), first);
  const normal = validateLayerMotion({figure: {effects: {blend: 'normal'}}}, registry);
  assert.match(renderLayerMotionCss(normal, 1, composition), /mix-blend-mode:normal/);
});
