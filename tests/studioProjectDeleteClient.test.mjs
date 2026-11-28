import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInThisContext} from 'node:vm';
import {test} from 'node:test';
import ts from 'typescript';
import * as editHistory from '../packages/studio-runtime/src/edit-history.mjs';
import * as projectDraft from '../packages/studio-runtime/src/project-draft.mjs';
import * as layerEditor from '../packages/studio-runtime/src/layer-editor.mjs';
import * as layerMotion from '../packages/studio-runtime/src/layer-motion.mjs';
import * as layerTransform from '../packages/studio-runtime/src/layer-transform.mjs';
import * as confirmation from '../packages/studio-runtime/src/write-confirmation.mjs';
import * as projectModel from '../packages/studio-runtime/src/project-model.mjs';
import * as workspaceKeys from '../src/features/studio/studioWorkspaceKeys.mjs';

const transpile = (name) => ts.transpileModule(readFileSync(new URL(`../src/features/studio/${name}`, import.meta.url), 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020},
}).outputText;
const hookCode = transpile('useStudioEditor.ts');
const settingsCode = transpile('studioEditorSettings.ts');
const load = (code, require) => {const result = {}; runInThisContext(`(function(require, exports) {${code}\n})`)(require, result); return result;};
const settings = load(settingsCode, () => projectModel);
class ApiError extends Error {constructor(message, code, status) {super(message); this.code = code; this.status = status;}}
const storage = () => {const values = new Map(); return {getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key)};};
const makeProject = (name, id) => projectModel.createProjectDocument({name, composition: {width: 320, height: 400, fps: 24, durationInFrames: 48}}, {id});
const summary = (p) => ({id:p.id,name:p.name,revision:p.revision,updatedAt:p.updatedAt,composition:p.composition,assetCount:p.assets.length});

// Execute the actual editor hook with a minimal React host and an in-memory service.
function mount(initial) {
  const slots = [], pendingEffects = []; let cursor = 0, output, deletion;
  const docs = new Map(initial.map((p) => [p.id, p]));
  const localStorage = storage(), sessionStorage = storage(), timers = new Map(); let timerId = 0;
  const React = {
    useState(initialValue) {const index = cursor++; if (!slots[index]) slots[index] = {value:typeof initialValue === 'function' ? initialValue() : initialValue};
      return [slots[index].value, (next) => {slots[index].value = typeof next === 'function' ? next(slots[index].value) : next;}];},
    useRef(initialValue) {const index = cursor++; return slots[index] ??= {current:initialValue};},
    useMemo(create, deps) {const index = cursor++, old = slots[index]; if (!old || deps.some((v, i) => !Object.is(v, old.deps[i]))) slots[index] = {value:create(), deps}; return slots[index].value;},
    useCallback(create, deps) {return React.useMemo(() => create, deps);},
    useEffect(effect, deps) {const index = cursor++, old = slots[index]; if (!old || !deps || deps.some((v, i) => !Object.is(v, old.deps[i]))) {pendingEffects.push({index,effect,cleanup:old?.cleanup}); slots[index] = {deps};}},
  };
  const api = {
    health:async () => ({service:'vyvyd-studio',status:'ok',protocolVersion:2}), list:async () => [...docs.values()].map(summary),
    open:async (id) => {if (!docs.has(id)) throw new ApiError('missing','PROJECT_NOT_FOUND',404); return docs.get(id);},
    status:async (id) => ({revision:docs.get(id).revision,compile:{state:'ready'},mcp:{}}),
    history:async (id) => ({projectId:id,currentRevision:docs.get(id).revision,versions:[]}),
    deleteProject:async (id, revision, deleteAssociatedFiles) => {if (deletion) return deletion(id, revision, docs, deleteAssociatedFiles); docs.delete(id); return {projectId:id,deleted:true};},
  };
  const fakeWindow = {setTimeout:(fn) => {const id = ++timerId; timers.set(id,fn); return id;}, clearTimeout:(id) => timers.delete(id),
    setInterval:() => 1, clearInterval:() => {}, addEventListener:() => {}, removeEventListener:() => {}};
  const fakeDocument = {visibilityState:'visible',addEventListener:() => {},removeEventListener:() => {}};
  const original = {window:globalThis.window,document:globalThis.document,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage};
  Object.assign(globalThis, {window:fakeWindow,document:fakeDocument,localStorage,sessionStorage});
  const hook = load(hookCode, (name) => {
    if (name === 'react') return React;
    if (name.endsWith('/edit-history.mjs')) return editHistory;
    if (name.endsWith('/project-model.mjs')) return projectModel;
    if (name.endsWith('/project-draft.mjs')) return projectDraft;
    if (name.endsWith('/layer-editor.mjs')) return layerEditor;
    if (name.endsWith('/layer-motion.mjs')) return layerMotion;
    if (name.endsWith('/layer-transform.mjs')) return layerTransform;
    if (name.endsWith('/write-confirmation.mjs')) return confirmation;
    if (name === './studioEditorSettings') return settings;
    if (name === './studioApi') return {studioApi:api,StudioApiError:ApiError, STUDIO_ASSET_MAX_BYTES: 20 * 1024 * 1024,
      isStudioChromaSource: (file) => file.type === 'video/mp4'};
    if (name === './studioBundleApi') return {studioBundleApi:{}};
    if (name === './studioWorkspaceKeys.mjs') return workspaceKeys;
    throw new Error(`Unexpected dependency: ${name}`);
  });
  const render = () => {cursor = 0; output = hook.useStudioEditor(true, 'test-workspace');
    for (const {index,effect,cleanup} of pendingEffects.splice(0)) {cleanup?.(); slots[index].cleanup = effect();} return output;};
  const settle = async () => {for (let i=0;i<8;i++) {await Promise.resolve(); render();}};
  render();
  return {render,settle,api,docs,localStorage,sessionStorage, get value() {return output;},
    setDelete(handler) {deletion=handler;},
    close() {slots.forEach((slot) => slot?.cleanup?.()); for (const [key,value] of Object.entries(original)) {if (value === undefined) delete globalThis[key]; else globalThis[key]=value;}}};
}

