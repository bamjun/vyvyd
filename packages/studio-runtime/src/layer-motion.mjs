export const STUDIO_MOTION_PROPERTIES = Object.freeze(['x', 'y', 'width', 'height', 'rotation', 'scale', 'opacity']);
export const MAX_STUDIO_KEYFRAMES = 60;
const MAX_FRAME = 18000;
const MAX_LAYERS = 220;
const ID = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const forbiddenIds = new Set(['__proto__', 'constructor', 'prototype']);
const easingModes = ['linear', 'ease-in-out', 'hold'];
const blendModes = ['normal', 'screen', 'add', 'multiply'];
const fail = (message) => {throw new TypeError(message);};

function readObject(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length
    || (keys && Object.keys(value).some((key) => !keys.includes(key)))) fail(`${label} 형식이 올바르지 않습니다.`);
  return value;
}

function number(value, min, max, label, whole = false) {
  if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isSafeInteger(value))) {
    fail(`${label} 값은 ${min}~${max} 범위여야 합니다.`);
  }
  return value;
}

function color(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) fail('효과 색상은 #RRGGBB 형식이어야 합니다.');
  return value.toLowerCase();
}

function effectSettings(value) {
  const input = readObject(value, ['blend', 'glow', 'particles', 'mask'], '레이어 효과');
  const effects = {};
  if (input.blend !== undefined) {
    if (!blendModes.includes(input.blend)) fail('지원하지 않는 블렌딩 모드입니다.');
    effects.blend = input.blend;
  }
  if (input.glow !== undefined) {
    const glow = readObject(input.glow, ['color', 'radius', 'strength'], '글로우');
    effects.glow = {color: color(glow.color), radius: number(glow.radius, 0, 100, '글로우 반경'),
      strength: number(glow.strength, 0, 1, '글로우 강도')};
  }
  if (input.particles !== undefined) {
    const particles = readObject(input.particles, ['color', 'count', 'size', 'speed'], '파티클');
    effects.particles = {color: color(particles.color), count: number(particles.count, 1, 48, '파티클 수', true),
      size: number(particles.size, 1, 20, '파티클 크기'), speed: number(particles.speed, 0, 3, '파티클 속도')};
  }
  if (input.mask !== undefined) {
    const mask = readObject(input.mask, ['shape', 'x', 'y', 'width', 'height'], '마스크');
    if (!['rectangle', 'ellipse'].includes(mask.shape)) fail('마스크 모양은 사각형 또는 타원이어야 합니다.');
    effects.mask = {shape: mask.shape, x: number(mask.x, 0, 100, '마스크 X'), y: number(mask.y, 0, 100, '마스크 Y'),
      width: number(mask.width, 1, 100, '마스크 너비'), height: number(mask.height, 1, 100, '마스크 높이')};
  }
  return effects;
}

function readKeyframes(input, property) {
  if (!Array.isArray(input) || input.length > MAX_STUDIO_KEYFRAMES) fail('속성당 키프레임은 최대 60개입니다.');
  const frames = new Set();
  const [min, max] = property === 'opacity' ? [0, 1] : [-100000, 100000];
  return Array.from(input, (keyframe) => {
    const point = readObject(keyframe, ['frame', 'value', 'easing'], '키프레임');
    const frame = number(point.frame, 0, MAX_FRAME - 1, '키프레임 위치', true);
    if (frames.has(frame)) fail('같은 속성에 프레임 위치가 겹치는 키프레임이 있습니다.');
    frames.add(frame);
    const value = number(point.value, min, max, '키프레임');
    if (['width', 'height', 'scale'].includes(property) && value <= 0) fail('크기 키프레임 값은 0보다 커야 합니다.');
    if (point.easing !== undefined && !easingModes.includes(point.easing)) fail('지원하지 않는 키프레임 보간입니다.');
    return {frame, value, ...(point.easing && point.easing !== 'linear' ? {easing: point.easing} : {})};
  }).sort((left, right) => left.frame - right.frame);
}

