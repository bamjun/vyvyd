import {createProjectDocument, validateProjectDocument} from '../../studio-runtime/src/project-model.mjs';

const CLAN_MOTION = 'clan-motion';
const transformFields = ['x', 'y', 'width', 'height', 'rotation', 'scale', 'opacity', 'hidden', 'locked', 'zIndex'];

function clanMotionLayers({width, height}) {
  const shortEdge = Math.min(width, height);
  const centered = (w, h, y) => ({x: Math.round((width - w) / 2), y: Math.round(y), width: Math.round(w), height: Math.round(h)});
  const layer = (id, label, type, bounds, zIndex, fields = {}) => ({id, label, type,
    editable: [...transformFields, ...(type === 'media' ? ['assetId'] : Object.keys(fields))],
    defaults: {...bounds, zIndex, rotation: 0, scale: 1, opacity: 1, hidden: false, locked: false, ...fields}});
  const ringSize = Math.round(shortEdge * 0.73);
  const characterWidth = Math.round(Math.min(shortEdge * 0.65, height * 0.55));
  const characterHeight = Math.round(characterWidth * 1.04);
  return [
    layer('background', '배경', 'media', {x: 0, y: 0, width, height}, 0),
    layer('ring', '네온 링', 'shape', centered(ringSize, ringSize, height * 0.39 - ringSize / 2), 10, {color: '#d1ff38'}),
    layer('character', '캐릭터', 'media', centered(characterWidth, characterHeight, height * 0.43 - characterHeight / 2), 20),
    layer('headline', '제목', 'text', centered(width * 0.90, height * 0.13, height * 0.735), 30,
      {text: 'LIMITED CLAN', color: '#f2f5ed', fontSize: Math.max(1, Math.round(shortEdge * 0.100))}),
    layer('subline', '보조 문구', 'text', centered(width * 0.88, height * 0.06, height * 0.875), 40,
      {text: '클랜 모집', color: '#d1ff38', fontSize: Math.max(1, Math.round(shortEdge * 0.035))}),
  ];
}

const clanMotionCss = `
.clan-arena, .clan-grid, .clan-bars, .clan-lines, .clan-mascot { position: absolute; inset: 0; overflow: hidden; }
.clan-arena { background: radial-gradient(ellipse at 50% 35%, #243829 0%, #111d18 38%, #080d0c 76%); }
.clan-grid { opacity: .45; background-image: linear-gradient(#84b48f29 1px, transparent 1px), linear-gradient(90deg, #84b48f29 1px, transparent 1px); background-size: 9% 9%; mask-image: radial-gradient(ellipse at 50% 42%, black, transparent 76%); }
.clan-lines { inset: 4% 5%; border: 1px solid #8da99c44; border-radius: 1%; }
.clan-lines::before, .clan-lines::after { position: absolute; left: 0; right: 0; height: 1px; content: ''; background: linear-gradient(90deg, #d1ff38, transparent 16%, transparent 84%, #d1ff38); }
.clan-lines::before { top: 2%; }
.clan-lines::after { bottom: 2%; }
.clan-bars { inset: 7% 8% auto auto; width: 13%; height: 2%; background: repeating-linear-gradient(115deg, #9dc331aa 0 12%, transparent 12% 20%); }
.clan-ring { position: absolute; inset: 1%; border: 2px solid currentColor; border-radius: 50%; box-shadow: 0 0 20px currentColor, inset 0 0 22px color-mix(in srgb, currentColor 34%, transparent); opacity: .82; }
.clan-ring-orbit { position: absolute; inset: -3%; border: 1px solid #99b8794d; border-top-color: currentColor; border-radius: 50%; }
.clan-ring-dot { position: absolute; width: 2.2%; aspect-ratio: 1; top: 1%; left: 36%; border-radius: 50%; background: currentColor; box-shadow: 0 0 16px currentColor; }
.clan-mascot > div { position: absolute; }
.clan-ear { width: 27%; height: 30%; top: 7%; background: linear-gradient(120deg, #3f514b, #171f1d 52%, #080e0e); clip-path: polygon(4% 0, 98% 70%, 100% 100%, 3% 95%); }
.clan-ear-left { left: 18%; transform: rotate(-13deg); }
.clan-ear-right { right: 18%; transform: scaleX(-1) rotate(-13deg); }
.clan-armor { left: 4%; width: 92%; height: 47%; bottom: 1%; clip-path: polygon(20% 6%, 38% 0, 62% 0, 80% 6%, 100% 43%, 92% 87%, 50% 100%, 8% 87%, 0 43%); background: linear-gradient(165deg, #495b53, #1f2b27 30%, #0a1110 52%, #253632); }
.clan-armor > div { position: absolute; inset: 12% 16% 14%; clip-path: polygon(0 0, 50% 20%, 100% 0, 91% 78%, 50% 100%, 9% 78%); background: repeating-linear-gradient(176deg, #43544b 0 6%, #202b27 7% 23%, #111916 24% 32%); }
.clan-badge { top: 77%; left: 37%; width: 26%; height: 7%; clip-path: polygon(10% 0, 90% 0, 100% 50%, 90% 100%, 10% 100%, 0 50%); background: #92b42c; box-shadow: 0 0 12px #b8f333; }
.clan-face { top: 23%; left: 14%; width: 72%; height: 55%; clip-path: polygon(9% 10%, 90% 10%, 100% 51%, 89% 85%, 67% 100%, 33% 100%, 11% 85%, 0 51%); background: linear-gradient(165deg, #596b62, #1c2b26 26%, #0d1514 52%, #1a2923); }
.clan-helmet { top: 19%; left: 13%; width: 74%; height: 28%; clip-path: polygon(12% 11%, 28% 0, 72% 0, 88% 11%, 100% 78%, 83% 95%, 17% 95%, 0 78%); background: linear-gradient(175deg, #718278, #3a4a42 12%, #24352d 44%, #131d1a 82%, #70837a); }
.clan-helmet::after { content: ''; position: absolute; top: 24%; left: 39%; width: 22%; height: 29%; border: 1px solid #82928b; border-bottom-color: #27382f; border-radius: 8%; background: linear-gradient(175deg, #121b18, #2c4235); }
.clan-visor { top: 43%; left: 18%; width: 64%; height: 20%; clip-path: polygon(0 0, 42% 12%, 50% 22%, 58% 12%, 100% 0, 90% 100%, 60% 86%, 50% 67%, 40% 86%, 10% 100%); background: linear-gradient(#050c09, #0c2114); }
.clan-eye { position: absolute; top: 30%; width: 28%; height: 34%; background: #dcff55; box-shadow: 0 0 24px #aadf46; clip-path: polygon(0 0, 100% 33%, 84% 100%, 21% 84%); }
.clan-eye-left { left: 13%; }
.clan-eye-right { right: 13%; transform: scaleX(-1); }
.clan-nose { top: 63%; left: 46%; width: 8%; height: 6%; background: #728079; clip-path: polygon(0 0, 100% 0, 50% 100%); }
`;