const first = makeProject('첫 포스터','d5376239-b6e0-461f-944d-33747b8d5d38');
const second = makeProject('두 번째','59517e04-3cba-4371-ba8b-9497623a3cd3');
const transparentClip = {id: '01a0e519-0fc9-4b51-92c2-cfc495a503ee', name: 'cat.webm', mimeType: 'video/webm',
  size: 1024, relativePath: 'assets/01a0e519-0fc9-4b51-92c2-cfc495a503ee.webm', createdAt: first.createdAt,
  video: {width: 80, height: 100, fps: 24, durationInSeconds: 1}};

test('undo and removal explicitly clear an unsaved video layer from the current preview', async () => {
  const asset = transparentClip;
  const host = mount([{...first, assets: [asset]}]);
  try {
    host.api.status = async () => ({revision: first.revision, compile: {
      state: 'ready', revision: first.revision, previewUrl: 'http://127.0.0.1:4180/previews/test/player.html',
    }, mcp: {}});
    await host.settle();
    await host.value.openProject(first.id);
    host.render();

    host.value.addVideoLayer(asset.id);
    host.render();
    const id = host.value.selectedLayer;
    assert.equal(host.value.registry.find((layer) => layer.id === id)?.type, 'video');
    assert.deepEqual(host.value.previewEdits.videoLayers, {[id]: {assetId: asset.id}});

    host.value.undo();
    host.render();
    assert.deepEqual(host.value.previewEdits.videoLayers, {});
    assert.equal(host.value.dirty, false);

    host.value.redo();
    host.render();
    host.value.changeLayer(id, {loop: false, x: 42});
    host.render();
    assert.deepEqual(host.value.layerDraft[id], {loop: false, x: 42});
    host.value.removeVideoLayer(id);
    host.render();
    assert.deepEqual(host.value.previewEdits.videoLayers, {});
    assert.deepEqual(host.value.layerDraft, {});
    assert.equal(host.value.dirty, false);
  } finally {host.close();}
});