export function validateLayerMotion(value, registry) {
  const input = readObject(value, null, '타임라인');
  const entries = Object.entries(input);
  if (entries.length > MAX_LAYERS) fail('타임라인 레이어가 너무 많습니다.');
  const definitions = registry && new Map(registry.map((layer) => [layer.id, layer]));
  const result = {};
  for (const [id, value] of entries) {
    if (!ID.test(id) || forbiddenIds.has(id)) fail('타임라인 레이어 ID가 올바르지 않습니다.');
    const definition = definitions?.get(id);
    if (definitions && !definition) fail(`등록되지 않은 타임라인 레이어입니다 (${id}).`);
    const entry = readObject(value, ['startFrame', 'endFrame', 'tracks', 'effects'], '레이어 타임라인');
    const start = entry.startFrame === undefined ? 0 : number(entry.startFrame, 0, MAX_FRAME - 1, '레이어 시작', true);
    const end = entry.endFrame === undefined ? undefined : number(entry.endFrame, start + 1, MAX_FRAME, '레이어 종료', true);
    const tracks = {};
    if (entry.tracks !== undefined) {
      const source = readObject(entry.tracks, STUDIO_MOTION_PROPERTIES, '키프레임 속성');
      for (const [property, points] of Object.entries(source)) {
        if (definition && !definition.editable.includes(property)) fail(`${definition.label} 레이어의 ${property} 키프레임을 편집할 수 없습니다.`);
        const track = readKeyframes(points, property);
        if (track.length) tracks[property] = track;
      }
    }
    const effects = entry.effects === undefined ? {} : effectSettings(entry.effects);
    const motion = {...(start ? {startFrame: start} : {}), ...(end === undefined ? {} : {endFrame: end}),
      ...(Object.keys(tracks).length ? {tracks} : {}), ...(Object.keys(effects).length ? {effects} : {})};
    if (Object.keys(motion).length) result[id] = motion;
  }
  return result;
}

export function evaluateKeyframeTrack(track, frame, fallback) {
  if (!track?.length) return fallback;
  const first = track[0];
  if (frame <= first.frame) return first.value;
  const index = track.findIndex((point) => point.frame > frame);
  if (index === -1) return track[track.length - 1].value;
  const previous = track[index - 1];
  const next = track[index];
  if (previous.easing === 'hold') return previous.value;
  const ratio = (frame - previous.frame) / (next.frame - previous.frame);
  const progress = previous.easing === 'ease-in-out' ? ratio * ratio * (3 - 2 * ratio) : ratio;
  return previous.value + (next.value - previous.value) * progress;
}

export function evaluateLayerOverrides(layers, motion, frame) {
  let result = layers;
  for (const [id, {tracks}] of Object.entries(motion)) {
    if (!tracks || !Object.keys(tracks).length) continue;
    if (result === layers) result = {...layers};
    result[id] = {...layers?.[id], ...Object.fromEntries(Object.entries(tracks).map(([property, track]) =>
      [property, evaluateKeyframeTrack(track, frame)]))};
  }
  return result;
}

export function layerFrameRange(motion, compositionLength) {
  return {start: motion?.startFrame ?? 0, end: Math.min(motion?.endFrame ?? compositionLength, compositionLength)};
}

function particleRandom(id, index) {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (index + 1), 1597334677);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function particleStyle(id, {color, count, size, speed}, seconds) {
  return Array.from({length: count}, (_, index) => {
    const x = particleRandom(id, index * 4);
    const phase = (particleRandom(id, index * 4 + 1) + seconds * speed * (0.07 + x * 0.09)) % 1;
    const radius = size * (0.7 + particleRandom(id, index * 4 + 2) * 0.65);
    const offset = 100 - phase * 100;
    const alpha = Math.round(170 + 85 * particleRandom(id, index * 4 + 3)).toString(16);
    return `radial-gradient(circle ${radius.toFixed(2)}px at ${(x * 100).toFixed(2)}% ${offset.toFixed(2)}%, ${color}${alpha} 12%, transparent 100%)`;
  }).join(',');
}

export function renderLayerMotionCss(motion, frame, {fps, durationInFrames}) {
  const rules = [];
  for (const [id, entry] of Object.entries(motion)) {
    if (!ID.test(id)) continue;
    const {start, end} = layerFrameRange(entry, durationInFrames);
    const selector = `[data-layer-id="${id}"]`;
    if (frame < start || frame >= end) {
      rules.push(`${selector}{visibility:hidden!important;opacity:0!important;pointer-events:none!important}`);
      continue;
    }
    const {blend, glow, particles, mask} = entry.effects ?? {};
    const declarations = [];
    if (blend) declarations.push(`mix-blend-mode:${blend === 'add' ? 'plus-lighter' : blend}!important`);
    if (glow?.strength && glow.radius) {
      const alpha = Math.round(glow.strength * 255).toString(16).padStart(2, '0');
      declarations.push(`filter:drop-shadow(0 0 ${glow.radius}px ${glow.color}${alpha})!important`);
    }
    if (mask) {
      const {x, y, width, height} = mask;
      const geometry = mask.shape === 'ellipse'
        ? `ellipse(${width / 2}% ${height / 2}% at ${x + width / 2}% ${y + height / 2}%)`
        : `inset(${y}% ${100 - x - width}% ${100 - y - height}% ${x}%)`;
      declarations.push(`clip-path:${geometry}!important`);
    }
    if (declarations.length) rules.push(`${selector}{${declarations.join(';')}}`);
    if (particles) {
      // An inline/authored positioning rule takes precedence over the fallback.
      rules.push(`:where(${selector}){position:relative}`,
        `${selector}::after{content:"";display:block;position:absolute;inset:0;pointer-events:none;background-image:${particleStyle(id, particles, (frame - start) / fps)}}`);
    }
  }
  return rules.join('\n');
}
