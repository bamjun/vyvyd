import {useState, type ReactNode} from 'react';
import {Diamond, Plus, Trash2} from 'lucide-react';
import {
  MAX_STUDIO_KEYFRAMES, STUDIO_MOTION_PROPERTIES, evaluateKeyframeTrack, layerFrameRange,
  type StudioBlendMode, type StudioKeyframe, type StudioLayerMotion, type StudioLayerMotionMap, type StudioMotionProperty,
} from '../../../packages/studio-runtime/src/layer-motion.mjs';
import {getEffectiveLayerValues, parseLayerNumber, type StudioLayerDefinition} from '../../../packages/studio-runtime/src/layer-editor.mjs';

const inputClass = 'mt-1 w-full rounded-lg border border-white/10 bg-[#121318] px-2.5 py-1.5 text-sm text-white focus:border-purple-400 focus:outline-none disabled:opacity-40';
const buttonClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-400 disabled:cursor-not-allowed disabled:opacity-40';
const propertyLabels: Record<StudioMotionProperty, string> = {
  x: '가로 위치', y: '세로 위치', width: '너비', height: '높이', rotation: '회전', scale: '배율', opacity: '불투명도',
};
const emptyMotion: StudioLayerMotion = {};
const emptyKeys: StudioKeyframe[] = [];

function MotionNumber({label, value, min, max, step = 1, commitOnBlur = false, valid = () => true, onChange}: {
  label: string; value: number; min: number; max: number; step?: number | 'any'; commitOnBlur?: boolean;
  valid?: (value: number) => boolean; onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string) => {
    const number = Number(text);
    return text !== '' && Number.isFinite(number) && number >= min && number <= max
      && (step !== 1 || Number.isInteger(number)) && valid(number) ? number : null;
  };
  const update = (text: string) => {
    const number = parse(text);
    if (number !== null && number !== value) onChange(number);
  };
  const invalid = draft !== null && parse(draft) === null;
  return <label className="block text-xs text-gray-400">{label}
    <input type="number" aria-label={label} value={draft ?? value} min={min} max={max} step={step} aria-invalid={invalid}
      className={`${inputClass} ${invalid ? 'border-amber-400/60' : ''}`}
      onChange={(event) => {setDraft(event.target.value); if (!commitOnBlur) update(event.target.value);}}
      onBlur={(event) => {if (commitOnBlur) update(event.target.value); setDraft(null);}}
      onKeyDown={(event) => {if (event.key === 'Enter') event.currentTarget.blur();}} />
  </label>;
}

function MotionColor({label, value, onChange}: {label: string; value: string; onChange: (value: string) => void}) {
  return <label className="block text-xs text-gray-400">{label}
    <span className="mt-1 flex items-center gap-2">
      <input type="color" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}
        className="h-8 w-10 rounded border border-white/10 bg-[#121318] p-0.5 disabled:opacity-40" />
      <span className="font-mono text-gray-200">{value.toUpperCase()}</span>
    </span>
  </label>;
}

function EffectToggle({label, checked, onChange, children}: {label: string; checked: boolean; onChange: (checked: boolean) => void; children?: ReactNode}) {
  return <div className="min-w-0 rounded-lg border border-white/10 px-3 py-2">
    <label className="inline-flex items-center gap-2 text-xs text-gray-200">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />{label}
    </label>
    {checked && <div className="mt-2 grid grid-cols-2 gap-2">{children}</div>}
  </div>;
}