test('timeline drafts clamp only the playhead when the canvas shrinks and round-trip with a video layer', async () => {
  const id = 'studio-video-991898d2-955e-4f29-b696-fa583cafa51c';
  const host = mount([{...first, assets: [transparentClip], edits: {...first.edits, videoLayers: {[id]: {assetId: transparentClip.id}}}}]);
  try {
    host.api.status = async (projectId) => {
      const {revision} = host.docs.get(projectId);
      return {revision, compile: {state: 'ready', revision, previewUrl: `http://127.0.0.1:4180/previews/${revision}/player.html`}, mcp: {}};
    };
    host.api.save = async (project, revision) => {
      const saved = projectModel.validateProjectDocument({...project, revision: revision + 1});
      host.docs.set(saved.id, saved);
      return saved;
    };
    await host.settle();
    await host.value.openProject(first.id);
    host.render();
    const entry = {startFrame: 2, endFrame: 40, tracks: {opacity: [
      {frame: 2, value: 0.2, easing: 'ease-in-out'}, {frame: 37, value: 1},
    ]}, effects: {blend: 'screen'}};
    host.value.changeLayerMotion(id, entry);
    host.render();
    assert.deepEqual(host.value.previewEdits.layerMotion, {[id]: entry});
    host.value.undo();
    host.render();
    assert.deepEqual(host.value.previewEdits.layerMotion, {});
    host.value.redo();
    host.render();
    host.value.updateSourceFrame(37);
    host.render();
    host.value.setFields({...host.value.fields, seconds: '1'});
    host.render();
    host.render();
    assert.equal(host.value.frame, 23);
    assert.deepEqual(host.value.previewEdits.layerMotion, {[id]: entry});
    await host.value.save();
    host.render();
    assert.equal(host.value.dirty, false);
    assert.deepEqual(host.value.project.edits.layerMotion, {[id]: entry});
    await host.value.reopenProject();
    host.render();
    assert.deepEqual(host.value.previewEdits.layerMotion, {[id]: entry});
    host.value.removeVideoLayer(id);
    host.render();
    assert.deepEqual(host.value.previewEdits.layerMotion, {});
    host.value.undo();
    host.render();
    assert.deepEqual(host.value.previewEdits.layerMotion, {[id]: entry});
  } finally {host.close();}
});

test('chroma key keeps the returned WebM and adds a recoverable draft layer before the new preview is ready', async () => {
  const host = mount([first]);
  try {
    host.api.status = async (id) => {
      const {revision} = host.docs.get(id);
      return {revision, compile: {state: 'ready', revision, previewUrl: `http://127.0.0.1:4180/previews/${revision}/player.html`}, mcp: {}};
    };
    const mp4 = new File(['mp4'], 'cat.mp4', {type: 'video/mp4'});
    const settings = {color: '#0000ff', similarity: 0.15, blend: 0.08};
    let complete;
    host.api.chromaKey = (base, file, controls) => new Promise((resolve) => {
      assert.equal(base.revision, 1);
      assert.equal(file, mp4);
      assert.equal(controls, settings);
      complete = () => {
        const project = {...base, revision: 2, assets: [transparentClip]};
        host.docs.set(base.id, project);
        resolve({project, assetId: transparentClip.id});
      };
    });
    await host.settle();
    await host.value.openProject(first.id);
    host.render();
    host.value.setFields({...host.value.fields, name: '유지할 초안'});
    host.render();
    const converting = host.value.applyChromaKey(mp4, settings);
    host.render();
    assert.equal(host.value.chromaKeyRunning, true);
    assert.equal(await host.value.applyChromaKey(mp4, settings), false);
    complete();
    assert.equal(await converting, true);
    host.render();
    const id = host.value.selectedLayer;
    assert.equal(host.value.chromaKeyRunning, false);
    assert.equal(host.value.project.revision, 2);
    assert.equal(host.value.asset.id, transparentClip.id);
    assert.equal(host.value.fields.name, '유지할 초안');
    assert.equal(host.value.registry.find((layer) => layer.id === id)?.type, 'video');
    assert.equal(host.value.previewEdits.videoLayers, undefined);
    const draftKey = workspaceKeys.studioWorkspaceKeys('test-workspace').draftKey(first.id);
    const stored = projectDraft.parseStoredStudioDraft(JSON.parse(host.sessionStorage.getItem(draftKey)));
    assert.deepEqual(stored.snapshot.videoLayers, {[id]: {assetId: transparentClip.id}});
    await host.value.connect();
    host.render();
    assert.deepEqual(host.value.previewEdits.videoLayers, stored.snapshot.videoLayers);
    host.value.undo();
    host.render();
    assert.deepEqual(host.value.previewEdits.videoLayers, {});
    assert.equal(host.value.asset.id, transparentClip.id);
    assert.equal(host.value.fields.name, '유지할 초안');
  } finally {host.close();}
});

test('deleting another project preserves the current draft; deleting the current project clears only its selection', async () => {
  const host=mount([first,second]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.value.setFields({...host.value.fields,name:'유지할 초안'}); host.render();
    assert.equal(host.value.hasDeletionDraft(first.id),true); assert.equal(host.value.hasDeletionDraft(second.id),false);
    let choice;
    host.setDelete(async (id, _revision, docs, deleteAssociatedFiles) => {choice = deleteAssociatedFiles; docs.delete(id); return {projectId:id,deleted:true};});
    await host.value.deleteProject(summary(second), false); host.render();
    assert.equal(choice, false);
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'유지할 초안'); assert.equal(host.value.dirty,true);
    assert.deepEqual(host.value.projects.map((item) => item.id),[first.id]);
    await host.value.deleteProject(summary(first), true); host.render();
    assert.equal(choice, true);
    assert.equal(host.value.project,null); assert.equal(host.value.projects.length,0);
    assert.equal(host.localStorage.getItem(workspaceKeys.studioWorkspaceKeys('test-workspace').selectedKey),null);
  } finally {host.close();}
});

