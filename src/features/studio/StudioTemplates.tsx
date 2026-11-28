import {RectangleVertical, ScanFace} from 'lucide-react';
import type {StudioTemplateId} from './studioApi';

type Props = {
  selected: StudioTemplateId | null;
  disabled: boolean;
  onSelect: (template: StudioTemplateId | null) => void;
};

export default function StudioTemplates({selected, disabled, onSelect}: Props) {
  const choiceClass = (active: boolean) => `flex min-w-0 items-start gap-3 rounded-lg border p-3 text-left text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 disabled:opacity-50 ${active ? 'border-purple-400/60 bg-purple-500/15 text-purple-100' : 'border-white/10 text-gray-200 hover:bg-white/5'}`;
  return <fieldset className="mb-5 min-w-0">
    <legend className="mb-2 text-xs text-gray-400">시작 디자인</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      <button type="button" aria-pressed={selected === null} disabled={disabled} className={choiceClass(selected === null)} onClick={() => onSelect(null)}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-white/15 bg-white/5"><RectangleVertical size={17} /></span>
        <span><span className="block font-medium">빈 캔버스</span><span className="mt-1 block text-xs text-gray-400">디자인을 처음부터 작성</span></span>
      </button>
      <button type="button" aria-pressed={selected === 'clan-motion'} disabled={disabled} className={choiceClass(selected === 'clan-motion')} onClick={() => onSelect('clan-motion')}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-lime-300/35 bg-lime-400/10 text-lime-200"><ScanFace size={17} /></span>
        <span><span className="block font-medium">클랜 모션</span><span className="mt-1 block text-xs text-gray-400">배경, 캐릭터, 문구를 바꿔 재사용</span></span>
      </button>
    </div>
  </fieldset>;
}