function LayerEffects({motion, onChange}: {motion: StudioLayerMotion; onChange: (motion: StudioLayerMotion) => void}) {
  const {effects = {}} = motion;
  const {glow, particles, mask} = effects;
  const replace = (patch: Partial<NonNullable<StudioLayerMotion['effects']>>) => onChange({...motion, effects: {...effects, ...patch}});
  return <section className="space-y-3" aria-label="레이어 효과">
    <h4 className="text-sm font-medium text-white">레이어 효과</h4>
    <label className="block text-xs text-gray-400">블렌딩 모드
      <select aria-label="블렌딩 모드" className={inputClass} value={effects.blend ?? ''}
        onChange={(event) => replace({blend: event.target.value ? event.target.value as StudioBlendMode : undefined})}>
        <option value="">디자인 기본값</option>
        <option value="normal">Normal</option><option value="screen">Screen</option>
        <option value="add">Add</option><option value="multiply">Multiply</option>
      </select>
    </label>
    <div className="grid gap-2 sm:grid-cols-2">
      <EffectToggle label="글로우" checked={Boolean(glow)} onChange={(enabled) => replace({glow: enabled ? {color: '#baff3c', radius: 12, strength: 0.7} : undefined})}>
        {glow && <>
          <div className="col-span-2"><MotionColor label="글로우 색상" value={glow.color} onChange={(color) => replace({glow: {...glow, color}})} /></div>
          <MotionNumber label="글로우 반경 (px)" value={glow.radius} min={0} max={100} step={0.1} onChange={(radius) => replace({glow: {...glow, radius}})} />
          <MotionNumber label="글로우 강도" value={glow.strength} min={0} max={1} step={0.01} onChange={(strength) => replace({glow: {...glow, strength}})} />
        </>}
      </EffectToggle>
      <EffectToggle label="파티클" checked={Boolean(particles)} onChange={(enabled) => replace({particles: enabled ? {color: '#baff3c', count: 18, size: 4, speed: 1} : undefined})}>
        {particles && <>
          <div className="col-span-2"><MotionColor label="파티클 색상" value={particles.color} onChange={(color) => replace({particles: {...particles, color}})} /></div>
          <MotionNumber label="파티클 개수" value={particles.count} min={1} max={48} onChange={(count) => replace({particles: {...particles, count}})} />
          <MotionNumber label="파티클 크기 (px)" value={particles.size} min={1} max={20} step={0.1} onChange={(size) => replace({particles: {...particles, size}})} />
          <MotionNumber label="파티클 속도" value={particles.speed} min={0} max={3} step={0.1} onChange={(speed) => replace({particles: {...particles, speed}})} />
        </>}
      </EffectToggle>
      <EffectToggle label="마스크" checked={Boolean(mask)} onChange={(enabled) => replace({mask: enabled ? {shape: 'rectangle', x: 10, y: 10, width: 80, height: 80} : undefined})}>
        {mask && <>
          <label className="col-span-2 block text-xs text-gray-400">마스크 형태
            <select aria-label="마스크 형태" className={inputClass} value={mask.shape} onChange={(event) => replace({mask: {...mask, shape: event.target.value as typeof mask.shape}})}>
              <option value="rectangle">사각형</option><option value="ellipse">타원</option>
            </select>
          </label>
          <MotionNumber label="마스크 가로 위치 (%)" value={mask.x} min={0} max={100} step={0.1} onChange={(x) => replace({mask: {...mask, x}})} />
          <MotionNumber label="마스크 세로 위치 (%)" value={mask.y} min={0} max={100} step={0.1} onChange={(y) => replace({mask: {...mask, y}})} />
          <MotionNumber label="마스크 너비 (%)" value={mask.width} min={1} max={100} step={0.1} onChange={(width) => replace({mask: {...mask, width}})} />
          <MotionNumber label="마스크 높이 (%)" value={mask.height} min={1} max={100} step={0.1} onChange={(height) => replace({mask: {...mask, height}})} />
        </>}
      </EffectToggle>
    </div>
  </section>;
}

type Props = {
  registry: StudioLayerDefinition[];
  edits: Record<string, unknown>;
  layerMotion: StudioLayerMotionMap | undefined;
  frame: number;
  durationInFrames: number;
  fps: number;
  selectedLayerId: string | null;
  selectedLocked: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
  onSeek: (frame: number) => void;
  onChange: (id: string, motion: StudioLayerMotion) => void;
  onBeginInteraction: () => void;
  onEndInteraction: () => void;
};

