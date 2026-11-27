import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm, rmdir, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {makeCancelSignal, RenderInternals} from '@remotion/renderer';
import {BufferSource, Input, MP4, WEBM} from 'mediabunny';
import {MAX_ASSET_BYTES, StudioStoreError} from './project-store.mjs';

const MAX_CONVERSION_MILLISECONDS = 120_000;
const MAX_INPUT_PIXELS = 8_847_360;
const MAX_INPUT_PIXEL_FRAMES = 4_000_000_000;
const failure = (code, message, status) => new StudioStoreError(code, message, status);
const exec = promisify(execFile);
const hasColorKey = (stdout) => /\bcolorkey\s+V->V\b/.test(stdout);
const hasVp9Encoder = (stdout) => /^\s*V\S{5}\s+libvpx-vp9\s/m.test(stdout);
const COLOR_KEY_OUTPUT_LIMIT = ['-fs', String(MAX_ASSET_BYTES + 1)];
const WEBM_ENCODER = ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '24',
  '-deadline', 'good', '-cpu-used', '4', '-threads', '2', '-auto-alt-ref', '0'];
let colorKeyEngine;

async function findColorKeyEngine() {
  const options = {timeout: 5_000, windowsHide: true};
  const args = ['-hide_banner', '-filters'];
  try {
    const [filters, encoders] = await Promise.all([
      exec('ffmpeg', args, options), exec('ffmpeg', ['-hide_banner', '-encoders'], options),
    ]);
    if (hasColorKey(filters.stdout) && hasVp9Encoder(encoders.stdout)) return 'system';
  } catch { /* A full FFmpeg build is optional. */ }
  try {
    const {stdout} = await RenderInternals.callFf({args, bin: 'ffmpeg', indent: false, logLevel: 'error', options});
    return hasColorKey(stdout) ? 'bundled' : 'bundled-raw';
  } catch { /* No compatible engine is available. */ }
  return null;
}

export function createChromaKeyFrameStream({width, height, rotation}, {color, similarity, blend}) {
  const frameSize = width * height * 4;
  const [red, green, blue] = color.slice(1).match(/.{2}/g).map((channel) => Number.parseInt(channel, 16));
  const maxDistance = Math.sqrt(3) * 255;
  const minDistance = similarity * maxDistance;
  const edgeWidth = blend * maxDistance;
  const minSquared = minDistance ** 2;
  const maxSquared = (minDistance + edgeWidth) ** 2;
  // Starting pixel and increments for each source row and column in the upright frame.
  const orientation = {
    0: [0, width, 1],
    90: [height - 1, -1, height],
    180: [width * height - 1, -width, -1],
    270: [height * (width - 1), 1, -height],
  };
  const [origin, rowStep, columnStep] = orientation[rotation];
  let frame = Buffer.allocUnsafe(frameSize);
  let offset = 0;
  let count = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      let consumed = 0;
      while (consumed < chunk.length) {
        const copied = chunk.copy(frame, offset, consumed, consumed + Math.min(frameSize - offset, chunk.length - consumed));
        consumed += copied;
        offset += copied;
        if (offset !== frameSize) continue;
        count++;
        if (count * width * height > MAX_INPUT_PIXEL_FRAMES) {
          done(failure('CHROMA_KEY_INPUT_TOO_LARGE', '영상의 해상도와 재생 길이가 변환 한도를 초과했습니다.', 413));
          return;
        }
        const upright = rotation ? Buffer.allocUnsafe(frameSize) : frame;
        for (let y = 0; y < height; y++) {
          let source = y * width * 4;
          let target = (origin + y * rowStep) * 4;
          for (let x = 0; x < width; x++) {
            const r = frame[source];
            const g = frame[source + 1];
            const b = frame[source + 2];
            const distanceSquared = (r - red) ** 2 + (g - green) ** 2 + (b - blue) ** 2;
            const alpha = distanceSquared <= minSquared ? 0 : distanceSquared >= maxSquared ? 255
              : (Math.sqrt(distanceSquared) - minDistance) / edgeWidth * 255;
            upright[target] = r;
            upright[target + 1] = g;
            upright[target + 2] = b;
            upright[target + 3] = alpha;
            source += 4;
            target += columnStep * 4;
          }
        }
        this.push(upright);
        if (!rotation) frame = Buffer.allocUnsafe(frameSize);
        offset = 0;
      }
      done();
    },
    flush(done) {
      done(offset || !count ? failure('CHROMA_KEY_CONVERSION_FAILED', 'MP4 영상의 프레임을 읽을 수 없습니다.', 422) : undefined);
    },
  });
}

