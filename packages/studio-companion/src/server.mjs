import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createProjectStore, DEFAULT_DATA_DIR, MAX_ASSET_BYTES, StudioStoreError} from './project-store.mjs';
import {sendAssetBytes} from './asset-response.mjs';
import {convertChromaKey, validateChromaKeySettings} from './chroma-key.mjs';
import {createStudioController} from './studio-controller.mjs';
import {parseTool} from './codex-tools.mjs';
import {createWorkerPreviewRuntime} from './worker-preview-runtime.mjs';
import {createExportManager} from './export-manager.mjs';
import {exportProjectBundle, importProjectBundle, MAX_BUNDLE_JSON_BYTES} from './project-bundle.mjs';
import {workspaceMetadata, validateWorkspaceDirectory} from './storage-workspace.mjs';
import {createRetainedArtifacts} from './retained-artifacts.mjs';

const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://vyvyd.pages.dev'];
const JSON_BODY_LIMIT = 8 * 1024 * 1024;
const ASSET_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/webm']);
const error = (code, message, statusCode = 400) => new StudioStoreError(code, message, statusCode);
const contentType = (request) => String(request.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();

function assetUploadHeaders(request) {
  let name;
  try {name = decodeURIComponent(String(request.headers['x-file-name'] ?? ''));} catch {throw error('INVALID_FILE_NAME', '파일 이름을 읽을 수 없습니다.');}
  const revision = request.headers['x-expected-revision'];
  if (typeof revision !== 'string' || !/^[1-9]\d*$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
    throw error('INVALID_REVISION', '현재 수정 번호가 필요합니다.');
  }
  return {name, expectedRevision: Number(revision)};
}

const keyNumber = (value) => value === undefined ? undefined : typeof value === 'string' && value.trim() ? Number(value) : NaN;

function chromaKeyFilename(name) {
  if (!name.trim() || name.length > 255 || /[/\\\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') {
    throw error('INVALID_FILE_NAME', '경로가 없는 255자 이하의 파일 이름이 필요합니다.');
  }
  const stem = name.replace(/\.mp4$/i, '').trim() || 'chroma-key';
  return `${stem.slice(0, 250).toWellFormed()}.webm`;
}

const readBody = (request, limit) => new Promise((resolve, reject) => {
  if (Number(request.headers['content-length'] ?? 0) > limit) {
    request.resume();
    reject(error('BODY_TOO_LARGE', '요청 파일 또는 문서의 크기가 제한을 초과했습니다.', 413));
    return;
  }
  let size = 0;
  const chunks = [];
  const cleanup = () => {
    request.removeListener('data', onData);
    request.removeListener('end', onEnd);
    request.removeListener('error', onError);
    request.removeListener('aborted', onAborted);
  };
  const onData = (chunk) => {
    size += chunk.length;
    if (size > limit) {
      cleanup();
      chunks.length = 0;
      request.resume();
      reject(error('BODY_TOO_LARGE', '요청 파일 또는 문서의 크기가 제한을 초과했습니다.', 413));
    } else chunks.push(chunk);
  };
  const onEnd = () => {cleanup(); resolve(Buffer.concat(chunks));};
  const onError = (cause) => {cleanup(); reject(cause);};
  const onAborted = () => {cleanup(); reject(error('REQUEST_ABORTED', '요청이 중단되었습니다.'));};
  request.on('data', onData);
  request.on('end', onEnd);
  request.on('error', onError);
  request.on('aborted', onAborted);
});

const readJson = async (request, limit = JSON_BODY_LIMIT) => {
  if (contentType(request) !== 'application/json') throw error('UNSUPPORTED_CONTENT_TYPE', 'application/json 요청이 필요합니다.', 415);
  const bytes = await readBody(request, limit);
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
    return value;
  } catch {throw error('INVALID_JSON', 'JSON 객체를 읽을 수 없습니다.');}
};

const json = (response, statusCode, value) => {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body)});
  response.end(body);
};
const bundleBytes = (bundle) => {
  const bytes = Buffer.from(JSON.stringify(bundle));
  if (bytes.length > MAX_BUNDLE_JSON_BYTES) throw error('BUNDLE_TOO_LARGE', '프로젝트 파일 전체 크기는 145 MiB 이하여야 합니다.', 413);
  return bytes;
};

