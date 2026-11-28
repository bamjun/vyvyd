import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createStudioServer} from '../packages/studio-companion/src/server.mjs';

const composition = {id: 'Poster', width: 320, height: 400, fps: 24, durationInFrames: 48};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVj8AAAAASUVORK5CYII=', 'base64');
// A red square on a transparent background, encoded as three 32×32 VP9 frames at 25 FPS.
const transparentWebm = Buffer.from([
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKAEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uE',
  'ElTDZ1OsggEQTbuMU6uEHFO7a1OsggJq7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiEBeAAAAAAAAFlSua8WuAQAAAAAAADzXgQFzxYgA',
  'AAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA5g4EBI+ODhAJiWgDgjbCBILqBIJqBAlPAgQESVMNn1HNz0WPAi2PFiAAAAAAAAAABZ8icRaOHRU5',
  'DT0RFUkSHj0xhdmMgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuMTIwMDAwMDAwAB9DtnVA++eBAKBAj6HYgQAAAIJJg0IAAfA',
  'B9gA4JBwYSgAAICAAcPn///rjoz////18p7hTD//9n2IvPer///wADSv//jzs+q3///3VVRkz0H0y/8CgeZe6XFzGZbjMAFeOlIh0gHWhsqaw7o',
  'EBpauCSYNCAAHwAfYAOCQcGEoAADBwAABdF///9PKAq////tG6Jj5xU1d36XwAoLGhk4EAKACGAECSnABQAAADIAAAQ0B1oZamlO6BAaWPhgBAkpwA',
  'UAAAAyAAAENA+4HYoLGhk4EAUACGAECSnABO4AADIAAAQ0B1oZamlO6BAaWPhgBAkpwATuAAAyAAAENA+4HYHFO7a5G7j7OBALeK94EB8YIBafCBAw==',
].join(''), 'base64');
const requestOptions = (body, origin = 'http://127.0.0.1:5173') => ({method: 'POST',
  headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify(body)});
