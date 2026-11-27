import {useEffect, useRef, useState} from 'react';
import {Loader2, WandSparkles} from 'lucide-react';
import {isStudioChromaSource, STUDIO_ASSET_MAX_BYTES, type StudioChromaKeySettings} from './studioApi';

const initialSettings: StudioChromaKeySettings = {color: '#0000ff', similarity: 0.15, blend: 0.08};
const maxPreviewSide = 480;
const checkerboard = 'bg-[repeating-conic-gradient(#282a32_0%_25%,#171820_0%_50%)] [background-size:16px_16px]';

function keyFrame(data: Uint8ClampedArray, {color, similarity, blend}: StudioChromaKeySettings) {
  const key = Number.parseInt(color.slice(1), 16);
  const red = key >> 16, green = key >> 8 & 255, blue = key & 255;
  // Match the RGB distance and alpha ramp used by the conversion filter.
  const maxSquaredDistance = 255 * 255 * 3;
  const minSquared = similarity ** 2 * maxSquaredDistance;
  const maxSquared = (similarity + blend) ** 2 * maxSquaredDistance;
  for (let index = 0; index < data.length; index += 4) {
    const r = data[index] - red, g = data[index + 1] - green, b = data[index + 2] - blue;
    const squared = r * r + g * g + b * b;
    if (squared <= minSquared) data[index + 3] = 0;
    else if (blend && squared < maxSquared) {
      data[index + 3] = Math.floor((Math.sqrt(squared / maxSquaredDistance) - similarity) / blend * 255);
    } else data[index + 3] = 255;
  }
}

