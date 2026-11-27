// Generated beside the project snapshot and used by both the Player and renderer.
// Project source continues importing the normal Remotion API.
export const videoCompositionSource = `import React, {useMemo} from 'react';
import {Composition as RemotionComposition, Html5Video, Loop} from 'remotion';
import {readVideoLayerDefinitions} from './studio-video-layer.mjs';

export * from 'remotion';

function VideoLayers({assets = [], assetUrls = {}, composition, layers = {}, videoLayers}) {
  if (!composition || !videoLayers || !Object.keys(videoLayers).length) return null;
  const videos = new Map(assets.filter((asset) => asset.video).map((asset) => [asset.id, asset.video]));
  const definitions = readVideoLayerDefinitions(assets, composition, videoLayers);
  return <div style={{position: 'absolute', inset: 0, zIndex: 2147483647, pointerEvents: 'none'}}>
    {definitions.map(({id, defaults}) => {
      const values = {...defaults, ...layers[id]};
      const video = videos.get(values.assetId);
      const url = assetUrls[values.assetId];
      if (values.hidden || !video || !url) return null;
      const frames = Math.max(1, Math.ceil(video.durationInSeconds * composition.fps - 0.000001));
      return <div key={id} data-layer-id={id} style={{position: 'absolute', left: values.x, top: values.y,
        width: values.width, height: values.height, zIndex: values.zIndex, opacity: values.opacity,
        transform: 'rotate(' + values.rotation + 'deg) scale(' + values.scale + ')'}}>
        <Loop durationInFrames={frames} times={values.loop ? Infinity : 1} layout="none">
          <Html5Video key={url} src={url} muted pauseWhenBuffering
            style={{display: 'block', width: '100%', height: '100%', objectFit: 'contain'}} />
        </Loop>
      </div>;
    })}
  </div>;
}

function withVideoLayers(Scene) {
  return function PosterWithVideoLayers({__vyvydVideoInputs, ...props}) {
    return <><Scene {...props} /><VideoLayers {...(__vyvydVideoInputs ?? props)} /></>;
  };
}

function PosterComposition({component, lazyComponent, calculateMetadata, ...rest}) {
  const wrapped = useMemo(() => component ? withVideoLayers(component) : undefined, [component]);
  const lazy = useMemo(() => lazyComponent ? async () => {
    const result = await lazyComponent();
    return {default: withVideoLayers(result.default)};
  } : undefined, [lazyComponent]);
  const calculate = useMemo(() => calculateMetadata ? async (context) => {
    const metadata = await calculateMetadata(context);
    if (!metadata.props) return metadata;
    const {videoLayers, layers, assets, assetUrls, composition} = context.props;
    return {...metadata, props: {...metadata.props,
      ...(videoLayers ? {__vyvydVideoInputs: {videoLayers, layers, assets, assetUrls, composition}} : {})}};
  } : undefined, [calculateMetadata]);
  return <RemotionComposition {...rest} component={wrapped} lazyComponent={lazy} calculateMetadata={calculate} />;
}

export function Composition(props) {
  return props.id === 'Poster' ? <PosterComposition {...props} /> : <RemotionComposition {...props} />;
}
`;
