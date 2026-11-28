const editable = ['x', 'y', 'width', 'height', 'rotation', 'scale', 'opacity', 'assetId', 'hidden', 'locked', 'zIndex', 'loop'];

export function isLayerAssetCompatible(type, asset) {
  return type === 'media' || (type === 'video' ? Boolean(asset.video) : !asset.video);
}

export function readVideoLayerDefinitions(assets, composition, videoLayers = {}) {
  const byId = new Map(assets.filter((asset) => asset.video).map((asset) => [asset.id, asset]));
  return Object.entries(videoLayers).flatMap(([id, {assetId}], index) => {
    const asset = byId.get(assetId);
    if (!asset) return [];
    const factor = Math.min(1, composition.width * 0.8 / asset.video.width, composition.height * 0.8 / asset.video.height);
    const width = Math.max(1, Math.round(asset.video.width * factor));
    const height = Math.max(1, Math.round(asset.video.height * factor));
    return [{id, type: 'video', label: asset.name.slice(0, 120), editable: [...editable], defaults: {
      assetId, width, height, x: Math.round((composition.width - width) / 2), y: Math.round((composition.height - height) / 2),
      rotation: 0, scale: 1, opacity: 1, hidden: false, locked: false, zIndex: index, loop: true,
    }}];
  });
}