test('conflict preserves the draft, and a lost response is reconciled only after the project is absent', async () => {
  const host=mount([first,second]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.value.setFields({...host.value.fields,name:'보존할 초안'}); host.render();
    host.setDelete(async () => {throw new ApiError('changed','REVISION_CONFLICT',409);});
    await host.value.deleteProject(summary(first), true); host.render();
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'보존할 초안'); assert.equal(host.value.dirty,true);
    host.setDelete(async (id, _revision, docs) => {docs.delete(id); throw new ApiError('lost','CONNECTION_FAILED',0);});
    await host.value.deleteProject(summary(first), true); host.render();
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'보존할 초안');
    await host.value.connect(); host.render();
    assert.equal(host.value.project,null); assert.deepEqual(host.value.projects.map((item) => item.id),[second.id]);
    assert.match(host.value.error,/파일 정리 완료 여부/);
  } finally {host.close();}
});

test('an unrelated not-found error preserves the draft and a pending response is kept while the project still exists', async () => {
  const host=mount([first,second]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.value.setFields({...host.value.fields,name:'그대로 둘 초안'}); host.render();
    host.setDelete(async () => {throw new ApiError('missing','PROJECT_NOT_FOUND',404);});
    await host.value.deleteProject(summary(first), false); host.render();
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'그대로 둘 초안');
    host.setDelete(async () => {throw new ApiError('lost','CONNECTION_FAILED',0);});
    await host.value.deleteProject(summary(first), false); host.render(); await host.value.connect(); host.render();
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'그대로 둘 초안'); assert.equal(host.value.dirty,true);
    await host.value.deleteProject(summary(second), false); host.render();
    assert.match(host.value.error,/삭제 결과를 먼저 확인/); assert.ok(host.docs.has(second.id));
  } finally {host.close();}
});

test('partial disk cleanup is reported even after the project leaves the list', async () => {
  const host=mount([first]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.setDelete(async (id, _revision, docs) => {docs.delete(id); return {projectId:id,deleted:true,cleanupPending:true};});
    await host.value.deleteProject(summary(first), true); host.render();
    assert.equal(host.value.project,null); assert.match(host.value.error,/출력 파일 또는 미리보기 캐시 일부를 정리하지 못했습니다/);
  } finally {host.close();}
});

test('a legacy service missing the optional deletion endpoint preserves the draft and requests an update', async () => {
  const host=mount([first]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.value.setFields({...host.value.fields,name:'유지할 초안'}); host.render();
    host.setDelete(async () => {throw new ApiError('요청한 작업을 찾을 수 없습니다.','NOT_FOUND',404);});
    await host.value.deleteProject(summary(first), false); host.render();
    assert.equal(host.value.project.id,first.id); assert.equal(host.value.fields.name,'유지할 초안');
    assert.equal(host.value.dirty,true); assert.ok(host.docs.has(first.id)); assert.match(host.value.error,/업데이트하고 다시 시작/);
  } finally {host.close();}
});

test('cleanup warning does not claim retained outputs were supposed to be deleted', async () => {
  const host=mount([first]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    host.setDelete(async (id, _revision, docs) => {docs.delete(id); return {projectId:id,deleted:true,cleanupPending:true};});
    await host.value.deleteProject(summary(first), false); host.render();
    assert.match(host.value.error,/프로젝트 파일 일부/); assert.doesNotMatch(host.value.error,/출력 파일/);
  } finally {host.close();}
});

test('confirmed deletion is recorded before the response so it can be reconciled after a reload', async () => {
  const host=mount([first]); try {
    await host.settle(); await host.value.openProject(first.id); host.render();
    let release; const waiting=new Promise((resolve) => {release=resolve;});
    host.setDelete(async (id, _revision, docs) => {await waiting; docs.delete(id); return {projectId:id,deleted:true};});
    const pending=host.value.deleteProject(summary(first), true);
    const key=`${workspaceKeys.studioWorkspaceKeys('test-workspace').selectedKey}.pendingDelete`;
    assert.equal(JSON.parse(host.sessionStorage.getItem(key)).id,first.id);
    release(); await pending; host.render();
    assert.equal(host.sessionStorage.getItem(key),null); assert.equal(host.value.project,null);
  } finally {host.close();}
});