export default function StudioTimelinePanel({registry, edits, layerMotion, frame, durationInFrames, fps, selectedLayerId, selectedLocked, disabled, onSelect, onSeek, onChange, onBeginInteraction, onEndInteraction}: Props) {
  const [trackSelection, setTrackSelection] = useState<{id: string; property: StudioMotionProperty; key?: number}>();
  const lastFrame = durationInFrames - 1;
  const currentFrame = Math.max(0, Math.min(lastFrame, frame));
  const selected = registry.find((layer) => layer.id === selectedLayerId);
  const motion = selected ? layerMotion?.[selected.id] ?? emptyMotion : emptyMotion;
  const properties = selected ? STUDIO_MOTION_PROPERTIES.filter((property) => selected.editable.includes(property)) : [];
  const selectedTrack = selected?.id === trackSelection?.id ? trackSelection : undefined;
  const property = selectedTrack && properties.includes(selectedTrack.property) ? selectedTrack.property : properties[0];
  const keys = property ? motion.tracks?.[property] ?? emptyKeys : emptyKeys;
  const frameAtKey = selectedTrack?.key !== undefined && currentFrame === Math.min(lastFrame, selectedTrack.key) ? selectedTrack.key : currentFrame;
  const focusedKey = keys.find((key) => key.frame === frameAtKey);
  const exactKey = keys.find((key) => key.frame === currentFrame);
  const focusedProperty = (id: string, nextProperty: StudioMotionProperty, key?: number) => setTrackSelection({id, property: nextProperty, key});
  const seek = (nextFrame: number) => onSeek(Math.max(0, Math.min(lastFrame, nextFrame)));
  const seekKey = (id: string, nextProperty: StudioMotionProperty, key: number) => {
    onSelect(id);
    focusedProperty(id, nextProperty, key);
    seek(key);
  };
  const change = (next: StudioLayerMotion) => {if (selected) onChange(selected.id, next);};
  const writeKeys = (next: StudioKeyframe[]) => {
    if (!property) return;
    const tracks = {...motion.tracks};
    if (next.length) tracks[property] = [...next].sort((left, right) => left.frame - right.frame);
    else delete tracks[property];
    change({...motion, tracks});
  };
  const addKey = () => {
    if (!selected || !property || exactKey || keys.length >= MAX_STUDIO_KEYFRAMES) return;
    const baseline = getEffectiveLayerValues(selected, edits)[property];
    const value = evaluateKeyframeTrack(keys, currentFrame, baseline);
    writeKeys([...keys, {frame: currentFrame, value, easing: 'linear'}]);
    focusedProperty(selected.id, property, currentFrame);
  };
  const changeKey = (next: StudioKeyframe) => {
    if (focusedKey) writeKeys(keys.map((key) => key.frame === focusedKey.frame ? next : key));
  };
  const moveKey = (nextFrame: number) => {
    if (!selected || !property || !focusedKey || keys.some((key) => key.frame === nextFrame)) return;
    changeKey({...focusedKey, frame: nextFrame});
    seekKey(selected.id, property, nextFrame);
  };
  const selectTimingFrame = (key: 'startFrame' | 'endFrame', value: number | undefined) => change({...motion, [key]: value});
  const position = (value: number) => `${((value + 0.5) / durationInFrames) * 100}%`;
  const ticks = [...new Set([0, Math.round(lastFrame / 4), Math.round(lastFrame / 2), Math.round(lastFrame * 0.75), lastFrame])];
  const start = Math.min(lastFrame, motion.startFrame ?? 0);
  const end = Math.min(lastFrame, Math.max(start, (motion.endFrame ?? durationInFrames) - 1));

  if (!registry.length) return null;
  return <section aria-label="타임라인" className="rounded-xl border border-white/10 bg-[#1a1c23] p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-sm font-semibold text-white">타임라인</h3>
      <span className="text-xs tabular-nums text-gray-400">{currentFrame} 프레임 · {(currentFrame / fps).toFixed(2)}초</span>
    </div>
    <div className="mt-3 grid grid-cols-[5.5rem_minmax(0,1fr)] items-end gap-2 text-xs text-gray-500 sm:grid-cols-[8rem_minmax(0,1fr)]">
      <span className="pb-1">프레임</span>
      <div className="min-w-0">
        <input aria-label="타임라인 프레임" type="range" min={0} max={lastFrame} value={currentFrame} disabled={disabled || lastFrame === 0}
          onChange={(event) => {setTrackSelection(selected && property ? {id: selected.id, property} : undefined); seek(event.target.valueAsNumber);}}
          className="h-4 w-full accent-purple-400 disabled:opacity-40" />
        <div className="relative mx-1.5 h-4 tabular-nums" aria-hidden="true">
          {ticks.map((tick, index) => <span key={tick} className={`absolute top-0 ${index === 0 ? '' : index === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
            style={{left: `${lastFrame ? tick / lastFrame * 100 : 0}%`}}>{tick}</span>)}
        </div>
      </div>
    </div>
    <div className="mt-1 max-h-60 space-y-1 overflow-y-auto" aria-label="레이어 트랙">
      {registry.map((layer) => {
        const item = layerMotion?.[layer.id];
        const {start: first, end: last} = layerFrameRange(item, durationInFrames);
        const hidden = getEffectiveLayerValues(layer, edits).hidden;
        const isSelected = layer.id === selectedLayerId;
        const points = new Map<number, StudioMotionProperty>();
        for (const keyProperty of STUDIO_MOTION_PROPERTIES) {
          for (const key of item?.tracks?.[keyProperty] ?? emptyKeys) {
            if (key.frame <= lastFrame && !points.has(key.frame)) points.set(key.frame, keyProperty);
          }
        }
        return <div key={layer.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <button type="button" aria-label={`${layer.label} 타임라인 트랙`} aria-pressed={isSelected} title={layer.label}
            onClick={() => onSelect(layer.id)} className={`truncate rounded px-2 py-1.5 text-left text-xs focus-visible:outline focus-visible:outline-purple-400 ${isSelected ? 'bg-purple-500/20 text-purple-100' : 'text-gray-300 hover:bg-white/5'}`}>
            {layer.label}
          </button>
          <div className="relative h-7 overflow-hidden rounded bg-[#101118]">
            {last > first && <button type="button" aria-label={`${layer.label} 표시 구간 ${first}–${last - 1} 프레임`}
              onClick={() => {onSelect(layer.id); seek(first);}} disabled={disabled}
              className={`absolute inset-y-1 rounded focus-visible:z-10 focus-visible:outline focus-visible:outline-purple-200 ${isSelected ? 'bg-purple-500/60' : 'bg-[#48405c]'} ${hidden ? 'opacity-[0.35]' : ''}`}
              style={{left: `${first / durationInFrames * 100}%`, width: `${(last - first) / durationInFrames * 100}%`, minWidth: 3}} />}
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-px bg-purple-200/60" style={{left: position(currentFrame)}} />
            {[...points].map(([key, keyProperty]) => <button key={key} type="button" title={`${key} 프레임`}
              aria-label={`${layer.label} ${key} 프레임 키프레임`} disabled={disabled}
              onClick={() => seekKey(layer.id, keyProperty, key)}
              className="absolute inset-y-0 z-20 grid w-4 -translate-x-1/2 place-items-center text-amber-200 focus-visible:outline focus-visible:outline-purple-200"
              style={{left: position(key)}}><Diamond size={9} fill="currentColor" aria-hidden="true" /></button>)}
          </div>
        </div>;
      })}
    </div>
    {selected && <fieldset disabled={disabled || selectedLocked} className="mt-4 min-w-0 space-y-4 border-t border-white/10 pt-4"
      onFocusCapture={(event) => {if (event.target instanceof HTMLElement && event.target.matches('input,select')) onBeginInteraction();}}
      onBlurCapture={(event) => {if (event.target instanceof HTMLElement && event.target.matches('input,select')) onEndInteraction();}}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="truncate text-sm font-medium text-white">{selected.label}</h4>
        {selectedLocked && <span className="shrink-0 text-xs text-amber-200">잠긴 레이어</span>}
      </div>
      <section aria-label="레이어 표시 구간" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium text-white">표시 구간</h4>
          <button type="button" className={buttonClass} disabled={motion.startFrame === undefined && motion.endFrame === undefined}
            onClick={() => change({...motion, startFrame: undefined, endFrame: undefined})}>전체 길이</button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <MotionNumber label="시작 프레임" value={start} min={0} max={end} commitOnBlur
            onChange={(value) => selectTimingFrame('startFrame', value === 0 ? undefined : value)} />
          <MotionNumber label="마지막 프레임" value={end} min={start} max={lastFrame} commitOnBlur
            onChange={(value) => selectTimingFrame('endFrame', value === lastFrame ? undefined : value + 1)} />
        </div>
        {((motion.startFrame ?? 0) > lastFrame || (motion.endFrame ?? durationInFrames) > durationInFrames) &&
          <p className="text-xs text-amber-200">기존 표시 구간이 현재 타임라인 길이를 넘습니다.</p>}
      </section>
      <section aria-label="키프레임" className="space-y-2">
        <h4 className="text-sm font-medium text-white">키프레임</h4>
        {property ? <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[7rem] flex-1 text-xs text-gray-400">움직일 속성
              <select aria-label="키프레임 속성" value={property} className={inputClass} onChange={(event) => focusedProperty(selected.id, event.target.value as StudioMotionProperty)}>
                {properties.map((item) => <option key={item} value={item}>{propertyLabels[item]}</option>)}
              </select>
            </label>
            <button type="button" className={buttonClass} disabled={Boolean(exactKey) || keys.length >= MAX_STUDIO_KEYFRAMES} onClick={addKey}>
              <Plus size={13} aria-hidden="true" />현재 프레임에 추가
            </button>
          </div>
          {keys.length > 0 && <div className="flex flex-wrap gap-1" aria-label="속성의 키프레임">
            {keys.map((key) => <button key={key.frame} type="button" aria-label={`${propertyLabels[property]} ${key.frame} 프레임 키프레임`}
              aria-pressed={key.frame === focusedKey?.frame} title={key.frame > lastFrame ? '현재 타임라인 길이 밖' : undefined}
              className={`${buttonClass} tabular-nums ${key.frame === focusedKey?.frame ? 'border-purple-400/50 bg-purple-500/20' : ''}`}
              onClick={() => seekKey(selected.id, property, key.frame)}>{key.frame}{key.frame > lastFrame && ' · 범위 밖'}</button>)}
          </div>}
          {focusedKey && <div className="space-y-2 rounded-lg border border-white/10 p-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <MotionNumber key={`frame:${focusedKey.frame}`} label="키프레임 위치" value={focusedKey.frame} min={0} max={lastFrame} commitOnBlur
                valid={(value) => value === focusedKey.frame || !keys.some((key) => key.frame === value)} onChange={moveKey} />
              <MotionNumber key={`value:${property}:${focusedKey.frame}`} label="키프레임 값" value={focusedKey.value}
                min={['width', 'height', 'scale', 'opacity'].includes(property) ? 0 : -100000} max={property === 'opacity' ? 1 : 100000}
                step="any" valid={(value) => parseLayerNumber(property, String(value)) !== null} onChange={(value) => changeKey({...focusedKey, value})} />
              <label className="block text-xs text-gray-400">다음 키까지 보간
                <select aria-label="키프레임 보간" className={inputClass} value={focusedKey.easing ?? 'linear'}
                  onChange={(event) => changeKey({...focusedKey, easing: event.target.value as StudioKeyframe['easing']})}>
                  <option value="linear">선형</option><option value="ease-in-out">부드럽게 시작·끝</option><option value="hold">값 유지</option>
                </select>
              </label>
            </div>
            <button type="button" className={`${buttonClass} text-red-300`} onClick={() => writeKeys(keys.filter((key) => key.frame !== focusedKey.frame))}>
              <Trash2 size={12} aria-hidden="true" />키프레임 삭제
            </button>
          </div>}
        </> : <p className="text-xs text-gray-500">이 레이어에 키프레임을 지정할 수 있는 속성이 없습니다.</p>}
      </section>
      <LayerEffects motion={motion} onChange={change} />
    </fieldset>}
  </section>;
}