export function createStudioServer({dataDir = DEFAULT_DATA_DIR, allowedOrigins = [], previewRuntime, exportRenderer, exportDataDir, storageSettings,
  chromaKeyConverter = convertChromaKey} = {}) {
  const origins = new Set([...DEFAULT_ORIGINS, ...allowedOrigins].map((origin) => {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin === 'null') throw new TypeError('Allowed origins must be HTTP or HTTPS origins');
    return parsed.origin;
  }));
  const makeWorkspace = (directory, outputDirectory) => {
    let runtime, exports;
    const store = createProjectStore({dataDir: directory, cleanupDeletedProject: async (projectId) => {
      // Attempt both independently; leave the durable tombstone if either fails.
      const results = await Promise.allSettled([
        Promise.resolve().then(() => {if (typeof runtime.purgeProject !== 'function') throw new Error('Preview cleanup unavailable'); return runtime.purgeProject(projectId);}),
        exports.purgeProject(projectId),
      ]);
      if (results.some((result) => result.status === 'rejected')) throw new Error('Associated project files could not be removed');
    }});
    const metadata = workspaceMetadata(store.dataDir, {exportsDirectory: outputDirectory, persistent: storageSettings?.persistent === true});
    runtime = previewRuntime ?? createWorkerPreviewRuntime({storeDataDir: store.dataDir,
      previewDataDir: metadata.previewsDirectory, parentOrigins: [...origins]});
    const origin = () => `http://127.0.0.1:${server.address()?.port ?? 4180}`;
    const controller = createStudioController({store, runtime, origin});
    exports = createExportManager({store, runtime, dataDir: metadata.exportsDirectory,
      origin, ...(exportRenderer ? {runRender: exportRenderer} : {})});
    const retained = createRetainedArtifacts({projectsDirectory: metadata.projectsDirectory,
      previewsDirectory: metadata.previewsDirectory, exportsDirectory: metadata.exportsDirectory, runtime, exports});
    const result = {store, runtime, controller, exports, retained, metadata, recovering: true};
    result.recovery = Promise.resolve().then(() => store.recoverPendingDeletions()).finally(() => {result.recovering = false;});
    // The request path awaits this; avoid an unhandled rejection before the first request.
    void result.recovery.catch(() => undefined);
    return result;
  };
  let workspace = makeWorkspace(dataDir, exportDataDir);
  let activeMutations = 0;
  let switching = false;
  let deleting = false;
  let storageChanged = false;
  let convertingChromaKey = false;

  const server = createServer(async (request, response) => {
    let leased = false;
    response.setHeader('Vary', 'Origin');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Studio-Storage-Id', workspace.metadata.storageId);
    response.setHeader('Access-Control-Expose-Headers', 'X-Studio-Storage-Id');
    try {
      const hostname = String(request.headers.host ?? '').split(':', 1)[0];
      if (!['127.0.0.1', 'localhost'].includes(hostname)) throw error('HOST_NOT_ALLOWED', '로컬 주소에서만 프로젝트 서비스에 연결할 수 있습니다.', 403);
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      const pathname = (request.url ?? '/').split('?', 1)[0];
      if (pathname.includes('\\') || pathname.includes('%') || pathname.split('/').includes('..')) throw error('INVALID_PATH', '올바른 프로젝트 경로가 필요합니다.');
      // Opaque sandbox previews can only read immutable preview snapshots, never project APIs.
      if (pathname.startsWith('/previews/')) {
        // Older PNA clients preflight even read-only local resources. This must
        // run before the snapshot GET/HEAD handler, while retaining the same
        // exact-origin boundary as the project APIs.
        if (request.method === 'OPTIONS') {
          const previewOrigin = request.headers.origin;
          if (typeof previewOrigin !== 'string' || !origins.has(previewOrigin)) {
            throw error('ORIGIN_NOT_ALLOWED', '허용된 vyvyd 화면에서만 연결할 수 있습니다.', 403);
          }
          if (!['GET', 'HEAD'].includes(request.headers['access-control-request-method'])) {
            throw error('METHOD_NOT_ALLOWED', '미리보기 파일은 읽기만 가능합니다.', 405);
          }
          response.setHeader('Access-Control-Allow-Origin', previewOrigin);
          response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
          response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
          response.setHeader('Access-Control-Max-Age', '600');
          if (request.headers['access-control-request-private-network'] === 'true') response.setHeader('Access-Control-Allow-Private-Network', 'true');
          response.writeHead(204); response.end(); return;
        }
        if (!['GET', 'HEAD'].includes(request.method)) throw error('METHOD_NOT_ALLOWED', '미리보기 파일은 읽기만 가능합니다.', 405);
        const previewWorkspace = workspace;
        if (await previewWorkspace.runtime.handle(request, response)) return;
        throw error('NOT_FOUND', '미리보기 파일을 찾을 수 없습니다.', 404);
      }
      const origin = request.headers.origin;
      if (origin !== undefined) {
        if (typeof origin !== 'string' || !origins.has(origin)) throw error('ORIGIN_NOT_ALLOWED', '허용된 vyvyd 화면에서만 연결할 수 있습니다.', 403);
        response.setHeader('Access-Control-Allow-Origin', origin);
      }
      const mutation = request.method === 'POST' || request.method === 'PUT' || request.method === 'DELETE';
      // Node fetch also adds Sec-Fetch-Mode; Site/Dest identify browser requests without rejecting local CLI clients.
      if (mutation && origin === undefined && (request.headers['sec-fetch-site'] !== undefined || request.headers['sec-fetch-dest'] !== undefined)) {
        throw error('ORIGIN_REQUIRED', '브라우저 수정 요청에는 Origin이 필요합니다.', 403);
      }
      if (request.method === 'OPTIONS') {
        response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, X-File-Name, X-Expected-Revision, X-Studio-Storage-Id, X-Key-Color, X-Key-Similarity, X-Key-Blend');
        response.setHeader('Access-Control-Max-Age', '600');
        if (request.headers['access-control-request-private-network'] === 'true') response.setHeader('Access-Control-Allow-Private-Network', 'true');
        response.writeHead(204);
        response.end();
        return;
      }
      if (pathname === '/health' && request.method === 'GET') {
        json(response, 200, {service: 'vyvyd-studio', protocolVersion: 2, status: 'ok'});
        return;
      }
      if (pathname === '/storage') {
        if (request.method === 'GET') {json(response, 200, workspace.metadata); return;}
        if (request.method !== 'PUT') throw error('METHOD_NOT_ALLOWED', '작업 폴더 설정은 GET 또는 PUT을 사용합니다.', 405);
        const input = await readJson(request);
        if (input.expectedStorageId !== workspace.metadata.storageId) throw error('STORAGE_CHANGED', '작업 폴더가 변경되었습니다. 현재 폴더를 다시 확인해 주세요.', 409);
        if (switching || workspace.recovering || activeMutations > 0 || workspace.controller.busy() || workspace.exports.busy()) {
          throw error('STORAGE_BUSY', '저장·미리보기·출력 작업을 마친 뒤 작업 폴더를 변경해 주세요.', 409);
        }
        switching = true;
        let candidate;
        try {
          const currentLeaf = path.basename(workspace.metadata.projectsDirectory);
          const customLayout = (process.platform === 'win32' ? currentLeaf.toLowerCase() : currentLeaf) !== 'projects';
          if (customLayout && typeof input.baseDirectory === 'string' && path.isAbsolute(input.baseDirectory.trim())
            && workspaceMetadata(path.join(path.resolve(input.baseDirectory.trim()), currentLeaf)).workspaceKey === workspace.metadata.workspaceKey) {
            throw error('STORAGE_LEGACY_LAYOUT', '현재 폴더는 사용자 지정 구조입니다. 기존 실행 설정을 유지하거나 projects 하위 폴더를 사용하는 다른 작업 폴더를 선택해 주세요.', 409);
          }
          const baseDirectory = await validateWorkspaceDirectory(input.baseDirectory);
          const candidateDirectory = path.join(baseDirectory, 'projects');
          const metadata = workspaceMetadata(candidateDirectory);
          const persist = async () => {
            if (!storageSettings?.save) return;
            try {await storageSettings.save(baseDirectory);} catch {
              throw error('STORAGE_SETTINGS_FAILED', '작업 폴더 설정을 저장하지 못했습니다. 기존 폴더를 유지합니다.', 500);
            }
          };
          if (metadata.workspaceKey === workspace.metadata.workspaceKey) {await persist(); json(response, 200, workspace.metadata); return;}
          // Validate without removing pending tombstones before the candidate's
          // output and preview cleanup services are available.
          await createProjectStore({dataDir: candidateDirectory, cleanupDeletedProject: async () => {throw new Error('Deferred cleanup');}}).listProjects();
          candidate = makeWorkspace(candidateDirectory);
          await candidate.recovery;
          await candidate.exports.settled();
          await persist();
          const previous = workspace;
          workspace = candidate;
          candidate = null;
          storageChanged = true;
          response.setHeader('X-Studio-Storage-Id', workspace.metadata.storageId);
          await previous.exports.shutdown().catch(() => undefined);
          json(response, 200, workspace.metadata);
        } finally {
          if (candidate) await candidate.exports.shutdown().catch(() => undefined);
          switching = false;
        }
        return;
      }
      await workspace.recovery;
      if (switching) throw error('STORAGE_SWITCHING', '작업 폴더를 변경하고 있습니다. 잠시 후 다시 연결해 주세요.', 409);
      if (mutation && deleting) throw error('PROJECT_DELETE_BUSY', '프로젝트 삭제가 끝난 뒤 다시 시도해 주세요.', 409);
      const providedScope = request.headers['x-studio-storage-id'];
      const scopeQueries = requestUrl.searchParams.getAll('storageId');
      if (providedScope !== undefined && providedScope !== workspace.metadata.storageId
        || scopeQueries.length > 1 || scopeQueries.length === 1 && scopeQueries[0] !== workspace.metadata.storageId) {
        throw error('STORAGE_CHANGED', '작업 폴더가 변경되었습니다. 프로젝트 목록을 다시 읽어 주세요.', 409);
      }
      const refreshMcp = ['/codex/connect', '/codex/tools/studio_list_projects', '/codex/tools/studio_read_project'].includes(pathname);
      if (mutation && storageChanged && !providedScope && scopeQueries.length === 0 && !refreshMcp) {
        throw error('STORAGE_CHANGED', '작업 폴더가 변경되었습니다. 서비스를 다시 연결하고 최신 프로젝트를 읽어 주세요.', 409);
      }
      // Every request holds one immutable workspace context across all awaits.
      const {store, runtime, controller, exports, retained} = workspace;
      // Scoped reads may finish against their captured folder while switching.
      // Only writes and background jobs need to hold the switch gate.
      if (mutation) {activeMutations++; leased = true;}
      if (pathname.startsWith('/codex/')) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', 'MCP 요청은 POST를 사용합니다.', 405);
        if (origin !== undefined || request.headers['sec-fetch-site'] !== undefined || request.headers['sec-fetch-dest'] !== undefined) throw error('MCP_BROWSER_REQUEST_FORBIDDEN', 'MCP 연결은 로컬 Codex 프로세스에서만 사용할 수 있습니다.', 403);
        let clientName;
        try {clientName = decodeURIComponent(String(request.headers['x-studio-mcp-client'] ?? ''));} catch {throw error('INVALID_MCP_CLIENT', 'MCP 클라이언트 이름을 읽을 수 없습니다.');}
        if (!clientName || clientName.length > 80 || /[\u0000-\u001f\u007f]/.test(clientName)) throw error('INVALID_MCP_CLIENT', 'MCP 클라이언트 정보가 필요합니다.');
        const args = await readJson(request, 30 * 1024 * 1024);
        if (pathname === '/codex/connect') json(response, 200, controller.connect(clientName));
        else {
          const toolRoute = /^\/codex\/tools\/([a-z_]+)$/.exec(pathname);
          if (!toolRoute) throw error('NOT_FOUND', 'MCP 도구를 찾을 수 없습니다.', 404);
          let parsed;
          try {parsed = parseTool(toolRoute[1], args);} catch {throw error('INVALID_TOOL_ARGUMENTS', 'MCP 도구 인자가 올바르지 않습니다. 프로젝트 ID, 수정 번호와 요청 ID를 확인해 주세요.');}
          if (!parsed) throw error('UNKNOWN_TOOL', 'MCP 도구를 찾을 수 없습니다.', 404);
          json(response, 200, await controller.tool(parsed.definition.name, parsed.args, clientName));
        }
        return;
      }
      if (pathname === '/retained-artifacts') {
        if (request.method !== 'GET') throw error('METHOD_NOT_ALLOWED', '보관 파일 목록은 GET을 사용합니다.', 405);
        json(response, 200, await retained.list()); return;
      }
      const retainedRoute = /^\/retained-artifacts\/(export|preview)\/([^/]+)(\/file)?$/.exec(pathname);
      if (retainedRoute) {
        const [, kind, id, file] = retainedRoute;
        if (file && kind === 'export' && ['GET', 'HEAD'].includes(request.method)) {
          const projectIds = requestUrl.searchParams.getAll('projectId');
          if (projectIds.length !== 1) throw error('INVALID_ID', '프로젝트 ID가 필요합니다.');
          const item = await retained.requireItem(kind, id, projectIds[0]);
          const result = await exports.readResult(item.projectId, item.id);
          response.writeHead(200, {'Content-Type': result.mimeType, 'Content-Length': result.size,
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(result.filename)}`});
          if (request.method === 'HEAD') response.end(); else await pipeline(createReadStream(result.path), response);
          return;
        }
        if (!file && request.method === 'DELETE') {
          const input = await readJson(request);
          if (deleting || activeMutations !== 1 || controller.busy() || exports.busy()) throw error('PROJECT_BUSY', '저장, 미리보기 또는 출력 작업을 마친 뒤 삭제해 주세요.', 409);
          deleting = true;
          try {json(response, 200, await retained.remove(kind, id, input.projectId));} finally {deleting = false;}
          return;
        }
        throw error('METHOD_NOT_ALLOWED', '지원하지 않는 보관 파일 요청입니다.', 405);
      }
      if (pathname === '/projects') {
        if (request.method === 'GET') json(response, 200, await store.listProjects());
        else if (request.method === 'POST') json(response, 201, await store.createProject(await readJson(request)));
        else throw error('METHOD_NOT_ALLOWED', '지원하지 않는 요청 방식입니다.', 405);
        return;
      }
      if (pathname === '/projects/import') {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', '프로젝트 가져오기는 POST를 사용합니다.', 405);
        json(response, 201, await importProjectBundle(store, await readJson(request, MAX_BUNDLE_JSON_BYTES)));
        return;
      }
      const bundleRoute = /^\/projects\/([^/]+)\/bundle$/.exec(pathname);
      if (bundleRoute) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', '프로젝트 파일 만들기는 POST를 사용합니다.', 405);
        const input = await readJson(request);
        const bundle = await exportProjectBundle(store, bundleRoute[1], input.expectedRevision);
        const bytes = bundleBytes(bundle);
        response.writeHead(200, {'Content-Type': 'application/json', 'Content-Length': bytes.length,
          'Content-Disposition': `attachment; filename="project-v${bundle.project.revision}.vyvyd.json"`});
        response.end(bytes); return;
      }
      const bundleFileRoute = /^\/projects\/([^/]+)\/bundle\/([1-9]\d*)$/.exec(pathname);
      if (bundleFileRoute) {
        if (!['GET', 'HEAD'].includes(request.method)) throw error('METHOD_NOT_ALLOWED', '프로젝트 파일은 읽기만 가능합니다.', 405);
        const revision = Number(bundleFileRoute[2]);
        const snapshotStore = {readProject: (id) => store.readHistory(id, revision), readAsset: (id, assetId) => store.readAsset(id, assetId)};
        const bundle = await exportProjectBundle(snapshotStore, bundleFileRoute[1], revision);
        const bytes = bundleBytes(bundle);
        const filename = `${bundle.project.name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')}-v${revision}.vyvyd.json`;
        response.writeHead(200, {'Content-Type': 'application/json', 'Content-Length': bytes.length,
          'Content-Disposition': `attachment; filename="project-v${revision}.vyvyd.json"; filename*=UTF-8''${encodeURIComponent(filename)}`});
        response.end(request.method === 'HEAD' ? undefined : bytes); return;
      }
      const exportRoute = /^\/projects\/([^/]+)\/exports(?:\/([^/]+)(?:\/(cancel|retry|file))?)?$/.exec(pathname);
      if (exportRoute) {
        const [, projectId, jobId, action] = exportRoute;
        if (!jobId && request.method === 'GET') json(response, 200, await exports.list(projectId));
        else if (!jobId && request.method === 'POST') json(response, 202, await exports.start(projectId, await readJson(request)));
        else if (jobId && !action && request.method === 'GET') json(response, 200, await exports.get(projectId, jobId));
        else if (action === 'cancel' && request.method === 'POST') {await readJson(request); json(response, 200, await exports.cancel(projectId, jobId));}
        else if (action === 'retry' && request.method === 'POST') json(response, 202, await exports.retry(projectId, jobId, await readJson(request)));
        else if (action === 'file' && ['GET', 'HEAD'].includes(request.method)) {
          const result = await exports.readResult(projectId, jobId);
          response.writeHead(200, {'Content-Type': result.mimeType, 'Content-Length': result.size,
            'Content-Disposition': `attachment; filename="poster${path.extname(result.filename)}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`});
          if (request.method === 'HEAD') response.end();
          else await pipeline(createReadStream(result.path), response);
        } else throw error('METHOD_NOT_ALLOWED', '지원하지 않는 출력 요청 방식입니다.', 405);
        return;
      }
      const projectRoute = /^\/projects\/([^/]+)(\/delete)?$/.exec(pathname);
      if (projectRoute) {
        const policyRoute = Boolean(projectRoute[2]);
        if (!policyRoute && request.method === 'GET') json(response, 200, await store.readProject(projectRoute[1]));
        else if (!policyRoute && request.method === 'PUT') json(response, 200, await controller.save(projectRoute[1], await readJson(request)));
        else if (policyRoute && request.method === 'POST' || !policyRoute && request.method === 'DELETE') {
          const input = await readJson(request);
          // New clients use a distinct route with an explicit policy. An older
          // service returns 404 instead of silently ignoring a preserve choice.
          if (policyRoute && typeof input.deleteAssociatedFiles !== 'boolean') {
            throw error('INVALID_DELETE_OPTIONS', '출력 파일과 미리보기 삭제 여부를 확인해 주세요.');
          }
          // Legacy clients were told associated files would always be deleted.
          const deleteAssociatedFiles = policyRoute ? input.deleteAssociatedFiles : true;
          // Establish a service-wide write gate before the first await. A write
          // already admitted, a background compile, or an export must finish
          // before removing a project and its immutable history.
          if (deleting || activeMutations !== 1 || controller.busy() || exports.busy()) {
            throw error('PROJECT_BUSY', '저장, 미리보기 또는 출력 작업을 마친 뒤 삭제해 주세요.', 409);
          }
          deleting = true;
          controller.beginProjectDelete(projectRoute[1]);
          try {
            const result = await store.deleteProject(projectRoute[1], {expectedRevision: input.expectedRevision, deleteAssociatedFiles});
            controller.forgetProject(result.projectId);
            json(response, 200, result);
          } catch (cause) {
            controller.cancelProjectDelete(projectRoute[1]);
            throw cause;
          } finally {deleting = false;}
        }
        else throw error('METHOD_NOT_ALLOWED', '지원하지 않는 요청 방식입니다.', 405);
        return;
      }
      const historyRoute = /^\/projects\/([^/]+)\/history$/.exec(pathname);
      if (historyRoute) {
        if (request.method !== 'GET') throw error('METHOD_NOT_ALLOWED', '수정 이력은 GET으로 읽을 수 있습니다.', 405);
        json(response, 200, await store.listHistory(historyRoute[1]));
        return;
      }
      const historyPreviewRoute = /^\/projects\/([^/]+)\/history\/([^/]+)\/preview$/.exec(pathname);
      if (historyPreviewRoute) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', '저장 버전 미리보기는 POST를 사용합니다.', 405);
        if (!/^[1-9]\d*$/.test(historyPreviewRoute[2])) throw error('INVALID_REVISION', '올바른 수정 번호가 필요합니다.');
        await readJson(request);
        json(response, 200, await controller.previewVersion(historyPreviewRoute[1], Number(historyPreviewRoute[2])));
        return;
      }
      const historyVersionRoute = /^\/projects\/([^/]+)\/history\/([^/]+)$/.exec(pathname);
      if (historyVersionRoute) {
        if (request.method !== 'GET') throw error('METHOD_NOT_ALLOWED', '수정 이력은 GET으로 읽을 수 있습니다.', 405);
        if (!/^[1-9]\d*$/.test(historyVersionRoute[2])) throw error('INVALID_REVISION', '올바른 수정 번호가 필요합니다.');
        json(response, 200, await store.readHistory(historyVersionRoute[1], Number(historyVersionRoute[2])));
        return;
      }
      const requestRoute = /^\/projects\/([^/]+)\/requests\/([^/]+)$/.exec(pathname);
      if (requestRoute) {
        if (request.method !== 'GET') throw error('METHOD_NOT_ALLOWED', '요청 기록은 GET으로 읽을 수 있습니다.', 405);
        const receipt = await store.getRequest(requestRoute[1], requestRoute[2]);
        if (!receipt) throw error('REQUEST_NOT_FOUND', '반영된 요청 기록을 찾을 수 없습니다.', 404);
        json(response, 200, {projectId: requestRoute[1].toLowerCase(), requestId: receipt.requestId,
          appliedRevision: receipt.revision, kind: receipt.kind});
        return;
      }
      const restoreRoute = /^\/projects\/([^/]+)\/restore$/.exec(pathname);
      if (restoreRoute) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', '버전 복원은 POST를 사용합니다.', 405);
        json(response, 200, await controller.restoreVersion(restoreRoute[1], await readJson(request)));
        return;
      }
      const statusRoute = /^\/projects\/([^/]+)\/status$/.exec(pathname);
      if (statusRoute && request.method === 'GET') {
        json(response, 200, await controller.status(statusRoute[1]));
        return;
      }
      const compileRoute = /^\/projects\/([^/]+)\/compile$/.exec(pathname);
      if (compileRoute && request.method === 'POST') {
        const input = await readJson(request);
        json(response, 202, await controller.compile(compileRoute[1], input.expectedRevision));
        return;
      }
      const chromaKeyRoute = /^\/projects\/([^/]+)\/chroma-key$/.exec(pathname);
      if (chromaKeyRoute) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', 'MP4 배경 제거는 POST를 사용합니다.', 405);
        if (contentType(request) !== 'video/mp4') throw error('INVALID_CHROMA_KEY_INPUT', 'MP4 영상을 추가해 주세요.', 415);
        const {name, expectedRevision} = assetUploadHeaders(request);
        const filename = chromaKeyFilename(name);
        const settings = validateChromaKeySettings({color: request.headers['x-key-color'],
          similarity: keyNumber(request.headers['x-key-similarity']), blend: keyNumber(request.headers['x-key-blend'])});
        if (convertingChromaKey) throw error('CHROMA_KEY_BUSY', '다른 영상의 배경을 제거하고 있습니다. 잠시 후 다시 시도해 주세요.', 429);
        convertingChromaKey = true;
        const cancel = new AbortController();
        const stop = () => cancel.abort();
        response.once('close', stop);
        try {
          const project = await store.readProject(chromaKeyRoute[1]);
          if (project.revision !== expectedRevision) throw error('REVISION_CONFLICT', '프로젝트가 변경되었습니다. 최신 상태를 다시 열어 주세요.', 409);
          cancel.signal.throwIfAborted();
          const bytes = await readBody(request, MAX_ASSET_BYTES);
          const converted = await chromaKeyConverter({bytes, settings, signal: cancel.signal});
          cancel.signal.throwIfAborted();
          const saved = await store.uploadAsset(project.id, {expectedRevision, name: filename, mimeType: 'video/webm', bytes: converted});
          json(response, 201, {project: saved, assetId: saved.assets.at(-1).id});
          void controller.refresh(saved.id, saved.revision).catch(() => undefined);
        } finally {
          response.removeListener('close', stop);
          convertingChromaKey = false;
        }
        return;
      }
      const uploadRoute = /^\/projects\/([^/]+)\/assets$/.exec(pathname);
      if (uploadRoute) {
        if (request.method !== 'POST') throw error('METHOD_NOT_ALLOWED', '지원하지 않는 요청 방식입니다.', 405);
        const mimeType = contentType(request);
        if (!ASSET_TYPES.has(mimeType)) throw error('UNSUPPORTED_IMAGE_TYPE', 'PNG, JPEG, WebP, GIF 또는 VP9 알파 WebM 파일을 추가할 수 있습니다.', 415);
        const {name, expectedRevision} = assetUploadHeaders(request);
        const bytes = await readBody(request, MAX_ASSET_BYTES);
        const saved = await store.uploadAsset(uploadRoute[1], {expectedRevision, name, mimeType, bytes});
        json(response, 201, saved);
        void controller.refresh(saved.id, saved.revision).catch(() => undefined);
        return;
      }
      const assetRoute = /^\/projects\/([^/]+)\/assets\/([^/]+)$/.exec(pathname);
      if (assetRoute) {
        if (!['GET', 'HEAD'].includes(request.method)) throw error('METHOD_NOT_ALLOWED', '지원하지 않는 요청 방식입니다.', 405);
        const {asset, bytes} = await store.readAsset(assetRoute[1], assetRoute[2]);
        if (asset.video) {
          response.setHeader('Access-Control-Expose-Headers', 'X-Studio-Storage-Id, Accept-Ranges, Content-Range');
          sendAssetBytes(request, response, {bytes, mimeType: asset.mimeType});
          return;
        }
        response.writeHead(200, {'Content-Type': asset.mimeType, 'Content-Length': bytes.length});
        response.end(request.method === 'HEAD' ? undefined : bytes);
        return;
      }
      throw error('NOT_FOUND', '요청한 작업을 찾을 수 없습니다.', 404);
    } catch (cause) {
      request.resume();
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) {response.destroy(); return;}
      const known = cause instanceof StudioStoreError;
      json(response, known ? cause.statusCode : 500, {error: {code: known ? cause.code : 'INTERNAL_ERROR', message: known ? cause.message : '로컬 프로젝트 저장소에서 오류가 발생했습니다.', ...(known && cause.diagnostics ? {diagnostics: cause.diagnostics} : {})}});
    } finally {if (leased) activeMutations--;}
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.studio = Object.fromEntries(['store', 'controller', 'runtime', 'exports'].map((key) => [key, null]));
  for (const key of ['store', 'controller', 'runtime', 'exports']) Object.defineProperty(server.studio, key, {enumerable: true, get: () => workspace[key]});
  server.once('close', () => {void workspace.exports.shutdown();});
  return server;
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const port = Number(process.env.STUDIO_PORT ?? 4180);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('STUDIO_PORT must be between 1 and 65535');
  const server = createStudioServer({dataDir: process.env.STUDIO_DATA_DIR ?? DEFAULT_DATA_DIR, allowedOrigins: process.env.STUDIO_ALLOWED_ORIGIN ? [process.env.STUDIO_ALLOWED_ORIGIN] : []});
  server.listen(port, '127.0.0.1', () => process.stdout.write(`vyvyd studio: http://127.0.0.1:${port}\n`));
  server.on('error', (cause) => {process.stderr.write(`${cause.message}\n`); process.exitCode = 1;});
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {server.close(); void server.studio.exports.shutdown();});
}
