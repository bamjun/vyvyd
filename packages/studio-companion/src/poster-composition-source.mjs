// Generated beside the project snapshot and used by both the Player and renderer.
// Project source continues importing the normal Remotion API.
export const posterCompositionSource = `import React, {useMemo} from 'react';
import {Composition as RemotionComposition, Html5Video, Loop, Sequence, useCurrentFrame} from 'remotion';
import {readVideoLayerDefinitions} from './studio-video-layer.mjs';
import {evaluateLayerOverrides, layerFrameRange, renderLayerMotionCss} from './studio-layer-motion.mjs';

export * from 'remotion';

function VideoLayers({assets = [], assetUrls = {}, composition, layers = {}, videoLayers, layerMotion = {}}) {
  if (!composition || !videoLayers || !Object.keys(videoLayers).length) return null;
  const videos = new Map(assets.filter((asset) => asset.video).map((asset) => [asset.id, asset.video]));
  const definitions = readVideoLayerDefinitions(assets, composition, videoLayers);
  return <div style={{position: 'absolute', inset: 0, pointerEvents: 'none'}}>
    {definitions.map(({id, defaults}) => {
      const values = {...defaults, ...layers[id]};
      const video = videos.get(values.assetId);
      const url = assetUrls[values.assetId];
      if (values.hidden || !video || !url) return null;
      const frames = Math.max(1, Math.ceil(video.durationInSeconds * composition.fps - 0.000001));
      const {start, end} = layerFrameRange(layerMotion[id], composition.durationInFrames);
      if (start >= end) return null;
      return <Sequence key={id} from={start} durationInFrames={end - start} layout="none">
        <div data-layer-id={id} style={{position: 'absolute', left: values.x, top: values.y,
          width: values.width, height: values.height, zIndex: 2147383647 + values.zIndex, opacity: values.opacity,
          transform: 'rotate(' + values.rotation + 'deg) scale(' + values.scale + ')'}}>
          <Loop durationInFrames={frames} times={values.loop ? Infinity : 1} layout="none">
            <Html5Video key={url} src={url} muted pauseWhenBuffering
              style={{display: 'block', width: '100%', height: '100%', objectFit: 'contain'}} />
          </Loop>
        </div>
      </Sequence>;
    })}
  </div>;
}

function AnimatedPoster({Scene, sceneProps, inputs}) {
  const frame = useCurrentFrame();
  const {layerMotion, composition} = inputs;
  const props = {...sceneProps, layerMotion, layers: evaluateLayerOverrides(sceneProps.layers, layerMotion, frame)};
  const layers = evaluateLayerOverrides(inputs.layers, layerMotion, frame);
  const css = renderLayerMotionCss(layerMotion, frame, composition);
  return <>
    <Scene {...props} />
    <VideoLayers {...inputs} layers={layers} />
    {css && <style>{css}</style>}
  </>;
}

function withStudioLayers(Scene) {
  return function PosterWithStudioLayers({__vyvydStudioInputs, ...props}) {
    const inputs = __vyvydStudioInputs ?? props;
    if (inputs.composition && Object.keys(inputs.layerMotion ?? {}).length) {
      return <AnimatedPoster Scene={Scene} sceneProps={props} inputs={inputs} />;
    }
    return <><Scene {...props} /><VideoLayers {...inputs} /></>;
  };
}

function PosterComposition({component, lazyComponent, calculateMetadata, ...rest}) {
  const wrapped = useMemo(() => component ? withStudioLayers(component) : undefined, [component]);
  const lazy = useMemo(() => lazyComponent ? async () => {
    const result = await lazyComponent();
    return {default: withStudioLayers(result.default)};
  } : undefined, [lazyComponent]);
  const calculate = useMemo(() => calculateMetadata ? async (context) => {
    const metadata = await calculateMetadata(context);
    if (!metadata.props) return metadata;
    const {videoLayers, layerMotion, layers, assets, assetUrls, composition} = context.props;
    return {...metadata, props: {...metadata.props,
      ...(videoLayers || layerMotion ? {__vyvydStudioInputs: {videoLayers, layerMotion, layers, assets, assetUrls, composition}} : {})}};
  } : undefined, [calculateMetadata]);
  return <RemotionComposition {...rest} component={wrapped} lazyComponent={lazy} calculateMetadata={calculate} />;
}

export function Composition(props) {
  return props.id === 'Poster' ? <PosterComposition {...props} /> : <RemotionComposition {...props} />;
}
`;