async function runBundledRaw({source, output, video, settings, signal, cancel, cancelSignal}) {
  const {width, height, rotation, fps} = video;
  const swapped = rotation === 90 || rotation === 270;
  const videoSize = swapped ? `${height}x${width}` : `${width}x${height}`;
  const rate = String(Math.max(0.001, Number(fps.toFixed(6))));
  const start = (args, streams) => RenderInternals.callFf({args, bin: 'ffmpeg', indent: false, logLevel: 'error', cancelSignal,
    options: {timeout: MAX_CONVERSION_MILLISECONDS, windowsHide: true, buffer: false, stderr: 'ignore', ...streams}});
  const jobs = [];
  try {
    const decode = start(['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
      '-f', 'mov', '-noautorotate', '-i', source, '-map', '0:V:0', '-an', '-f', 'image2pipe', '-c:v', 'rawvideo',
      '-pix_fmt', 'rgba', '-r', rate, '-fps_mode', 'cfr', 'pipe:1'], {stdin: 'ignore', stdout: 'pipe'});
    jobs.push(decode);
    const encode = start(['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
      '-f', 'image2pipe', '-frame_size', String(width * height * 4), '-pixel_format', 'rgba', '-video_size', videoSize,
      '-framerate', rate, '-codec:v', 'rawvideo', '-i', 'pipe:0', '-an', ...WEBM_ENCODER, ...COLOR_KEY_OUTPUT_LIMIT, output,
    ], {stdin: 'pipe', stdout: 'ignore'});
    jobs.push(encode, pipeline(decode.stdout, createChromaKeyFrameStream(video, settings), encode.stdin, {signal}));
    await Promise.all(jobs);
  } catch (cause) {
    cancel();
    const completed = await Promise.allSettled(jobs);
    const timeout = completed.find((job) => job.status === 'rejected' && job.reason?.timedOut);
    if (timeout) throw timeout.reason;
    signal?.throwIfAborted();
    if (cause.code === 'EPIPE' && (await stat(output).catch(() => null))?.size >= MAX_ASSET_BYTES - 128 * 1024) {
      throw failure('CHROMA_KEY_OUTPUT_TOO_LARGE', '변환 결과가 파일 한도인 20 MiB를 초과했습니다.', 413);
    }
    throw cause;
  }
}

async function runColorKey({source, output, video, settings, signal, cancel, cancelSignal}) {
  colorKeyEngine ??= findColorKeyEngine();
  const engine = await colorKeyEngine;
  if (!engine) {
    colorKeyEngine = undefined;
    throw failure('CHROMA_KEY_ENGINE_UNAVAILABLE', '크로마키 필터가 포함된 FFmpeg를 찾을 수 없습니다.', 503);
  }
  signal?.throwIfAborted();
  if (engine === 'bundled-raw') return runBundledRaw({source, output, video, settings, signal, cancel, cancelSignal});
  const {color, similarity, blend} = settings;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '2',
    '-protocol_whitelist', 'file', '-f', 'mov', '-i', source, '-map', '0:V:0', '-an', '-sn', '-dn',
    '-vf', `format=rgba,colorkey=0x${color.slice(1)}:${similarity}:${blend}`,
    '-vsync', '0', '-enc_time_base', '-1', ...WEBM_ENCODER, ...COLOR_KEY_OUTPUT_LIMIT, output];
  const options = {timeout: MAX_CONVERSION_MILLISECONDS, windowsHide: true};
  if (engine === 'system') await exec('ffmpeg', args, {...options, signal});
  else await RenderInternals.callFf({args, bin: 'ffmpeg', indent: false, logLevel: 'error', cancelSignal, options});
}

export function validateChromaKeySettings({color = '#0000ff', similarity = 0.15, blend = 0.08} = {}) {
  if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)
    || !Number.isFinite(similarity) || similarity < 0.01 || similarity > 1
    || !Number.isFinite(blend) || blend < 0 || blend > 1) {
    throw failure('INVALID_CHROMA_KEY_SETTINGS', '키 색상을 #RRGGBB로, 유사도를 0.01~1로, 경계 혼합을 0~1로 입력해 주세요.', 400);
  }
  return {color: color.toLowerCase(), similarity, blend};
}

