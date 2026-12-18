// @vitest-environment jsdom
import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DatasetInfo, DatasetItem, MeResponse } from '../../../../../api/types';
import type { WorkbenchLease, WorkbenchState } from '../../session';
import { useWorkbenchState } from '../../session';
import {
  useAnnotationMutations,
  useAutosave,
  useDraftActions,
  useDraftRenderSnapshot,
  useDraftRuntime,
  useDraftSync,
} from '..';
import type { Autosave, AnnotationMutations, DraftActions, DraftRuntime } from '..';

const ME: MeResponse = {
  authenticated: true,
  public_origin: 'http://127.0.0.1:19426',
  login: 'alice',
  name: 'Alice',
  avatar_url: '',
  role: 'core',
  tier: 'core',
  tier_rank: 2,
  tier_code: 'core',
  tier_label: 'Core',
  is_admin: false,
  permissions: {},
  token_scopes: [],
};

const DATASET: DatasetInfo = {
  id: 'ds1',
  name: 'Precheck seg dataset',
  description: '',
  task_type: 'seg',
  classes: [{ id: 0, name: 'cat', label: 'cat', color: [255, 0, 0, 255] }],
  total_items: 1,
  status_counts: {},
  zip_filename: '',
  zip_size_bytes: 0,
  zip_sha256: '',
};