async function fixture(t, {chromaKeyConverter} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vyvyd-export-http-'));
  const snapshots = new Map();
  const runtime = {
    async prepare(project) {
      const previewId = randomUUID();
      snapshots.set(previewId, {serveUrl: 'http://127.0.0.1:4180/previews/frozen/render/', composition: project.composition,
        inputProps: {composition: project.composition, backgroundColor: project.edits.backgroundColor, layers: project.edits.layers}});
      return {previewId, previewUrl: `http://127.0.0.1:4180/previews/${previewId}/player.html`};
    }, async getExportSnapshot(id) {return snapshots.get(id);}, async handle() {return false;},
  };
  const server = createStudioServer({dataDir: path.join(root, 'projects'), exportDataDir: path.join(root, 'exports'),
    previewRuntime: runtime, chromaKeyConverter,
    exportRenderer: (args) => {
      const bytes = args.options.format === 'webm' ? transparentWebm : png;
      return {promise: writeFile(args.output, bytes).then(() => ({size: bytes.length})), cancel() {}};
    }});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await server.studio.exports.shutdown(); await server.studio.controller.settled();
    await new Promise((resolve) => {server.closeAllConnections(); server.close(resolve);});
    await rm(root, {recursive: true, force: true});
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${origin}/projects`, requestOptions({name: 'HTTP 출력', composition}));
  assert.equal(created.status, 201);
  const project = await created.json();
  return {origin, server, project};
}

test('export HTTP starts once, returns scoped jobs and downloads exact bytes with HEAD metadata', async (t) => {
  const {origin, server, project} = await fixture(t);
  const args = {expectedRevision: project.revision, requestId: randomUUID(), options: {format: 'png', width: 320, height: 400, frame: 12}};
  const path = `${origin}/projects/${project.id}/exports`;
  const response = await fetch(path, requestOptions(args)); assert.equal(response.status, 202);
  const job = await response.json();
  await server.studio.exports.settled();
  const replay = await fetch(path, requestOptions(args)); assert.equal(replay.status, 202);
  assert.equal((await replay.json()).id, job.id);
  const listed = await fetch(path, {headers: {Origin: 'http://127.0.0.1:5173'}});
  const jobs = await listed.json(); assert.equal(jobs.length, 1); assert.equal(jobs[0].state, 'completed');
  const file = `${path}/${job.id}/file`;
  const head = await fetch(file, {method: 'HEAD', headers: {Origin: 'http://127.0.0.1:5173'}});
  assert.equal(head.status, 200); assert.equal(head.headers.get('Content-Type'), 'image/png');
  assert.equal(head.headers.get('Content-Length'), String(png.length));
  assert.match(head.headers.get('Content-Disposition'), /filename\*=UTF-8/);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const downloaded = await fetch(file); assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
  assert.equal((await fetch(path, requestOptions({...args, options: {...args.options, frame: 13}}))).status, 409);
});

test('export endpoints enforce origin, project identity, revision and allowed output method', async (t) => {
  const {origin, server, project} = await fixture(t);
  const args = {expectedRevision: 1, requestId: randomUUID(), options: {format: 'png', width: 320, height: 400}};
  const path = `${origin}/projects/${project.id}/exports`;
  assert.equal((await fetch(path, requestOptions(args, 'https://malicious.example'))).status, 403);
  assert.equal((await fetch(path, requestOptions({...args, expectedRevision: 2}))).status, 409);
  assert.equal((await fetch(path, requestOptions({...args, options: {...args.options, width: 321}}))).status, 400);
  const job = await (await fetch(path, requestOptions(args))).json();
  await server.studio.exports.settled();
  const other = await server.studio.store.createProject({name: '다른 작업', composition});
  assert.equal((await fetch(`${origin}/projects/${other.id}/exports/${job.id}`)).status, 404);
  assert.equal((await fetch(`${path}/${job.id}/file`, {headers: {Origin: 'null'}})).status, 403);
  assert.equal((await fetch(`${path}/${job.id}/file`, requestOptions({}))).status, 405);
  assert.equal((await fetch(`${path}/${job.id}/retry`, requestOptions({requestId: randomUUID()}))).status, 409);
});

test('transparent WebM output uses video MIME and an exact downloadable WebM', async (t) => {
  const {origin, server, project} = await fixture(t);
  const path = `${origin}/projects/${project.id}/exports`;
  const response = await fetch(path, requestOptions({expectedRevision: 1, requestId: randomUUID(), options: {format: 'webm'}}));
  assert.equal(response.status, 202);
  const job = await response.json();
  assert.equal(job.options.transparent, true);
  await server.studio.exports.settled();
  const [saved] = await (await fetch(path)).json();
  assert.equal(saved.state, 'completed');
  assert.equal(saved.result.mimeType, 'video/webm');
  assert.match(saved.result.filename, /\.webm$/);
  const download = await fetch(saved.result.downloadUrl);
  assert.equal(download.headers.get('Content-Type'), 'video/webm');
  assert.match(download.headers.get('Content-Disposition'), /poster\.webm/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), transparentWebm);
});

test('project bundle HTTP restore creates a new isolated project with the same source and assets', async (t) => {
  const {origin, server, project} = await fixture(t);
  const saved = await server.studio.store.uploadAsset(project.id, {expectedRevision: 1, name: '원본.png', mimeType: 'image/png', bytes: png});
  const bundleResponse = await fetch(`${origin}/projects/${project.id}/bundle`, requestOptions({expectedRevision: saved.revision}));
  assert.equal(bundleResponse.status, 200);
  const bundle = await bundleResponse.json();
  const importedResponse = await fetch(`${origin}/projects/import`, requestOptions(bundle));
  assert.equal(importedResponse.status, 201);
  const restored = await importedResponse.json();
  assert.notEqual(restored.id, saved.id); assert.equal(restored.revision, 1);
  assert.deepEqual(restored.source, saved.source); assert.deepEqual(restored.edits, saved.edits);
  assert.equal(restored.assets.length, 1);
  const image = await fetch(`${origin}/projects/${restored.id}/assets/${restored.assets[0].id}`);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const corrupted = structuredClone(bundle); corrupted.assets[0].base64 = 'invalid';
  assert.equal((await fetch(`${origin}/projects/import`, requestOptions(corrupted))).status, 400);
  assert.equal((await server.studio.store.listProjects()).length, 2);
  assert.equal((await fetch(`${origin}/projects/${project.id}/bundle`, requestOptions({expectedRevision: 1}))).status, 409);
  const historical = await fetch(`${origin}/projects/${project.id}/bundle/1`);
  assert.equal(historical.status, 200);
  assert.match(historical.headers.get('Content-Disposition'), /attachment;.*filename\*=UTF-8/);
  const originalBundle = await historical.json();
  assert.equal(originalBundle.project.revision, 1);
  assert.equal(originalBundle.assets.length, 0);
  assert.deepEqual(originalBundle.project.source, project.source);
  const head = await fetch(`${origin}/projects/${project.id}/bundle/${saved.revision}`, {method:'HEAD'});
  assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  const frozen = await (await fetch(`${origin}/projects/${project.id}/bundle/${saved.revision}`)).json();
  assert.deepEqual(frozen, bundle);
  assert.equal((await fetch(`${origin}/projects/${project.id}/bundle/999`)).status, 404);
  assert.equal((await fetch(`${origin}/projects/${project.id}/bundle/1`, {headers:{Origin:'null'}})).status, 403);
});

test('VP9 alpha WebM upload verifies the stream, serves seek ranges, and round-trips through a project bundle', async (t) => {
  const {origin, server, project} = await fixture(t);
  const projectUrl = `${origin}/projects/${project.id}`;
  const upload = (bytes) => fetch(`${projectUrl}/assets`, {method: 'POST', headers: {
    Origin: 'http://127.0.0.1:5173', 'Content-Type': 'video/webm', 'X-File-Name': 'character.webm',
    'X-Expected-Revision': '1',
  }, body: bytes});

  const wrongCodec = Buffer.from(transparentWebm);
  wrongCodec.write('V_VP8', wrongCodec.indexOf('V_VP9'));
  const opaque = Buffer.from(transparentWebm);
  opaque[opaque.indexOf(Buffer.from([0x53, 0xc0, 0x81, 0x01])) + 3] = 0;
  for (const unsupported of [wrongCodec, opaque, png]) {
    const rejected = await upload(unsupported);
    assert.equal(rejected.status, 415);
    assert.equal((await rejected.json()).error.code, 'INVALID_VIDEO');
  }

  const savedResponse = await upload(transparentWebm);
  assert.equal(savedResponse.status, 201, await savedResponse.clone().text());
  const saved = await savedResponse.json();
  const [asset] = saved.assets;
  assert.equal(saved.revision, 2);
  assert.equal(asset.mimeType, 'video/webm');
  assert.deepEqual(asset.video, {width: 32, height: 32, durationInSeconds: 0.12, fps: 25});
  assert.equal(asset.relativePath, `assets/${asset.id}.webm`);

  const url = `${projectUrl}/assets/${asset.id}`;
  const head = await fetch(url, {method: 'HEAD'});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'video/webm');
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(head.headers.get('Content-Length'), String(transparentWebm.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const ranged = await fetch(url, {headers: {Range: 'bytes=10-19'}});
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('Content-Range'), `bytes 10-19/${transparentWebm.length}`);
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), transparentWebm.subarray(10, 20));
  const suffix = await fetch(url, {headers: {Range: 'bytes=-12'}});
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), transparentWebm.subarray(-12));
  const outside = await fetch(url, {headers: {Range: `bytes=${transparentWebm.length}-`}});
  assert.equal(outside.status, 416);
  assert.equal(outside.headers.get('Content-Range'), `bytes */${transparentWebm.length}`);

  const bundleResponse = await fetch(`${projectUrl}/bundle`, requestOptions({expectedRevision: 2}));
  assert.equal(bundleResponse.status, 200);
  const bundle = await bundleResponse.json();
  const corrupted = structuredClone(bundle);
  corrupted.project.assets[0].video.width++;
  assert.equal((await fetch(`${origin}/projects/import`, requestOptions(corrupted))).status, 400);
  const importedResponse = await fetch(`${origin}/projects/import`, requestOptions(bundle));
  assert.equal(importedResponse.status, 201);
  const imported = await importedResponse.json();
  const restored = await server.studio.store.readAsset(imported.id, asset.id);
  assert.notEqual(imported.id, saved.id);
  assert.deepEqual(restored.asset, asset);
  assert.deepEqual(restored.bytes, transparentWebm);
});

test('template media slots accept transparent video directly and preserve their own timing', async (t) => {
  const {origin, server} = await fixture(t);
  const response = await fetch(`${origin}/projects`, requestOptions({name: '영상 템플릿', composition, templateId: 'clan-motion'}));
  assert.equal(response.status, 201);
  const created = await response.json();
  const project = await server.studio.store.uploadAsset(created.id, {expectedRevision: created.revision,
    name: 'transparent.webm', mimeType: 'video/webm', bytes: transparentWebm});
  const [{id: assetId}] = project.assets;
  const edits = {...project.edits, layers: {background: {assetId}, character: {assetId}},
    layerMotion: {character: {startFrame: 2, endFrame: 8}}};
  const savedResponse = await fetch(`${origin}/projects/${project.id}`, {
    ...requestOptions({expectedRevision: project.revision, project: {...project, edits}}), method: 'PUT',
  });
  assert.equal(savedResponse.status, 200, await savedResponse.clone().text());
  const saved = await savedResponse.json();
  assert.deepEqual(saved.edits, edits);
});

test('MCP video upload retries reuse the stored asset and reads return video metadata', async (t) => {
  const {origin, project} = await fixture(t);
  const call = (tool, args) => fetch(`${origin}/codex/tools/${tool}`, {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Studio-MCP-Client': 'studio-test'}, body: JSON.stringify(args)});
  const args = {projectId: project.id, requestId: randomUUID(), expectedRevision: project.revision,
    name: 'character.webm', base64: transparentWebm.toString('base64')};
  const first = await call('studio_add_video', args);
  assert.equal(first.status, 200, await first.clone().text());
  const firstResult = await first.json();
  const [asset] = firstResult.project.assets;
  assert.equal(firstResult.appliedRevision, project.revision + 1);
  const replay = await (await call('studio_add_video', args)).json();
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.project.assets, [asset]);
  const read = await call('studio_read_asset', {projectId: project.id, assetId: asset.id});
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), {metadata: asset});
});

test('chroma-key HTTP validates settings and only commits verified alpha video output', async (t) => {
  const source = Buffer.from('source bytes passed to the converter');
  const attempts = [];
  const {origin, project} = await fixture(t, {chromaKeyConverter: async (request) => {
    attempts.push(request);
    return attempts.length === 1 ? png : transparentWebm;
  }});
  const projectUrl = `${origin}/projects/${project.id}`;
  const endpoint = `${projectUrl}/chroma-key`;
  const convert = (headers = {}) => fetch(endpoint, {method: 'POST', headers: {
    Origin: 'http://127.0.0.1:5173', 'Content-Type': 'video/mp4', 'X-File-Name': encodeURIComponent('캐릭터.MP4'),
    'X-Expected-Revision': String(project.revision), 'X-Key-Color': '#00FF00', 'X-Key-Similarity': '0.2', 'X-Key-Blend': '0.1',
    ...headers,
  }, body: source});

  const preflight = await fetch(endpoint, {method: 'OPTIONS', headers: {Origin: 'http://127.0.0.1:5173'}});
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-Key-Color, X-Key-Similarity, X-Key-Blend/);
  assert.equal((await convert({'X-Key-Blend': '1.1'})).status, 400);
  assert.equal((await convert({'X-Expected-Revision': '2'})).status, 409);
  assert.equal((await convert({'Content-Type': 'video/webm'})).status, 415);
  assert.equal(attempts.length, 0);
  assert.equal((await convert()).status, 415);
  assert.equal((await (await fetch(projectUrl)).json()).revision, project.revision);

  const response = await convert();
  assert.equal(response.status, 201, await response.clone().text());
  const {project: saved, assetId} = await response.json();
  assert.equal(saved.revision, project.revision + 1);
  assert.equal(saved.assets.length, 1);
  assert.equal(saved.assets[0].id, assetId);
  assert.equal(saved.assets[0].name, '캐릭터.webm');
  assert.equal(saved.assets[0].mimeType, 'video/webm');
  assert.deepEqual(attempts[1].bytes, source);
  assert.deepEqual(attempts[1].settings, {color: '#00ff00', similarity: 0.2, blend: 0.1});
});

test('disconnecting a chroma-key request cancels conversion and leaves the project unchanged', {timeout: 5000}, async (t) => {
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const {origin, project} = await fixture(t, {chromaKeyConverter: ({signal}) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {stopped.resolve(); reject(signal.reason);}, {once: true});
    started.resolve();
  })});
  const url = `${origin}/projects/${project.id}`;
  const cancellation = new AbortController();
  const request = fetch(`${url}/chroma-key`, {method: 'POST', headers: {
    Origin: 'http://127.0.0.1:5173', 'Content-Type': 'video/mp4', 'X-File-Name': 'clip.mp4', 'X-Expected-Revision': '1',
  }, body: Buffer.from('MP4 upload'), signal: cancellation.signal});
  t.after(() => cancellation.abort());
  await started.promise;
  cancellation.abort();
  await assert.rejects(request, {name: 'AbortError'});
  await stopped.promise;
  const currentProject = await (await fetch(url)).json();
  assert.equal(currentProject.revision, project.revision);
  assert.deepEqual(currentProject.assets, []);
});
