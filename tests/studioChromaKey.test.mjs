import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import {convertChromaKey, createChromaKeyFrameStream} from '../packages/studio-companion/src/chroma-key.mjs';

const settings = {color: '#0000ff', similarity: 0.05, blend: 0.2};
const pixels = [
  [0, 0, 255, 255], [255, 0, 0, 255],
  [60, 0, 255, 255], [10, 0, 255, 255],
  [0, 255, 0, 255], [255, 255, 0, 255],
];
const alpha = [0, 255, 109, 0, 255, 255];
const sourceFrame = Buffer.from(pixels.flat());

const consume = async (stream) => Buffer.concat(await Array.fromAsync(stream));

test('RGBA fallback matches key thresholds, assembles fragmented frames, and applies each MP4 rotation', async () => {
  const source = Buffer.concat([sourceFrame, sourceFrame]);
  const cases = [
    {rotation: 0, order: [0, 1, 2, 3, 4, 5]},
    {rotation: 90, order: [4, 2, 0, 5, 3, 1]},
    {rotation: 180, order: [5, 4, 3, 2, 1, 0]},
    {rotation: 270, order: [1, 3, 5, 0, 2, 4]},
  ];
  for (const {rotation, order} of cases) {
    const keyer = createChromaKeyFrameStream({width: 2, height: 3, rotation}, settings);
    const stream = Readable.from([source.subarray(0, 7), source.subarray(7, 41), source.subarray(41)]).pipe(keyer);
    const expected = Buffer.from(order.flatMap((index) => [...pixels[index].slice(0, 3), alpha[index]]));
    assert.deepEqual(await consume(stream), Buffer.concat([expected, expected]));
  }
});

test('chroma conversion rejects incomplete RGBA frames and mislabeled MP4 input', async () => {
  const keyer = createChromaKeyFrameStream({width: 2, height: 3, rotation: 0}, settings);
  const partial = Readable.from([sourceFrame.subarray(0, 23)]).pipe(keyer);
  await assert.rejects(consume(partial), {code: 'CHROMA_KEY_CONVERSION_FAILED'});
  await assert.rejects(convertChromaKey({bytes: sourceFrame, settings}), {code: 'INVALID_CHROMA_KEY_INPUT', statusCode: 415});
});