function makeItem(id: number, version: number): DatasetItem {
  return {
    id,
    dataset_id: 'ds1',
    token: `t${id}`,
    image_token: `img${id}`,
    mask_token: '',
    name: `${id}.png`,
    split: 'train',
    width: 100,
    height: 100,
    status: 'pending',
    lock_owner: '',
    lock_session_id: '',
    lock_expires_at: 0,
    boxes: [],
    box_count: 0,
    polygons: [],
    polygon_count: 0,
    annotation_version: version,
    annotation_source: 'human',
    annotation_author: '',
    review_note: '',
    reviewed_by: '',
  };
}

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function useMockSession(activeItem: DatasetItem | undefined): WorkbenchLease {
  const activeItemRef = useRef<DatasetItem | undefined>(activeItem);
  activeItemRef.current = activeItem;
  const leaseRef = useRef<number | null>(activeItem?.id ?? null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const noop = useCallback(() => {}, []);
  return {
    activeItem,
    retainedItem: undefined,
    isRetainedActive: false,
    activeBuffer: { activeItem, backing: 'page', leaseState: 'leased' },
    backing: 'page',
    leaseState: 'leased',
    retainedLeaseVerifiedId: null,
    retainedReadOnly: false,
    lockedByOther: false,
    lockOwnerDisplay: '',
    isSameUserOtherTab: false,
    lockState: null,
    hasLease: true,
    patchItem: noop,
    clearRetainedSnapshot: noop,
    markIntentionalRelease: noop,
    clearLease: noop,
    markLeaseHeld: noop,
    markLockedByOther: noop,
    clearLockState: noop,
    adoptLease: noop,
    releaseCurrentIfClean: async () => {},
    releaseLeaseForSwitch: noop,
    releaseKeepalive: noop,
    isLeaseHeld: () => leaseRef.current !== null,
    isMounted: () => mountedRef.current,
    getClaimedItemId: () => leaseRef.current,
    isLeaseHeldFor: (itemId: number) => leaseRef.current === itemId,
    isCurrentItem: (itemId: number) => activeItemRef.current?.id === itemId,
    isActiveItem: (itemId: number) => activeItemRef.current?.id === itemId,
    isIntentionallyReleased: () => false,
  } as unknown as WorkbenchLease;
}

interface Handle {
  state: WorkbenchState;
  runtime: DraftRuntime;
  autosave: Autosave;
  mutations: AnnotationMutations;
  draftActions: DraftActions;
}

interface HarnessOptions {
  needsRevalidation?: boolean;
  bindActivationEpoch?: boolean;
}

function Harness({
  item,
  handleRef,
  notify,
  needsRevalidation = false,
  bindActivationEpoch = false,
}: {
  item: DatasetItem;
  handleRef: MutableRefObject<Handle | null>;
  notify: (msg: string) => void;
} & HarnessOptions) {
  const qc = useQueryClient();
  const state = useWorkbenchState(item.id);
  const runtime = useDraftRuntime('sid');
  useDraftRenderSnapshot(runtime, {
    activeItem: item,
    dataset: DATASET,
    draft: state.draft,
    isDirty: state.isDirty,
    autoSave: state.autoSave,
    lockedByOther: false,
    needsRevalidation,
    datasetId: DATASET.id,
  });
  useDraftSync({ state, runtime, activeItem: item, isDirty: state.isDirty });
  const session = useMockSession(item);
  const mutations = useAnnotationMutations({
    state,
    runtime,
    session,
    datasetId: DATASET.id,
    activeItem: item,
    dataset: DATASET,
    draft: state.draft,
    clientSessionId: 'sid',
    isSeg: true,
    qc,
    notify,
    historyOpen: false,
    patchClassesInCache: vi.fn(),
  });
  const autosave = useAutosave({
    state,
    runtime,
    session,
    me: ME,
    qc,
    notify,
  });
  const draftActions = useDraftActions({
    activeItem: item,
    lockedByOther: false,
    needsRevalidation,
    submitMut: mutations.submitMut,
    handleSubmitError: autosave.handleSubmitError,
    draftAccess: runtime.access,
    notify,
    ...(bindActivationEpoch
      ? { getActivationEpoch: () => runtime.activationEpochRef.current }
      : {}),
  });
  handleRef.current = { state, runtime, autosave, mutations, draftActions };
  return null;
}

function renderHarness(item: DatasetItem, options: HarnessOptions = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const notify = vi.fn();
  const handleRef: MutableRefObject<Handle | null> = { current: null };
  const rendered = render(
    <QueryClientProvider client={qc}>
      <Harness
        item={item}
        handleRef={handleRef}
        notify={notify}
        needsRevalidation={options.needsRevalidation}
        bindActivationEpoch={options.bindActivationEpoch}
      />
    </QueryClientProvider>,
  );
  return { notify, handleRef, unmount: () => rendered.unmount() };
}

async function waitForLoaded(
  handleRef: MutableRefObject<Handle | null>,
  id: number,
  version: number,
) {
  await waitFor(() => {
    expect(handleRef.current?.runtime.loadedItemRef.current).toEqual({ id, ver: version });
  });
}

function markDirty(handle: Handle, seq = 1) {
  act(() => {
    handle.state.setIsDirty(true);
    handle.runtime.editSeqRef.current = seq;
    handle.runtime.savedSeqRef.current = 0;
    handle.runtime.ackedSeqRef.current = 0;
  });
}

describe('save prechecks and audit fixes', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('blocks saveDraftNow while lease revalidation is pending', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(200, { version: 2 }));
    vi.stubGlobal('fetch', fetchMock);
    const rendered = renderHarness(makeItem(1, 1), { needsRevalidation: true });
    await waitForLoaded(rendered.handleRef, 1, 1);
    const handle = rendered.handleRef.current!;
    markDirty(handle);

    let ok = true;
    await act(async () => {
      ok = await handle.draftActions.saveDraftNow(true);
    });

    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rendered.notify).toHaveBeenCalledWith('租约正在重新校验，请稍后再保存');
    expect(rendered.handleRef.current!.state.isDirty).toBe(true);
    expect(rendered.handleRef.current!.runtime.savedSeqRef.current).toBe(0);
  });

  it('does not report saved when the activation epoch changes while saveDraftNow is in flight', async () => {
    let resolveFetch!: (value: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(gate)
      .mockResolvedValue(makeResponse(200, { ok: true, version: 2, item: makeItem(1, 2) }));
    vi.stubGlobal('fetch', fetchMock);
    const rendered = renderHarness(makeItem(1, 1), { bindActivationEpoch: true });
    await waitForLoaded(rendered.handleRef, 1, 1);
    const handle = rendered.handleRef.current!;
    markDirty(handle);

    let pending!: Promise<boolean>;
    act(() => {
      pending = handle.draftActions.saveDraftNow(true);
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // A→B→A (or any activation change) bumps the epoch before the response lands.
    act(() => {
      handle.runtime.activationEpochRef.current += 1;
    });

    let ok: boolean | undefined;
    await act(async () => {
      resolveFetch(makeResponse(200, { ok: true, version: 2, item: makeItem(1, 2) }));
      ok = await pending;
    });

    expect(ok).toBe(false);
    expect(rendered.notify).not.toHaveBeenCalledWith('已保存');
  });

  it('reports 409 human_annotation_protected on manual save with a dedicated message', async () => {
    const item = makeItem(1, 1);
    const protectedItem = { ...item, status: 'in_review' as const, annotation_version: 2 };
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(409, {
        ok: false,
        error: 'human_annotation_protected',
        item: protectedItem,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const rendered = renderHarness(item);
    await waitForLoaded(rendered.handleRef, 1, 1);
    const handle = rendered.handleRef.current!;
    markDirty(handle);

    let ok = true;
    await act(async () => {
      ok = await handle.draftActions.saveDraftNow(true);
    });

    expect(ok).toBe(false);
    expect(handle.state.conflictModal).toBeNull();
    const msg = rendered.notify.mock.calls.at(-1)?.[0] as string;
    expect(msg).toContain('审核');
    expect(msg).not.toContain('版本冲突');
    expect(msg).not.toBe('保存失败');
  });
});