function clanMotionSource(composition) {
  return `import type {CSSProperties, ReactNode} from 'react';
import {AbsoluteFill, Composition, Html5Video, Img, Loop, Sequence, registerRoot, useCurrentFrame} from 'remotion';
import definitions from './layers.json';
import './poster.css';

type Layer = {x: number; y: number; width: number; height: number; zIndex: number; opacity: number;
  hidden: boolean; rotation: number; scale: number; assetId?: string; text?: string; fontSize?: number; color?: string};
type Media = {id: string; video?: {durationInSeconds: number}};
type Motion = {startFrame?: number; endFrame?: number};
type ProjectComposition = {id: 'Poster'; width: number; height: number; fps: number; durationInFrames: number};
type PosterProps = {composition: ProjectComposition; backgroundColor: string; layers: Record<string, Partial<Layer>>;
  assets: Media[]; assetUrls: Record<string, string>; layerMotion?: Record<string, Motion>};

function Positioned({id, layer, children}: {id: string; layer: Layer; children: ReactNode}) {
  if (layer.hidden) return null;
  return <div data-layer-id={id} style={{position: 'absolute', left: layer.x, top: layer.y, width: layer.width,
    height: layer.height, zIndex: layer.zIndex, opacity: layer.opacity,
    transform: 'rotate(' + layer.rotation + 'deg) scale(' + layer.scale + ')'}}>{children}</div>;
}

function PlaceholderMascot({blink}: {blink: number}) {
  return <div className="clan-mascot">
    <div className="clan-ear clan-ear-left"/><div className="clan-ear clan-ear-right"/>
    <div className="clan-armor"><div/></div><div className="clan-badge"/>
    <div className="clan-face"/><div className="clan-helmet"/>
    <div className="clan-visor"><div style={{position: 'absolute', inset: 0, transform: 'scaleY(' + blink + ')'}}>
      <div className="clan-eye clan-eye-left"/><div className="clan-eye clan-eye-right"/>
    </div></div><div className="clan-nose"/>
  </div>;
}

function SlotMedia({assetId, assets, assetUrls, composition, motion, fit, children}: {
  assetId?: string; assets: Media[]; assetUrls: Record<string, string>; composition: ProjectComposition;
  motion?: Motion; fit: 'contain' | 'cover'; children: ReactNode;
}) {
  const url = assetId && assetUrls[assetId];
  if (!url) return children;
  const video = assets.find((asset) => asset.id === assetId)?.video;
  const style: CSSProperties = {width: '100%', height: '100%', display: 'block', objectFit: fit};
  if (!video) return <Img src={url} alt="" style={style}/>;
  const from = motion?.startFrame ?? 0;
  const end = Math.min(motion?.endFrame ?? composition.durationInFrames, composition.durationInFrames);
  if (from >= end) return null;
  const frames = Math.max(1, Math.ceil(video.durationInSeconds * composition.fps - 0.000001));
  return <Sequence from={from} durationInFrames={end - from} layout="none">
    <Loop durationInFrames={frames} layout="none">
      <Html5Video key={url} src={url} muted pauseWhenBuffering style={style}/>
    </Loop>
  </Sequence>;
}

function Poster({composition, backgroundColor, layers, assets, assetUrls, layerMotion}: PosterProps) {
  const angle = useCurrentFrame() * Math.PI * 2 / composition.durationInFrames;
  const current = Object.fromEntries(definitions.map((entry) => [entry.id, {...entry.defaults, ...layers?.[entry.id]}])) as Record<string, Layer>;
  const blink = 1 - 0.9 * Math.max(0, Math.cos(angle - 5.1)) ** 120;
  const mediaProps = {assets, assetUrls, composition};
  const lettering: CSSProperties = {display: 'grid', placeItems: 'center', textAlign: 'center', overflowWrap: 'anywhere', width: '100%', height: '100%', lineHeight: 0.96};

  return <AbsoluteFill style={{backgroundColor, overflow: 'hidden'}}>
    <Positioned id="background" layer={current.background}>
      <SlotMedia {...mediaProps} assetId={current.background.assetId} motion={layerMotion?.background} fit="cover">
        <div className="clan-arena"><div className="clan-grid"/><div className="clan-lines"/><div className="clan-bars"/></div>
      </SlotMedia>
    </Positioned>
    <Positioned id="ring" layer={current.ring}>
      <div style={{position: 'absolute', inset: 0, color: current.ring.color, transform: 'rotate(' + angle + 'rad)'}}>
        <div className="clan-ring"/><div className="clan-ring-orbit"/><div className="clan-ring-dot"/>
      </div>
    </Positioned>
    <Positioned id="character" layer={current.character}>
      <div style={{position: 'absolute', inset: 0, transform: 'translateY(' + Math.sin(angle) * 1.3 + '%)'}}>
        <SlotMedia {...mediaProps} assetId={current.character.assetId} motion={layerMotion?.character} fit="contain">
          <PlaceholderMascot blink={blink}/>
        </SlotMedia>
      </div>
    </Positioned>
    <Positioned id="headline" layer={current.headline}>
      <div style={{...lettering, color: current.headline.color, fontSize: current.headline.fontSize,
        fontFamily: 'Arial Black, Arial, sans-serif', fontWeight: 900, fontStyle: 'italic', letterSpacing: '-0.07em'}}>{current.headline.text}</div>
    </Positioned>
    <Positioned id="subline" layer={current.subline}>
      <div style={{...lettering, color: current.subline.color, fontSize: current.subline.fontSize,
        fontFamily: 'Arial, sans-serif', fontWeight: 800, letterSpacing: '0.28em'}}>{current.subline.text}</div>
    </Positioned>
  </AbsoluteFill>;
}

const composition = ${JSON.stringify(composition)} as const;
const defaults: PosterProps = {composition, backgroundColor: '#0c1511', layers: {}, assets: [], assetUrls: {}};
const PosterRoot = () => <Composition {...composition} component={Poster} defaultProps={defaults}
  calculateMetadata={({props}) => ({width: props.composition.width, height: props.composition.height,
    fps: props.composition.fps, durationInFrames: props.composition.durationInFrames, props})}/>;
registerRoot(PosterRoot);
`;
}

export function createStudioProjectDocument(input) {
  if (!input || !Object.hasOwn(input, 'templateId')) return createProjectDocument(input);
  const {templateId, ...settings} = input;
  if (templateId !== CLAN_MOTION) throw new TypeError('지원하지 않는 포스터 템플릿입니다.');
  const project = createProjectDocument(settings);
  return validateProjectDocument({...project, edits: {...project.edits, backgroundColor: '#0c1511'}, source: {
    ...project.source, files: {
      'src/Root.tsx': clanMotionSource(project.composition),
      'src/poster.css': clanMotionCss,
      'src/layers.json': JSON.stringify(clanMotionLayers(project.composition), null, 2),
    },
  }});
}
