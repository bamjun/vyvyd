import {Film, Upload} from 'lucide-react';
import type {ReactNode, RefObject} from 'react';
import type {ProjectAsset} from '../../../packages/studio-runtime/src/project-model.mjs';
import {STUDIO_ASSET_ACCEPT, studioApi} from './studioApi';

const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm text-gray-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40';
const checkerboard = 'bg-[repeating-conic-gradient(#282a32_0%_25%,#171820_0%_50%)] [background-size:16px_16px]';

type Props = {
  projectId: string;
  assets: ProjectAsset[];
  asset: ProjectAsset | undefined;
  input: RefObject<HTMLInputElement>;
  uploadDisabled: boolean;
  addLayerDisabled: boolean;
  addLayerHint?: string;
  onUpload: (files: File[]) => void;
  onSelect: (id: string) => void;
  onAddLayer: (id: string) => void;
  children?: ReactNode;
};

export default function StudioAssetPanel({projectId, assets, asset, input, uploadDisabled, addLayerDisabled, addLayerHint, onUpload, onSelect, onAddLayer, children}: Props) {
  const selectedUrl = asset ? studioApi.assetUrl(projectId, asset.id) : undefined;
  return <section className="rounded-xl border border-white/10 p-4" aria-label="프로젝트 파일">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h4 className="text-sm font-semibold text-white">파일 <span className="text-gray-500">{assets.length}</span></h4>
      <button type="button" className={buttonClass} disabled={uploadDisabled} onClick={() => input.current?.click()}><Upload size={15} />파일 추가</button>
      <input ref={input} type="file" aria-label="프로젝트 이미지 또는 영상 파일" accept={STUDIO_ASSET_ACCEPT}
        multiple className="sr-only" onChange={(event) => onUpload(Array.from(event.target.files ?? []))} />
    </div>
    <p className="mt-2 text-xs text-gray-500">PNG · JPG · WebP · GIF · 투명 WebM (VP9 Alpha), 파일당 20 MiB 이하.</p>
    {children}
    {assets.length === 0 ? <p className="py-8 text-center text-sm text-gray-500">이미지나 투명 영상을 추가하세요.</p> :
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {assets.map((entry) => {
          const url = studioApi.assetUrl(projectId, entry.id);
          const isVideo = entry.mimeType === 'video/webm';
          return <button key={entry.id} type="button" aria-label={`파일 보기: ${entry.name}`} aria-pressed={asset?.id === entry.id}
            className={`overflow-hidden rounded-lg border text-left ${asset?.id === entry.id ? 'border-purple-400' : 'border-white/10 hover:border-white/25'}`}
            onClick={() => onSelect(entry.id)}>
            {isVideo ? <div className={`relative ${checkerboard}`}>
              <video src={url} muted playsInline preload="metadata" aria-hidden="true" className="pointer-events-none h-24 w-full object-contain" />
              <Film size={14} aria-hidden="true" className="absolute bottom-1 right-1 rounded bg-black/80 text-white" />
            </div> : <img src={url} alt="" loading="lazy" className="h-24 w-full bg-[#121318] object-contain" />}
            <span className="block truncate px-2 pt-2 text-xs text-gray-300">{entry.name}</span>
            <span className="block px-2 pb-2 pt-1 text-[11px] text-gray-500">{isVideo ? 'WebM · ' : ''}{(entry.size / 1024).toFixed(1)} KB</span>
          </button>;
        })}
      </div>}
    {asset && <div className="mt-4 space-y-3 rounded-lg bg-black/15 p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-xs text-gray-400">
          <p className="break-all">파일 미리보기 · {asset.name}</p>
          {asset.video && <p className="mt-1 tabular-nums text-gray-500">{asset.video.width} × {asset.video.height} · {asset.video.durationInSeconds.toFixed(2)}초</p>}
        </div>
        {asset.video && <button type="button" className={buttonClass} disabled={addLayerDisabled} onClick={() => onAddLayer(asset.id)}><Film size={14} />영상 레이어로 추가</button>}
      </div>
      {asset.video && addLayerHint && <p className="text-xs text-gray-500">{addLayerHint}</p>}
      {asset.mimeType === 'video/webm' ?
        <video key={asset.id} src={selectedUrl} aria-label={`파일 미리보기: ${asset.name}`} controls muted playsInline preload="metadata" className={`max-h-72 w-full rounded object-contain ${checkerboard}`} />
        : <img src={selectedUrl} alt={`파일 미리보기: ${asset.name}`} className="max-h-72 w-full object-contain" />}
    </div>}
  </section>;
}