async function readInputVideo(bytes) {
  const input = new Input({formats: [MP4], source: new BufferSource(bytes)});
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Missing video track');
    const [width, height, rotation, end, start, stats] = await Promise.all([
      track.getCodedWidth(), track.getCodedHeight(), track.getRotation(), track.computeDuration(), track.getFirstTimestamp(), track.computePacketStats(120),
    ]);
    const duration = end - Math.max(0, start);
    const fps = stats.averagePacketRate;
    if (!(width > 0 && height > 0 && Number.isFinite(duration) && duration > 0 && Number.isFinite(fps) && fps > 0)) {
      throw new Error('Missing video metadata');
    }
    return {width, height, rotation, duration, fps};
  } catch {
    throw failure('INVALID_CHROMA_KEY_INPUT', '재생할 수 있는 MP4 영상이 필요합니다.', 415);
  } finally {
    input.dispose();
  }
}

async function readOutputDuration(bytes) {
  const input = new Input({formats: [WEBM], source: new BufferSource(bytes)});
  try {
    const track = await input.getPrimaryVideoTrack();
    return track ? await track.computeDuration() : 0;
  } catch {
    return 0;
  } finally {
    input.dispose();
  }
}

export async function convertChromaKey({bytes, settings, signal}) {
  settings = validateChromaKeySettings(settings);
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw failure('INVALID_CHROMA_KEY_INPUT', '비어 있지 않은 MP4 영상이 필요합니다.', 415);
  if (bytes.length > MAX_ASSET_BYTES) throw failure('ASSET_TOO_LARGE', 'MP4 영상은 20 MiB 이하여야 합니다.', 413);
  const video = await readInputVideo(bytes);
  const {width, height, duration, fps} = video;
  if (width * height > MAX_INPUT_PIXELS || width * height * duration * fps > MAX_INPUT_PIXEL_FRAMES) {
    throw failure('CHROMA_KEY_INPUT_TOO_LARGE', '영상의 해상도와 재생 길이가 변환 한도를 초과했습니다.', 413);
  }
  signal?.throwIfAborted();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vyvyd-chroma-key-'));
  const source = path.join(directory, 'source.mp4');
  const output = path.join(directory, 'keyed.webm');
  const {cancel, cancelSignal} = makeCancelSignal();
  signal?.addEventListener('abort', cancel, {once: true});
  try {
    await writeFile(source, bytes, {signal});
    signal?.throwIfAborted();
    try {
      await runColorKey({source, output, video, settings, signal, cancel, cancelSignal});
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof StudioStoreError) throw cause;
      if (cause.timedOut || cause.killed) throw failure('CHROMA_KEY_TIMEOUT', '변환 시간이 초과되었습니다. 더 짧거나 작은 영상으로 다시 시도해 주세요.', 504);
      if (cause.code === 'ENOENT' || cause.code === 'EACCES' || cause.exitCode >= 0xc0000000) {
        colorKeyEngine = undefined;
        throw failure('CHROMA_KEY_ENGINE_UNAVAILABLE', '크로마키에 필요한 FFmpeg를 실행할 수 없습니다.', 503);
      }
      throw failure('CHROMA_KEY_CONVERSION_FAILED', 'MP4 영상을 투명 WebM으로 변환하지 못했습니다.', 422);
    }
    signal?.throwIfAborted();
    const {size} = await stat(output);
    if (size > MAX_ASSET_BYTES) throw failure('CHROMA_KEY_OUTPUT_TOO_LARGE', '변환 결과가 파일 한도인 20 MiB를 초과했습니다.', 413);
    const result = await readFile(output, {signal});
    const outputDuration = await readOutputDuration(result);
    if (!(outputDuration > 0)) throw failure('CHROMA_KEY_CONVERSION_FAILED', '투명 WebM 변환 결과를 읽을 수 없습니다.', 422);
    if (outputDuration + Math.max(0.05, 1 / fps) < duration) {
      throw failure('CHROMA_KEY_OUTPUT_TOO_LARGE', '변환 결과가 20 MiB 한도 안에 전체 영상을 담지 못했습니다.', 413);
    }
    return result;
  } finally {
    signal?.removeEventListener('abort', cancel);
    await Promise.allSettled([rm(source, {force: true}), rm(output, {force: true})]);
    await rmdir(directory).catch(() => undefined);
  }
}