function ChromaKeyPreview({file, settings, active}: {file: File; settings: StudioChromaKeySettings; active: boolean}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef<() => void>();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [error, setError] = useState('');

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    const url = URL.createObjectURL(file);
    let handle: number | undefined;
    let lastTime = -1;
    const supportsVideoCallback = typeof video.requestVideoFrameCallback === 'function'
      && typeof video.cancelVideoFrameCallback === 'function';
    const draw = () => {
      if (!context || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      const scale = Math.min(1, maxPreviewSide / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      if (canvas.width !== width || canvas.height !== height) {canvas.width = width; canvas.height = height;}
      context.globalCompositeOperation = 'copy';
      context.drawImage(video, 0, 0, width, height);
      const image = context.getImageData(0, 0, width, height);
      keyFrame(image.data, settingsRef.current);
      context.putImageData(image, 0, 0);
      lastTime = video.currentTime;
    };
    const stop = () => {
      if (handle === undefined) return;
      if (supportsVideoCallback) video.cancelVideoFrameCallback(handle);
      else window.cancelAnimationFrame(handle);
      handle = undefined;
    };
    const schedule = () => {
      if (!context || handle !== undefined || video.paused || video.ended) return;
      const nextFrame = () => {
        handle = undefined;
        if (supportsVideoCallback || lastTime !== video.currentTime) draw();
        schedule();
      };
      handle = supportsVideoCallback ? video.requestVideoFrameCallback(nextFrame) : window.requestAnimationFrame(nextFrame);
    };
    const reportVideoError = () => {stop(); setError('브라우저에서 이 MP4 미리보기를 재생할 수 없습니다.');};
    setError(context ? '' : '이 브라우저에서 배경 제거 미리보기를 표시할 수 없습니다.');
    drawRef.current = draw;
    video.addEventListener('loadeddata', draw);
    video.addEventListener('seeked', draw);
    video.addEventListener('playing', schedule);
    video.addEventListener('pause', stop);
    video.addEventListener('error', reportVideoError);
    video.src = url;
    video.load();
    return () => {
      stop();
      drawRef.current = undefined;
      video.removeEventListener('loadeddata', draw);
      video.removeEventListener('seeked', draw);
      video.removeEventListener('playing', schedule);
      video.removeEventListener('pause', stop);
      video.removeEventListener('error', reportVideoError);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  useEffect(() => {drawRef.current?.();}, [settings]);
  useEffect(() => {if (!active) videoRef.current?.pause();}, [active]);

  return <div className="space-y-1">
    <div className="grid gap-2 sm:grid-cols-2">
      <div>
        <p className="mb-1 text-xs text-gray-400">원본 영상</p>
        <video ref={videoRef} aria-label="배경 제거 원본 영상" controls muted playsInline preload="auto"
          className="h-44 w-full rounded bg-black object-contain" />
      </div>
      <div>
        <p className="mb-1 text-xs text-gray-400">배경 제거 미리보기</p>
        <canvas ref={canvasRef} width={1} height={1} role="img" aria-label="폭과 높이를 줄여 표시한 배경 제거 영상 미리보기"
          className={`h-44 w-full rounded object-contain ${checkerboard}`} />
      </div>
    </div>
    {error && <p role="status" className="text-xs text-amber-200">{error}</p>}
  </div>;
}

type Props = {
  disabled: boolean;
  running: boolean;
  progress: string;
  isActive: boolean;
  limitReached: boolean;
  onApply: (file: File, settings: StudioChromaKeySettings) => Promise<boolean>;
};

export default function StudioChromaKeyPanel({disabled, running, progress, isActive, limitReached, onApply}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [settings, setSettings] = useState(initialSettings);
  const [fileError, setFileError] = useState('');
  const select = (selected: File | undefined) => {
    if (!selected) return;
    const valid = isStudioChromaSource(selected) && selected.size > 0 && selected.size <= STUDIO_ASSET_MAX_BYTES;
    setFile(valid ? selected : null);
    setFileError(valid ? '' : '20 MiB 이하의 MP4 파일을 선택하세요.');
  };
  const apply = async () => {
    if (!file || disabled || limitReached || running) return;
    if (await onApply(file, settings)) {setFile(null); setExpanded(false);}
  };
  const update = <K extends keyof StudioChromaKeySettings>(key: K, value: StudioChromaKeySettings[K]) => (
    setSettings((current) => ({...current, [key]: value}))
  );

  return <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}
    className="mt-3 rounded-lg border border-white/10 bg-black/15 p-3">
    <summary className="cursor-pointer text-sm font-medium text-white">배경 제거</summary>
    {expanded && <div className="mt-3 space-y-3">
      <label className="block text-xs text-gray-400">블루스크린 MP4 (최대 20 MiB)
        <input type="file" accept="video/mp4,.mp4" aria-label="배경 제거용 MP4" disabled={running}
          className="mt-1 block w-full text-xs text-gray-300 file:mr-2 file:rounded file:border-0 file:bg-white/10 file:px-2.5 file:py-1.5 file:text-gray-100"
          onChange={(event) => {select(event.target.files?.[0]); event.target.value = '';}} />
      </label>
      {fileError && <p role="alert" className="text-xs text-amber-200">{fileError}</p>}
      {file && <>
        <p className="break-all text-xs text-gray-300">{file.name}</p>
        <fieldset disabled={running} className="grid items-end gap-3 sm:grid-cols-3">
          <label className="block text-xs text-gray-400">제거할 색상
            <span className="mt-1 flex h-7 items-center gap-2">
              <input type="color" aria-label="제거할 색상" value={settings.color} onChange={(event) => update('color', event.target.value)}
                className="h-7 w-10 rounded border border-white/10 bg-[#121318] p-0.5" />
              <span className="font-mono tabular-nums text-gray-200">{settings.color.toUpperCase()}</span>
            </span>
          </label>
          <label className="block text-xs text-gray-400"><span className="flex justify-between gap-2">색 유사도 <span className="tabular-nums text-gray-200">{settings.similarity.toFixed(2)}</span></span>
            <input type="range" aria-label="색 유사도" min={0.01} max={1} step={0.01} value={settings.similarity}
              className="mt-1 h-7 w-full accent-purple-400" onChange={(event) => update('similarity', event.target.valueAsNumber)} />
          </label>
          <label className="block text-xs text-gray-400"><span className="flex justify-between gap-2">경계 부드러움 <span className="tabular-nums text-gray-200">{settings.blend.toFixed(2)}</span></span>
            <input type="range" aria-label="경계 부드러움" min={0} max={1} step={0.01} value={settings.blend}
              className="mt-1 h-7 w-full accent-purple-400" onChange={(event) => update('blend', event.target.valueAsNumber)} />
          </label>
        </fieldset>
        <ChromaKeyPreview file={file} settings={settings} active={isActive && !running} />
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={disabled || limitReached || running}
            className="inline-flex items-center gap-2 rounded-lg border border-purple-400/40 bg-purple-500/20 px-3 py-2 text-sm text-purple-100 hover:bg-purple-500/30 disabled:cursor-not-allowed disabled:opacity-40"
            onClick={() => void apply()}>
            {running ? <Loader2 size={15} className="animate-spin" /> : <WandSparkles size={15} />}
            {running ? '배경 제거 중…' : '배경 제거하고 레이어 추가'}
          </button>
          <p className="text-xs text-gray-400">{limitReached ? '프로젝트에 추가할 수 있는 영상 레이어 수에 도달했습니다.' : '투명 WebM은 즉시 보관됩니다. 레이어를 확정하려면 프로젝트를 저장하세요.'}</p>
        </div>
        {running && <p role="status" className="text-xs text-purple-200">{progress}</p>}
      </>}
    </div>}
  </details>;
}
