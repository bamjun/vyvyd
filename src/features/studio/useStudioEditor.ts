import {useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react';
import type {PlayerRef} from '@remotion/player';
import {MAX_VIDEO_LAYERS, type ProjectDocument} from '../../../packages/studio-runtime/src/project-model.mjs';
import {beginEditHistory, cancelEditHistory, createEditHistory, endEditHistory, recordEditHistory, redoEditHistory, undoEditHistory, type EditHistory} from '../../../packages/studio-runtime/src/edit-history.mjs';
import {parseStoredStudioDraft, rebaseStudioDraft, studioDraftForProject, type StudioDraftSnapshot} from '../../../packages/studio-runtime/src/project-draft.mjs';
import {getLayerReorderPatch, readStudioLayerRegistry, type LayerGeometry} from '../../../packages/studio-runtime/src/layer-editor.mjs';
import {validateLayerMotion, type StudioLayerMotion, type StudioLayerMotionMap} from '../../../packages/studio-runtime/src/layer-motion.mjs';
import {getLayerAlignmentPatch, type LayerAlignment} from '../../../packages/studio-runtime/src/layer-transform.mjs';
import {confirmStudioWrite} from '../../../packages/studio-runtime/src/write-confirmation.mjs';
import {initialFields, settingsFor, type Fields} from './studioEditorSettings';
import {
  STUDIO_ASSET_MAX_BYTES, isStudioChromaSource, studioAssetMimeType, studioApi, StudioApiError,
  type ProjectHistory, type ProjectRuntimeStatus, type ProjectSummary, type StudioChromaKeySettings, type StudioTemplateId,
} from './studioApi';
import {studioBundleApi} from './studioBundleApi';
import {studioWorkspaceKeys} from './studioWorkspaceKeys.mjs';

type Preview = {projectId: string; revision: number; url: string};
type PendingWrite = {kind: 'save' | 'restore'; requestId: string; expectedRevision: number; submitted: StudioDraftSnapshot; project?: ProjectDocument; targetRevision?: number};
type Backup = {base: ProjectDocument; snapshot: StudioDraftSnapshot};
type Session = {base: ProjectDocument; history: EditHistory<StudioDraftSnapshot>; preview: Preview | null; runtime: ProjectRuntimeStatus | null; remote: ProjectDocument | null; pending: PendingWrite | null; selectedLayer: string | null; selectedAsset: string | null; editMode: boolean; request: string};
const read = (key: string, session = false) => {try {return (session ? sessionStorage : localStorage).getItem(key);} catch {return null;}};
const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const messageFor = (cause: unknown) => cause instanceof Error ? cause.message : '요청을 처리하지 못했습니다.';
const noVideoLayers = {};
const noLayerMotion: StudioLayerMotionMap = {};
const storedDraft = (key: string) => {try {return parseStoredStudioDraft(JSON.parse(read(key, true) ?? 'null'));} catch {return null;}};
const storedDeletion = (key: string): {id: string; name: string} | null => {try {const value = JSON.parse(read(key, true) ?? 'null'); return value && typeof value.id === 'string' && /^[0-9a-f-]{36}$/i.test(value.id) && typeof value.name === 'string' && value.name.length <= 80 ? {id: value.id, name: value.name} : null;} catch {return null;}};
const loadFrames = (frameKey: string): Record<string, number> => {try {const value: unknown = JSON.parse(read(frameKey) ?? '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) return {}; return Object.fromEntries(Object.entries(value).filter(([id, frame]) => /^[0-9a-f-]{36}$/i.test(id) && Number.isSafeInteger(frame) && Number(frame) >= 0).map(([id, frame]) => [id, Number(frame)]));} catch {return {};}};

export function useStudioEditor(isActive: boolean, workspaceKey?: string, beforeConnect?: () => Promise<boolean>, baseDirectory?: string) {
  const {selectedKey, frameKey, draftKey, backupKey} = useMemo(() => studioWorkspaceKeys(workspaceKey), [workspaceKey]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [editor, setEditor] = useState(() => createEditHistory<StudioDraftSnapshot>({fields: initialFields, layers: {}}));
  const [newFields, setNewFields] = useState<Fields>(initialFields);
  const [creating, setCreating] = useState(false);
  const [connected, setConnected] = useState(false);
  const [busy, setBusyState] = useState(false);
  const [chromaKeyRunning, setChromaKeyRunning] = useState(false);
  const [status, setStatus] = useState('로컬 서비스를 확인하고 있습니다…');
  const [error, setError] = useState('');
  const [draftNotice, setDraftNotice] = useState('');
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [selectedLayer, setSelectedLayer] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [editMode, setEditMode] = useState(true);
  const [runtimeStatus, setRuntimeStatus] = useState<ProjectRuntimeStatus | null>(null);
  const [remoteProject, setRemoteProject] = useState<ProjectDocument | null>(null);
  const [sourcePreview, setSourcePreview] = useState<Preview | null>(null);
  const [layerGeometry, setLayerGeometry] = useState<LayerGeometry[]>([]);
  const [layerNotice, setLayerNotice] = useState('');
  const [aiRequest, setAiRequest] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [pendingWrite, setPendingWriteState] = useState<PendingWrite | null>(null);
  const [recovery, setRecovery] = useState<Backup | null>(null);
  const [versionHistory, setVersionHistory] = useState<ProjectHistory | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<ProjectDocument | null>(null);
  const projectRef = useRef(project), editorRef = useRef(editor), busyRef = useRef(false), connectedRef = useRef(false);
  const pendingRef = useRef<PendingWrite | null>(null), cancelRef = useRef<(() => void) | null>(null);
  const sessions = useRef(new Map<string, Session>()), frames = useRef(loadFrames(frameKey));
  const deleteKey = `${selectedKey}.pendingDelete`;
  const uncertainDelete = useRef<{id: string; name: string} | null>(null);
  const beforeConnectRef = useRef(beforeConnect);
  beforeConnectRef.current = beforeConnect;
  const runtimeRef = useRef(runtimeStatus), previewRef = useRef(sourcePreview), remoteRef = useRef(remoteProject);
  const selectionRef = useRef({selectedLayer, selectedAsset, editMode, aiRequest});
  // Late responses must stay scoped to the project/operation that started them.
  const operation = useRef(0), initialized = useRef(false), mounted = useRef(true), persistTimer = useRef<number>();
  const chromaKeyAbort = useRef<AbortController | null>(null);
  const autoCompileKey = useRef('');
  const playerRef = useRef<PlayerRef>(null), assetInput = useRef<HTMLInputElement>(null);
  projectRef.current = project; editorRef.current = editor; runtimeRef.current = runtimeStatus; previewRef.current = sourcePreview; remoteRef.current = remoteProject;
  selectionRef.current = {selectedLayer, selectedAsset, editMode, aiRequest};
  const fields = editor.present.fields, layerDraft = editor.present.layers, videoLayers = editor.present.videoLayers, layerMotion = editor.present.layerMotion;
  const previewComposition = useMemo(() => {
    try {return project ? settingsFor(fields).composition : undefined;} catch {return project?.composition;}
  }, [project, fields]);
  const dirty = Boolean(project && !same(editor.present, studioDraftForProject(project)));
  const setBusy = useCallback((value: boolean) => {busyRef.current = value; setBusyState(value);}, []);
  const setPending = useCallback((value: PendingWrite | null) => {pendingRef.current = value; setPendingWriteState(value);}, []);

  const persist = useCallback(() => {
    const base = projectRef.current;
    if (!base) return;
    try {
      if (!same(editorRef.current.present, studioDraftForProject(base)) || pendingRef.current) sessionStorage.setItem(draftKey(base.id), JSON.stringify({version: 1, projectId: base.id, base, snapshot: editorRef.current.present, pending: pendingRef.current ?? undefined}));
      else sessionStorage.removeItem(draftKey(base.id));
      setDraftNotice('');
    } catch {setDraftNotice('현재 입력은 메모리에 유지됩니다. 이 브라우저의 임시 저장 공간이 부족해 새로고침 복구용 사본을 보관하지 못했습니다.');}
  }, [draftKey]);
  const schedulePersist = useCallback(() => {window.clearTimeout(persistTimer.current); persistTimer.current = window.setTimeout(persist, 200);}, [persist]);
  const replaceEditor = useCallback((history: EditHistory<StudioDraftSnapshot>) => {editorRef.current = history; setEditor(history); schedulePersist();}, [schedulePersist]);
  const beginInteraction = useCallback(() => replaceEditor(beginEditHistory(editorRef.current)), [replaceEditor]);
  const endInteraction = useCallback(() => replaceEditor(endEditHistory(editorRef.current)), [replaceEditor]);
  const registerCancel = useCallback((cancel: (() => void) | null) => {cancelRef.current = cancel;}, []);
  const cancelInteraction = useCallback(() => {cancelRef.current?.(); if (editorRef.current.transaction !== null) replaceEditor(cancelEditHistory(editorRef.current));}, [replaceEditor]);
  const commitInteraction = useCallback(() => {cancelRef.current?.(); replaceEditor(endEditHistory(editorRef.current));}, [replaceEditor]);
  const setFields = useCallback((next: Fields) => replaceEditor(recordEditHistory(editorRef.current, {...editorRef.current.present, fields: next})), [replaceEditor]);
  const undo = useCallback(() => {const active = editorRef.current.transaction !== null; if (active) cancelInteraction(); else replaceEditor(undoEditHistory(editorRef.current)); setError(''); setLayerNotice(''); setStatus('편집을 되돌렸습니다. 저장하면 프로젝트에 반영됩니다.');}, [cancelInteraction, replaceEditor]);
  const redo = useCallback(() => {const active = editorRef.current.transaction !== null; if (active) cancelInteraction(); else replaceEditor(redoEditHistory(editorRef.current)); setError(''); setLayerNotice(''); setStatus('편집을 다시 적용했습니다. 저장하면 프로젝트에 반영됩니다.');}, [cancelInteraction, replaceEditor]);
  const stash = useCallback(() => {
    const base = projectRef.current;
    if (!base) return;
    cancelInteraction(); persist();
    sessions.current.set(base.id, {base, history: editorRef.current, preview: previewRef.current, runtime: runtimeRef.current, remote: remoteRef.current, pending: pendingRef.current, ...selectionRef.current, request: selectionRef.current.aiRequest});
  }, [cancelInteraction, persist]);
  const updateSummary = useCallback((doc: ProjectDocument) => setProjects((previous) => [{id: doc.id, name: doc.name, revision: doc.revision, updatedAt: doc.updatedAt, composition: doc.composition, assetCount: doc.assets.length}, ...previous.filter((entry) => entry.id !== doc.id)]), []);

  const finishDeletion = useCallback((entry: {id: string; name: string}, cleanupUnknown = false) => {
    if (projectRef.current?.id === entry.id) {
      cancelInteraction(); window.clearTimeout(persistTimer.current);
      projectRef.current = null; setProject(null); setPending(null);
      setRuntimeStatus(null); runtimeRef.current = null; setSourcePreview(null); previewRef.current = null;
      setRemoteProject(null); remoteRef.current = null; setSelectedLayer(null); setSelectedAsset(null); setLayerGeometry([]);
      setLayerNotice(''); setDraftNotice(''); setVersionHistory(null); setSelectedVersion(null); setRecovery(null); setAiRequest(''); setCopyStatus('');
      const emptyEditor = createEditHistory<StudioDraftSnapshot>({fields: initialFields, layers: {}});
      editorRef.current = emptyEditor; setEditor(emptyEditor);
    }
    sessions.current.delete(entry.id); delete frames.current[entry.id]; uncertainDelete.current = null;
    try {
      sessionStorage.removeItem(draftKey(entry.id)); sessionStorage.removeItem(backupKey(entry.id)); sessionStorage.removeItem(deleteKey);
      if (localStorage.getItem(selectedKey) === entry.id) localStorage.removeItem(selectedKey);
      localStorage.setItem(frameKey, JSON.stringify(frames.current));
    } catch { /* The deleted project's stale local session cannot recreate the project. */ }
    setProjects((previous) => previous.filter((item) => item.id !== entry.id));
    setStatus(`“${entry.name}” 프로젝트가 삭제되었습니다.`);
    if (cleanupUnknown) setError('프로젝트가 목록에서 삭제된 것을 확인했습니다. 연결이 끊겨 파일 정리 완료 여부는 확인할 수 없습니다.');
  }, [backupKey, cancelInteraction, deleteKey, draftKey, frameKey, selectedKey, setPending]);

  const acceptProject = useCallback((doc: ProjectDocument, preserveDraft = false, deltaBase?: StudioDraftSnapshot, reset = false) => {
    const previous = projectRef.current;
    const sameProject = previous?.id === doc.id;
    cancelInteraction();
    const baseline = studioDraftForProject(doc);
    const rebased = preserveDraft && sameProject && previous ? rebaseStudioDraft(deltaBase ?? studioDraftForProject(previous), editorRef.current.present, doc) : {snapshot: baseline, discarded: []};
    const sameSource = sameProject && same(previous!.source, doc.source);
    let nextHistory = sameSource && !reset ? recordEditHistory(editorRef.current, rebased.snapshot) : recordEditHistory(createEditHistory(baseline), rebased.snapshot);
    if (!preserveDraft && sameSource && !reset && same(editorRef.current.present, baseline)) nextHistory = editorRef.current;
    projectRef.current = doc; setProject(doc); replaceEditor(nextHistory); setRemoteProject(null); remoteRef.current = null; setCreating(false);
    setLayerNotice(rebased.discarded.length ? `새 소스에서 지원하지 않는 편집은 제외했습니다: ${rebased.discarded.join(', ')}. 나머지 입력을 확인하세요.` : '');
    const registry = readStudioLayerRegistry(doc, rebased.snapshot.videoLayers ?? noVideoLayers);
    setSelectedLayer((id) => sameProject && registry.some((layer) => layer.id === id) ? id : null);
    setSelectedAsset((id) => sameProject && doc.assets.some((asset) => asset.id === id) ? id : null);
    if (!sameProject) {setRuntimeStatus(null); setSourcePreview(null); runtimeRef.current = null; previewRef.current = null; setLayerGeometry([]); autoCompileKey.current = ''; setVersionHistory(null); setSelectedVersion(null);}
    setFrame(Math.max(0, Math.min(frames.current[doc.id] ?? 0, doc.composition.durationInFrames - 1)));
    try {localStorage.setItem(selectedKey, doc.id);} catch { /* Selection is also kept in memory. */ }
    updateSummary(doc); schedulePersist();
  }, [cancelInteraction, replaceEditor, schedulePersist, selectedKey, updateSummary]);
  const reconcile = useCallback((latest: ProjectDocument) => {
    const base = projectRef.current;
    if (!base || latest.id !== base.id) return;
    updateSummary(latest);
    if (latest.revision <= base.revision) return;
    if (!same(editorRef.current.present, studioDraftForProject(base)) || pendingRef.current) {
      setRemoteProject(latest); remoteRef.current = latest; setStatus(`저장본이 버전 ${latest.revision}로 변경됐습니다. 현재 입력을 유지했습니다.`);
    } else {acceptProject(latest, false, undefined, true); setStatus(`외부 변경을 반영했습니다. 버전 ${latest.revision}`);}
  }, [acceptProject, updateSummary]);
  const acceptRuntimeStatus = useCallback((id: string, next: ProjectRuntimeStatus) => {
    const base = projectRef.current;
    if (!mounted.current || base?.id !== id || next.revision < base.revision) return;
    setRuntimeStatus(next); runtimeRef.current = next;
    const compiled = next.compile;
    if (compiled.previewUrl && Number.isSafeInteger(compiled.revision) && Number(compiled.revision) >= 1 && Number(compiled.revision) <= base.revision) {
      setSourcePreview((previous) => {
        const value = previous?.projectId === id && (previous.revision > Number(compiled.revision) || previous.revision === compiled.revision && previous.url === compiled.previewUrl) ? previous : {projectId: id, revision: Number(compiled.revision), url: compiled.previewUrl!};
        previewRef.current = value; return value;
      });
    }
  }, []);
  const markFailure = useCallback((cause: unknown) => {
    if (!mounted.current) return;
    if (cause instanceof StudioApiError && (cause.status === 0 || cause.code === 'STORAGE_CHANGED')) {
      connectedRef.current = false; setConnected(false);
      setStatus(cause.code === 'STORAGE_CHANGED' ? '작업 폴더 변경됨 · 현재 입력과 되돌리기 이력 유지' : '연결 끊김 · 현재 입력과 되돌리기 이력 유지');
    }
    setError(messageFor(cause));
  }, []);
  // Keep only edits made after submission when a delayed write is confirmed.
  const acknowledge = useCallback((doc: ProjectDocument, pending: PendingWrite) => {
    setPending(null);
    acceptProject(doc, true, pending.submitted, pending.kind === 'restore');
    setStatus(`${pending.kind === 'restore' ? '저장 버전을 복원했습니다.' : '저장을 확인했습니다.'} 현재 버전 ${doc.revision}`);
    persist();
  }, [acceptProject, persist, setPending]);
  const refreshHistory = useCallback(async () => {
    const id = projectRef.current?.id;
    if (!mounted.current || !id || !connectedRef.current) return;
    try {const history = await studioApi.history(id); if (mounted.current && projectRef.current?.id === id) setVersionHistory(history);} catch (cause) {if (projectRef.current?.id === id) markFailure(cause);}
  }, [markFailure]);
  const resolvePending = useCallback(async (latest: ProjectDocument) => {
    const pending = pendingRef.current;
    if (!pending) return false;
    try {
      const receipt = await studioApi.receipt(latest.id, pending.requestId);
      const confirmed = await confirmStudioWrite(latest, receipt, {projectId: latest.id, requestId: pending.requestId}, studioApi.open);
      if (mounted.current && projectRef.current?.id === latest.id && pendingRef.current?.requestId === pending.requestId) acknowledge(confirmed, pending);
      return true;
    } catch (cause) {if (!(cause instanceof StudioApiError && cause.status === 404)) throw cause;}
    return false;
  }, [acknowledge]);

  const activate = useCallback(async (id: string, reopen = false) => {
    if (reopen && (!same(editorRef.current.present, studioDraftForProject(projectRef.current!)) || pendingRef.current) && !window.confirm('현재 입력을 버리고 최신 저장본을 읽을까요? 저장 버전은 유지됩니다.')) return;
    stash(); const token = ++operation.current; setBusy(true); setError('');
    let cached = reopen ? undefined : sessions.current.get(id);
    if (!cached && !reopen) {
      const local = storedDraft(draftKey(id));
      if (local) cached = {base: local.base, history: recordEditHistory(createEditHistory(studioDraftForProject(local.base)), local.snapshot), pending: local.pending ?? null, preview: null, runtime: null, remote: null, selectedLayer: null, selectedAsset: null, editMode: true, request: ''};
    }
    if (cached) {
      cancelInteraction(); projectRef.current = cached.base; setProject(cached.base); replaceEditor(cached.history); setPending(cached.pending);
      setRemoteProject(cached.remote); remoteRef.current = cached.remote; setSourcePreview(cached.preview); previewRef.current = cached.preview; setRuntimeStatus(cached.runtime); runtimeRef.current = cached.runtime;
      setSelectedLayer(cached.selectedLayer); setSelectedAsset(cached.selectedAsset); setEditMode(cached.editMode); setAiRequest(cached.request); setCreating(false); setLayerGeometry([]); setLayerNotice('');
      updateSummary(cached.base); setFrame(frames.current[id] ?? 0); setVersionHistory(null); setSelectedVersion(null);
      try {localStorage.setItem(selectedKey, id);} catch { /* Cached session remains active. */ }
    }
    const localRecovery = storedDraft(backupKey(id));
    const useRecovery = () => setRecovery(localRecovery ? {base: localRecovery.base, snapshot: localRecovery.snapshot} : null);
    if (cached) useRecovery();
    try {
      if (!connectedRef.current) {if (!cached) throw new Error('처음 여는 프로젝트는 서비스에 연결한 뒤 불러올 수 있습니다.'); setStatus('이 프로젝트의 미저장 입력을 복원했습니다. 연결 후 저장본과 비교합니다.'); return;}
      const latest = await studioApi.open(id);
      if (!mounted.current || operation.current !== token) return;
      if (!cached || reopen) {setPending(null); acceptProject(latest, false, undefined, true); useRecovery(); setStatus('저장된 프로젝트를 다시 열었습니다.');}
      else if (!await resolvePending(latest)) reconcile(latest);
      if (!mounted.current || operation.current !== token) return;
      const nextStatus = await studioApi.status(id);
      if (!mounted.current || operation.current !== token) return;
      acceptRuntimeStatus(id, nextStatus);
      void refreshHistory(); persist();
    } catch (cause) {if (operation.current === token) markFailure(cause);} finally {if (operation.current === token) setBusy(false);}
  }, [acceptProject, acceptRuntimeStatus, backupKey, cancelInteraction, draftKey, markFailure, persist, reconcile, refreshHistory, replaceEditor, resolvePending, selectedKey, setBusy, setPending, stash, updateSummary]);

  const connect = useCallback(async (initial = false) => {
    commitInteraction(); persist(); const token = ++operation.current; setBusy(true); setError('');
    try {
      if (beforeConnectRef.current && !await beforeConnectRef.current()) {
        if (mounted.current && token === operation.current) {connectedRef.current = false; setConnected(false); setStatus('작업 폴더를 확인하고 폴더 다시 열기를 눌러 주세요. 현재 입력은 보관했습니다.');}
        return;
      }
      if (!mounted.current || token !== operation.current) return;
      const health = await studioApi.health();
      if (health.service !== 'vyvyd-studio' || health.status !== 'ok' || ![1, 2].includes(health.protocolVersion)) throw new Error('포스터 메이커 서비스의 응답이 다릅니다.');
      const list = await studioApi.list();
      if (!mounted.current || token !== operation.current) return;
      connectedRef.current = true; setConnected(true); setProjects(list); autoCompileKey.current = ''; setStatus('로컬 서비스 연결됨');
      const pendingDeletion = uncertainDelete.current ?? storedDeletion(deleteKey);
      if (pendingDeletion && !list.some((item) => item.id === pendingDeletion.id)) finishDeletion(pendingDeletion, true);
      const id = projectRef.current?.id ?? (initial ? read(selectedKey) : null);
      if (id && list.some((item) => item.id === id)) {
        if (!projectRef.current) {setBusy(false); await activate(id); return;}
        const latest = await studioApi.open(id);
        if (token !== operation.current || projectRef.current?.id !== id) return;
        if (!await resolvePending(latest)) reconcile(latest);
        if (!mounted.current || token !== operation.current) return;
        const nextStatus = await studioApi.status(id);
        if (!mounted.current || token !== operation.current) return;
        acceptRuntimeStatus(id, nextStatus); void refreshHistory();
      }
    } catch (cause) {if (token === operation.current) {connectedRef.current = false; setConnected(false); markFailure(cause); const id = initial && !projectRef.current ? read(selectedKey) : null; if (id && storedDraft(draftKey(id))) {setBusy(false); await activate(id);}}}
    finally {if (token === operation.current) setBusy(false);}
  }, [acceptRuntimeStatus, activate, commitInteraction, deleteKey, draftKey, finishDeletion, markFailure, persist, reconcile, refreshHistory, resolvePending, selectedKey, setBusy]);
  useEffect(() => {mounted.current = true; if (!initialized.current) {initialized.current = true; void connect(true);} return () => {mounted.current = false; initialized.current = false; operation.current++; chromaKeyAbort.current?.abort(); window.clearTimeout(persistTimer.current); persist();};}, [connect, persist]);
  useEffect(() => {
    const id = project?.id;
    if (!id || !connected || creating) return;
    let disposed = false, polling = false;
    const poll = async () => {
      if (polling || busyRef.current) return;
      polling = true;
      try {
        const [latest, nextStatus] = await Promise.all([studioApi.open(id), studioApi.status(id)]);
        if (disposed || projectRef.current?.id !== id || busyRef.current) return;
        reconcile(latest); acceptRuntimeStatus(id, nextStatus);
        const key = `${id}-${latest.revision}`;
        if (nextStatus.revision === latest.revision && nextStatus.compile.state === 'idle' && autoCompileKey.current !== key) {autoCompileKey.current = key; const compiled = await studioApi.compile(id, latest.revision); if (!disposed) acceptRuntimeStatus(id, compiled);}
      } catch (cause) {if (!disposed && !(cause instanceof StudioApiError && cause.status === 409 && cause.code !== 'STORAGE_CHANGED')) markFailure(cause);} finally {polling = false;}
    };
    void poll(); const timer = window.setInterval(() => void poll(), 2000);
    const refresh = () => {if (document.visibilityState === 'visible') void poll();};
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh);
    return () => {disposed = true; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh);};
  }, [project?.id, connected, creating, acceptRuntimeStatus, markFailure, reconcile]);
  useEffect(() => {if (connected && project?.id) void refreshHistory();}, [connected, project?.id, project?.revision, refreshHistory]);
  useEffect(() => {
    const saveDraft = () => {persist(); try {localStorage.setItem(frameKey, JSON.stringify(frames.current));} catch { /* Frame stays in memory. */ }};
    const warn = (event: BeforeUnloadEvent) => {saveDraft(); const base = projectRef.current; if (base && (!same(editorRef.current.present, studioDraftForProject(base)) || pendingRef.current)) {event.preventDefault(); event.returnValue = '';}};
    window.addEventListener('pagehide', saveDraft); window.addEventListener('beforeunload', warn);
    return () => {window.removeEventListener('pagehide', saveDraft); window.removeEventListener('beforeunload', warn);};
  }, [frameKey, persist]);
  useEffect(() => {if (!isActive) {cancelInteraction(); playerRef.current?.pause(); persist();}}, [isActive, cancelInteraction, persist]);
  const updateSourceFrame = useCallback((nextFrame: number, save = false) => {const id = projectRef.current?.id; if (!id) return; frames.current[id] = nextFrame; setFrame(nextFrame); if (save) try {localStorage.setItem(frameKey, JSON.stringify(frames.current));} catch { /* Position remains in memory. */ }}, [frameKey]);
  useEffect(() => {
    if (previewComposition && frame >= previewComposition.durationInFrames) {
      updateSourceFrame(previewComposition.durationInFrames - 1, true);
    }
  }, [frame, previewComposition, updateSourceFrame]);
  const reportPreviewError = useCallback((message: string) => setError(`소스 미리보기 오류: ${message}`), []);
  const selectLayer = useCallback((id: string | null) => {setSelectedLayer(id); if (id) setEditMode(true);}, []);
  const changeLayer = useCallback((id: string, patch: Record<string, unknown | null>) => {
    const doc = projectRef.current, snapshot = editorRef.current.present;
    const layer = doc && readStudioLayerRegistry(doc, snapshot.videoLayers ?? noVideoLayers).find((item) => item.id === id);
    if (!layer) return;
    const next = {...snapshot.layers}, values = {...(next[id] as Record<string, unknown> | undefined)};
    for (const [key, value] of Object.entries(patch)) {if (!layer.editable.includes(key as typeof layer.editable[number])) continue; if (value === null) delete values[key]; else values[key] = value;}
    if (Object.keys(values).length) next[id] = values; else delete next[id];
    replaceEditor(recordEditHistory(editorRef.current, {...snapshot, layers: next})); setEditMode(true); setCopyStatus('');
  }, [replaceEditor]);
  const registry = useMemo(() => {
    try {
      return project && previewComposition
        ? readStudioLayerRegistry({...project, composition: previewComposition}, videoLayers ?? noVideoLayers)
        : [];
    } catch {return [];}
  }, [project, previewComposition, videoLayers]);
  const changeLayerMotion = (id: string, motion: StudioLayerMotion) => {
    if (busyRef.current || remoteRef.current || pendingRef.current || !registry.some((layer) => layer.id === id)) return;
    try {
      const {layerMotion: previous, ...snapshot} = editorRef.current.present;
      const next = {...previous};
      const validated = validateLayerMotion({[id]: motion}, registry)[id];
      if (validated) next[id] = validated;
      else delete next[id];
      replaceEditor(recordEditHistory(editorRef.current, {...snapshot, ...(Object.keys(next).length ? {layerMotion: next} : {})}));
      setEditMode(true); setCopyStatus(''); setLayerNotice('');
    } catch (cause) {setLayerNotice(messageFor(cause));}
  };
  useEffect(() => {
    if (selectedLayer && !registry.some((layer) => layer.id === selectedLayer)) setSelectedLayer(null);
  }, [registry, selectedLayer]);
  const appendVideoLayer = (assetId: string) => {
    const snapshot = editorRef.current.present;
    if (Object.keys(snapshot.videoLayers ?? noVideoLayers).length >= MAX_VIDEO_LAYERS) return false;
    const id = `studio-video-${crypto.randomUUID()}`;
    replaceEditor(recordEditHistory(editorRef.current, {...snapshot, videoLayers: {...snapshot.videoLayers, [id]: {assetId}}}));
    selectLayer(id);
    setLayerNotice('영상 레이어를 추가했습니다. 저장하면 프로젝트에 반영됩니다.');
    return true;
  };
  const addVideoLayer = (assetId: string) => {
    const base = projectRef.current;
    if (!base || busyRef.current || remoteRef.current || pendingRef.current
      || previewRef.current?.projectId !== base.id || previewRef.current.revision !== base.revision
      || !base.assets.some((asset) => asset.id === assetId && asset.video)) return;
    commitInteraction();
    appendVideoLayer(assetId);
  };
  const removeVideoLayer = (id: string) => {
    if (busyRef.current || remoteRef.current || pendingRef.current
      || !Object.prototype.hasOwnProperty.call(editorRef.current.present.videoLayers ?? noVideoLayers, id)) return;
    commitInteraction();
    const {videoLayers, layerMotion, ...snapshot} = editorRef.current.present;
    const nextVideoLayers = {...videoLayers};
    const nextLayerMotion = {...layerMotion};
    const layers = {...snapshot.layers};
    delete nextVideoLayers[id];
    delete nextLayerMotion[id];
    delete layers[id];
    replaceEditor(recordEditHistory(editorRef.current, {
      ...snapshot, layers, ...(Object.keys(nextVideoLayers).length ? {videoLayers: nextVideoLayers} : {}),
      ...(Object.keys(nextLayerMotion).length ? {layerMotion: nextLayerMotion} : {}),
    }));
    if (selectedLayer === id) selectLayer(null);
    setLayerNotice('영상 레이어를 제거했습니다. 저장하면 프로젝트에 반영됩니다.');
  };
  const reorderLayer = (direction: 'up' | 'down') => {const patch = getLayerReorderPatch(registry, editorRef.current.present.layers, layerGeometry, selectedLayer, direction); if (!patch) return; beginInteraction(); for (const [id, values] of Object.entries(patch)) changeLayer(id, values); endInteraction();};
  const alignLayer = (alignment: LayerAlignment) => {
    const selected = registry.find((layer) => layer.id === selectedLayer);
    const measured = layerGeometry.find((layer) => layer.id === selectedLayer);
    const tracks = selected ? editorRef.current.present.layerMotion?.[selected.id]?.tracks : undefined;
    if (!selected || !measured || !previewComposition || editingDisabled || tracks?.x?.length || tracks?.y?.length) return;
    const patch = getLayerAlignmentPatch(selected, editorRef.current.present.layers, measured, previewComposition, alignment);
    if (!patch) return;
    beginInteraction(); changeLayer(selected.id, patch); endInteraction();
    setLayerNotice('현재 프레임의 표시 영역을 기준으로 정렬했습니다. 저장하면 프로젝트에 반영됩니다.');
  };
  const measureLayers = useCallback((values: LayerGeometry[]) => setLayerGeometry(values), []);
  const save = async (retry = false) => {
    commitInteraction(); const base = projectRef.current; if (!base || !connectedRef.current) return;
    let pending = retry ? pendingRef.current : null;
    if (!pending) {
      if (pendingRef.current) {setError('결과를 확인하지 못한 저장 요청이 있습니다. 다시 연결하거나 같은 요청을 재시도하세요.'); return;}
      if (remoteRef.current) {setError('최신 저장본을 다시 읽거나 현재 입력을 최신 버전에 적용한 뒤 저장하세요.'); return;}
      let settings; try {settings = settingsFor(editorRef.current.present.fields);} catch (cause) {setError(messageFor(cause)); return;}
      const snapshot = editorRef.current.present;
      const edits = {backgroundColor: snapshot.fields.backgroundColor, layers: snapshot.layers,
        ...(snapshot.videoLayers ? {videoLayers: snapshot.videoLayers} : {}),
        ...(snapshot.layerMotion ? {layerMotion: snapshot.layerMotion} : {})};
      pending = {kind: 'save', requestId: crypto.randomUUID(), expectedRevision: base.revision, submitted: structuredClone(snapshot), project: {...base, name: settings.name, composition: settings.composition, edits}};
      setPending(pending); persist();
    }
    const token = ++operation.current; setBusy(true); setError('');
    try {
      const saved = pending.kind === 'save' ? await studioApi.save(pending.project!, pending.expectedRevision, pending.requestId) : (await studioApi.restore(base.id, pending.targetRevision!, pending.expectedRevision, pending.requestId)).project;
      if (mounted.current && token === operation.current && projectRef.current?.id === base.id) {acknowledge(saved, pending); void refreshHistory();}
    } catch (cause) {
      if (token !== operation.current) return;
      if (cause instanceof StudioApiError && cause.status !== 0 && cause.code !== 'STORAGE_CHANGED') {
        setPending(null);
        if (cause.status === 409 && cause.code !== 'STORAGE_CHANGED') {try {const latest = await studioApi.open(base.id); if (mounted.current && projectRef.current?.id === base.id) reconcile(latest);} catch { /* Original conflict remains visible. */ }}
      }
      markFailure(cause); persist();
    } finally {if (token === operation.current) setBusy(false);}
  };
  const createProject = async (templateId?: StudioTemplateId) => {
    let settings; try {settings = settingsFor(newFields);} catch (cause) {setError(messageFor(cause)); return;}
    stash(); const token = ++operation.current; setBusy(true); setError('');
    try {
      const doc = await studioApi.create(settings, templateId);
      if (token === operation.current) {
        setPending(null); acceptProject(doc, false, undefined, true); setRecovery(null);
        setStatus(templateId ? '템플릿으로 프로젝트를 만들고 저장했습니다.' : '빈 프로젝트를 만들고 저장했습니다.');
      }
    }
    catch (cause) {if (token === operation.current) markFailure(cause);} finally {if (token === operation.current) setBusy(false);}
  };
  const importProject = async (file: File) => {
    if (!connectedRef.current || busyRef.current) return;
    stash(); const token = ++operation.current; setBusy(true); setError('');
    try {
      const doc = await studioBundleApi.import(file);
      if (mounted.current && token === operation.current) {setPending(null); acceptProject(doc, false, undefined, true); setRecovery(null); setStatus('프로젝트 파일을 새 프로젝트로 가져왔습니다. 소스 미리보기를 준비합니다.');}
    } catch (cause) {if (token === operation.current) markFailure(cause);}
    finally {if (token === operation.current) setBusy(false);}
  };
  const deleteProject = async (entry: ProjectSummary, deleteAssociatedFiles: boolean) => {
    if (!connectedRef.current || busyRef.current) return;
    const unresolved = uncertainDelete.current ?? storedDeletion(deleteKey);
    if (unresolved && unresolved.id !== entry.id) {
      setError(`“${unresolved.name}” 삭제 결과를 먼저 확인해 주세요. 다시 연결하거나 해당 프로젝트 삭제를 다시 시도하세요.`);
      return;
    }
    const current = projectRef.current?.id === entry.id;
    const cached = sessions.current.get(entry.id);
    const draft = storedDraft(draftKey(entry.id));
    if (current ? Boolean(pendingRef.current) : Boolean(cached?.pending || draft?.pending)) {
      setError('이 프로젝트에 결과를 확인하지 못한 저장 요청이 있습니다. 프로젝트를 열어 저장 결과를 확인한 뒤 삭제하세요.');
      return;
    }
    const token = ++operation.current; setBusy(true); setError('');
    // Remember the confirmed intent before the request, including across reloads.
    uncertainDelete.current = {id: entry.id, name: entry.name};
    try {sessionStorage.setItem(deleteKey, JSON.stringify(uncertainDelete.current));} catch { /* Keep the confirmation in memory. */ }
    try {
      const revision = current ? projectRef.current!.revision : entry.revision;
      const result = await studioApi.deleteProject(entry.id, revision, deleteAssociatedFiles);
      if (!mounted.current || token !== operation.current) return;
      if (!result.deleted || result.projectId !== entry.id) throw new Error('삭제 결과를 확인하지 못했습니다. 목록을 다시 확인하세요.');
      finishDeletion(entry);
      if (result.cleanupPending) {setStatus(`“${entry.name}” 프로젝트를 목록에서 삭제했습니다.`); setError(deleteAssociatedFiles ? '프로젝트는 목록에서 삭제되었지만 프로젝트 파일, 출력 파일 또는 미리보기 캐시 일부를 정리하지 못했습니다. 작업 폴더를 확인해 주세요.' : '프로젝트는 목록에서 삭제되었지만 프로젝트 파일 일부를 정리하지 못했습니다. 작업 폴더를 확인해 주세요.');}
      try {const list = await studioApi.list(); if (mounted.current && token === operation.current) setProjects(list);} catch { /* The local list already reflects the confirmed deletion. */ }
    } catch (cause) {
      if (token !== operation.current) return;
      if (cause instanceof StudioApiError && cause.code === 'PROJECT_NOT_FOUND' && unresolved?.id === entry.id) {
        try {const list = await studioApi.list(); if (mounted.current && token === operation.current && !list.some((item) => item.id === entry.id)) {setProjects(list); finishDeletion(unresolved, true); return;}} catch { /* Preserve the draft until the outcome is verified. */ }
      }
      if (cause instanceof StudioApiError && cause.code === 'REVISION_CONFLICT') {
        try {const list = await studioApi.list(); if (mounted.current && token === operation.current) setProjects(list);} catch { /* Preserve the original conflict. */ }
      }
      markFailure(cause);
      if (cause instanceof StudioApiError && cause.status === 404 && cause.code === 'NOT_FOUND') {
        setError('현재 로컬 Studio 서비스는 선택한 삭제 옵션을 지원하지 않습니다. 서비스를 업데이트하고 다시 시작한 뒤 다시 시도해 주세요.');
      }
      if (cause instanceof StudioApiError && cause.status === 0) {
        setError('삭제 결과를 확인하지 못했습니다. 현재 초안은 보관했습니다. 다시 연결한 뒤 프로젝트 목록을 확인하세요.');
      } else if (!unresolved && cause instanceof StudioApiError && cause.status >= 400 && cause.status < 500) {
        uncertainDelete.current = null;
        try {sessionStorage.removeItem(deleteKey);} catch { /* There is no pending result to reconcile. */ }
      } else if (!(cause instanceof StudioApiError) || cause.status >= 500) {
        setError('삭제 결과를 확인하지 못했습니다. 현재 초안은 보관했습니다. 다시 연결한 뒤 프로젝트 목록을 확인하세요.');
      }
    } finally {if (token === operation.current) setBusy(false);}
  };
  const addAssets = async (files: File[]) => {
    const base = projectRef.current; if (!base || remoteRef.current || pendingRef.current || !files.length) return;
    commitInteraction(); const token = ++operation.current; setBusy(true); setError(''); let current = base, count = 0; const failures: string[] = [];
    try {for (const file of files) {
      const mimeType = studioAssetMimeType(file);
      if (!mimeType || file.size > STUDIO_ASSET_MAX_BYTES) {
        failures.push(`${file.name}: PNG·JPG·WebP·GIF 또는 투명 WebM(VP9 Alpha)을 파일당 20 MiB 이하로 추가하세요.`);
        continue;
      }
      try {
        const saved = await studioApi.addAsset(current, file);
        if (token !== operation.current) return;
        const newVideo = mimeType === 'video/webm' && saved.assets.find((asset) => asset.video && !current.assets.some((previous) => previous.id === asset.id));
        current = saved;
        acceptProject(current, true);
        if (newVideo) setSelectedAsset(newVideo.id);
        count++;
      }
      catch (cause) {failures.push(`${file.name}: ${messageFor(cause)}`); if (cause instanceof StudioApiError && [0, 409].includes(cause.status)) {markFailure(cause); if (cause.status === 409 && cause.code !== 'STORAGE_CHANGED') reconcile(await studioApi.open(base.id)); break;}}
    } setStatus(`${count}개 파일을 보관했습니다.`); setError(failures.join('\n'));}
    catch (cause) {if (token === operation.current) markFailure(cause);} finally {if (token === operation.current) setBusy(false); if (assetInput.current) assetInput.current.value = '';}
  };
  const applyChromaKey = async (file: File, settings: StudioChromaKeySettings) => {
    const base = projectRef.current;
    if (!base || !connectedRef.current || busyRef.current || remoteRef.current || pendingRef.current
      || Object.keys(editorRef.current.present.videoLayers ?? noVideoLayers).length >= MAX_VIDEO_LAYERS) return false;
    if (!isStudioChromaSource(file) || file.size < 1 || file.size > STUDIO_ASSET_MAX_BYTES) {
      setError('20 MiB 이하의 MP4 파일을 선택하세요.');
      return false;
    }
    commitInteraction();
    const token = ++operation.current;
    const controller = new AbortController();
    chromaKeyAbort.current = controller;
    setBusy(true); setChromaKeyRunning(true); setError(''); setStatus('동영상 배경을 제거하고 있습니다…');
    const isCurrent = () => mounted.current && token === operation.current && projectRef.current?.id === base.id;
    try {
      const {project: saved, assetId} = await studioApi.chromaKey(base, file, settings, controller.signal);
      if (!isCurrent()) return false;
      if (!assetId || saved.id !== base.id || saved.revision !== base.revision + 1
        || !saved.assets.some((asset) => asset.id === assetId && asset.video)) {
        throw new Error('변환된 프로젝트 영상 정보를 확인하지 못했습니다. 저장본을 확인한 뒤 다시 시도하세요.');
      }
      acceptProject(saved, true);
      setSelectedAsset(assetId);
      const layerAdded = appendVideoLayer(assetId);
      persist();
      setStatus(layerAdded ? '투명 WebM을 보관했습니다. 영상 레이어는 저장 버튼을 눌러 확정하세요.' : '투명 WebM을 보관했습니다. 영상 레이어 수를 줄인 뒤 파일에서 추가하세요.');
      return true;
    } catch (cause) {
      if (!isCurrent()) return false;
      markFailure(cause);
      if (cause instanceof StudioApiError && cause.code === 'REVISION_CONFLICT') {
        try {
          const latest = await studioApi.open(base.id);
          if (isCurrent()) reconcile(latest);
        } catch { /* Preserve the original conflict message. */ }
      } else if (cause instanceof StudioApiError && cause.status === 404 && cause.code === 'NOT_FOUND') {
        setError('배경 제거를 사용하려면 로컬 Studio 서비스를 업데이트하고 다시 시작하세요.');
      }
      return false;
    } finally {
      if (chromaKeyAbort.current === controller) chromaKeyAbort.current = null;
      if (isCurrent()) {setBusy(false); setChromaKeyRunning(false);}
    }
  };
  const compile = async () => {const base = projectRef.current; if (!base || !connectedRef.current) return; setError(''); try {acceptRuntimeStatus(base.id, await studioApi.compile(base.id, base.revision));} catch (cause) {if (projectRef.current?.id === base.id) markFailure(cause);}};
  const selectVersion = async (revision: number) => {const id = projectRef.current?.id; if (!id) return; setBusy(true); setError(''); const token = ++operation.current; try {const doc = await studioApi.version(id, revision); if (token === operation.current && projectRef.current?.id === id) setSelectedVersion(doc);} catch (cause) {if (token === operation.current) markFailure(cause);} finally {if (token === operation.current) setBusy(false);}};
  const rememberRecovery = (base: ProjectDocument) => {
    const backup = {base, snapshot: structuredClone(editorRef.current.present)};
    setRecovery(backup);
    try {sessionStorage.setItem(backupKey(base.id), JSON.stringify({version: 1, projectId: base.id, ...backup}));}
    catch {setDraftNotice('변경 전 입력은 메모리에 보관했습니다. 브라우저 임시 저장 공간이 부족합니다.');}
  };
  const restoreVersion = async () => {
    const base = projectRef.current; if (!base || !selectedVersion || selectedVersion.id !== base.id || remoteRef.current || pendingRef.current) return;
    commitInteraction();
    if (!same(editorRef.current.present, studioDraftForProject(base))) rememberRecovery(base);
    setPending({kind: 'restore', requestId: crypto.randomUUID(), expectedRevision: base.revision, targetRevision: selectedVersion.revision, submitted: structuredClone(editorRef.current.present)}); persist(); await save(true);
  };
  const restoreRecovery = () => {const base = projectRef.current; if (!base || !recovery || recovery.base.id !== base.id) return; cancelInteraction(); const result = rebaseStudioDraft(studioDraftForProject(recovery.base), recovery.snapshot, base); replaceEditor(recordEditHistory(editorRef.current, result.snapshot)); setLayerNotice(result.discarded.length ? `지원하지 않는 항목은 이전 초안에 계속 보관됩니다: ${result.discarded.join(', ')}` : '이전 미저장 입력을 가져왔습니다. 확인 후 저장하세요.');};
  const startCreating = () => {stash(); setCreating(true); setError('');};
  const adoptRemote = () => {const base = projectRef.current; if (!base || !remoteRef.current || pendingRef.current) return; if (rebaseStudioDraft(studioDraftForProject(base), editorRef.current.present, remoteRef.current).discarded.length) rememberRecovery(base); acceptProject(remoteRef.current, true, undefined, true); setStatus('변경한 입력만 최신 소스에 적용했습니다. 확인 후 저장하세요.'); setError('');};
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !project || creating || sourcePreview) return;
    const updateFrame = (event: {detail: {frame: number}}) => updateSourceFrame(event.detail.frame);
    const pause = () => updateSourceFrame(player.getCurrentFrame(), true);
    player.addEventListener('frameupdate', updateFrame); player.addEventListener('pause', pause);
    return () => {player.removeEventListener('frameupdate', updateFrame); player.removeEventListener('pause', pause);};
  }, [project, creating, sourcePreview, previewComposition, updateSourceFrame]);
  const previewVideoLayers = sourcePreview && sourcePreview.revision === project?.revision
    ? videoLayers ?? noVideoLayers
    : undefined;
  const previewLayerMotion = sourcePreview && sourcePreview.revision === project?.revision
    ? layerMotion ?? noLayerMotion
    : undefined;
  const previewEdits = useMemo(() => ({
    backgroundColor: fields.backgroundColor, layers: layerDraft, videoLayers: previewVideoLayers, layerMotion: previewLayerMotion,
  }), [fields.backgroundColor, layerDraft, previewVideoLayers, previewLayerMotion]);
  const inspectorDisabled = busy || Boolean(remoteProject);
  const editingDisabled = inspectorDisabled || sourcePreview?.projectId !== project?.id || sourcePreview?.revision !== project?.revision;
  const videoLayerLimitReached = Object.keys(videoLayers ?? noVideoLayers).length >= MAX_VIDEO_LAYERS;
  const asset = project?.assets.find((entry) => entry.id === selectedAsset);
  const requestText = project ? ['vyvyd 포스터 메이커 프로젝트를 현재 AI 대화에서 작업해 주세요.', baseDirectory ? `작업 폴더: ${baseDirectory}` : '', `프로젝트 ID: ${project.id}`, `저장된 수정 번호: ${project.revision}`, `프로젝트 이름: ${project.name}`, selectedLayer ? `선택한 레이어 ID: ${selectedLayer}` : '', aiRequest.trim() ? `요청: ${aiRequest.trim()}` : '요청: 이 프로젝트의 Remotion 소스를 작성하거나 수정해 주세요.', '먼저 vyvyd MCP에서 프로젝트와 소스, 파일, 편집 값을 읽어 주세요. expectedRevision을 확인하고 기존 직접 편집 값과 파일을 유지하세요.', dirty ? '브라우저에 미저장 설정·레이어 편집이 있으므로 저장본과 구분해 작업해 주세요.' : ''].filter(Boolean).join('\n') : '';
  const copyRequest = async () => {try {await navigator.clipboard.writeText(requestText); setCopyStatus('복사했습니다. MCP를 연결한 Codex 또는 Claude 대화에 붙여넣으세요.');} catch {setCopyStatus('복사 내용 보기에서 문구를 선택해 직접 복사하세요.');}};
  const keyboardShortcut = (event: KeyboardEvent<HTMLElement>) => {
    if (busy || remoteProject || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input,textarea,select,[contenteditable="true"]')) return;
    if (event.key.toLowerCase() === 'z') {event.preventDefault(); if (event.shiftKey) redo(); else undo();}
    else if (event.key.toLowerCase() === 'y') {event.preventDefault(); redo();}
  };
  return {projects, project, fields, setFields, newFields, setNewFields, creating, setCreating, connected, busy, status, error, setError, selectedAsset, setSelectedAsset, frame, runtimeStatus, remoteProject, sourcePreview, aiRequest, setAiRequest, copyStatus, setCopyStatus, layerDraft, layerMotion, selectedLayer, layerGeometry, editMode, setEditMode, layerNotice, draftNotice, dirty, registry, previewComposition, previewEdits, inspectorDisabled, editingDisabled, asset, requestText, pendingWrite, recovery, versionHistory, selectedVersion,
    playerRef, assetInput, connect, openProject: activate, reopenProject: () => project && activate(project.id, true), createProject, importProject, deleteProject, startCreating, save, addAssets, addVideoLayer, removeVideoLayer, videoLayerLimitReached, applyChromaKey, chromaKeyRunning, compile, copyRequest, selectLayer, changeLayer, measureLayers, updateSourceFrame, reportPreviewError, reorderLayer, alignLayer, adoptRemote,
    undo, redo, canUndo: editor.past.length > 0 || editor.transaction !== null, canRedo: editor.future.length > 0, beginInteraction, endInteraction, registerCancel, keyboardShortcut, refreshHistory, selectVersion, restoreVersion, restoreRecovery, changeLayerMotion,
    hasDraft: (id: string) => {const session = sessions.current.get(id); return Boolean(session && !same(session.history.present, studioDraftForProject(session.base)) || read(draftKey(id), true));},
    hasDeletionDraft: (id: string) => {const session = sessions.current.get(id); return Boolean(projectRef.current?.id === id && (dirty || recovery) || session && !same(session.history.present, studioDraftForProject(session.base)) || read(draftKey(id), true) || read(backupKey(id), true));}};
}
