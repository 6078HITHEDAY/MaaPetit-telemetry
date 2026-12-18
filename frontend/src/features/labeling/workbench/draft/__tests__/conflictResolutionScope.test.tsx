// @vitest-environment jsdom
import { useCallback, useRef, useState } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../../api/client';
import type { BrushMask, DatasetInfo, DatasetItem, SegPolygon } from '../../../../../api/types';
import type { WorkbenchLease, WorkbenchState } from '../../session';
import type { ConflictIntent, ConflictModalState, LabelState } from '../../types';
import { useConflictResolution } from '../useConflictResolution';
import { useDraftRenderSnapshot, useDraftRuntime } from '../runtime';

const DATASET: DatasetInfo = {
  id: 'ds1',
  name: 'Conflict dataset',
  description: '',
  task_type: 'yolo',
  classes: [{ id: 0, name: 'cat', label: 'cat', color: [255, 0, 0, 255] }],
  total_items: 2,
  status_counts: {},
  zip_filename: '',
  zip_size_bytes: 0,
  zip_sha256: '',
};

const EMPTY_DRAFT: LabelState = { boxes: [], polygons: [], brush_masks: [] };

function makeItem(id: number, version: number, overrides: Partial<DatasetItem> = {}): DatasetItem {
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
    brush_masks: [],
    annotation_version: version,
    annotation_source: 'human',
    annotation_author: '',
    review_note: '',
    reviewed_by: '',
    ...overrides,
  };
}

interface HarnessOptions {
  item: DatasetItem;
  intent?: ConflictIntent;
  serverItem?: DatasetItem;
  draft?: LabelState;
  isSeg?: boolean;
  leaseHeld?: boolean;
  onReviewAdvance?: (
    itemId: number,
    intent: 'review' | 'approve',
    serverStatus: string,
  ) => void | Promise<void>;
}

function useHarness({
  item,
  intent = 'draft',
  serverItem,
  draft = EMPTY_DRAFT,
  isSeg = false,
  leaseHeld = true,
  onReviewAdvance,
}: HarnessOptions) {
  const runtime = useDraftRuntime('sid');
  useDraftRenderSnapshot(runtime, {
    activeItem: item,
    dataset: DATASET,
    draft,
    isDirty: true,
    autoSave: true,
    lockedByOther: false,
    datasetId: 'ds1',
  });
  const [conflictModal, setConflictModal] = useState<ConflictModalState | null>(() => ({
    baseVersion: 1,
    serverVersion: (serverItem ?? makeItem(item.id, 2)).annotation_version,
    serverItem: serverItem ?? makeItem(item.id, 2),
    intent,
    activationEpoch: runtime.activationEpochRef.current,
  }));
  const stableRef = useRef<{
    stateRefs: {
      setDraft: ReturnType<typeof vi.fn>;
      setUndoStack: ReturnType<typeof vi.fn>;
      setRedoStack: ReturnType<typeof vi.fn>;
      setIsDirty: ReturnType<typeof vi.fn>;
    };
    sessionSpies: {
      patchItem: ReturnType<typeof vi.fn>;
      adoptLease: ReturnType<typeof vi.fn>;
      clearLease: ReturnType<typeof vi.fn>;
      markLockedByOther: ReturnType<typeof vi.fn>;
    };
    submitMut: ReturnType<typeof vi.fn>;
    submitState: { isPending: boolean };
    notify: ReturnType<typeof vi.fn>;
    handleSubmitError: ReturnType<typeof vi.fn>;
  } | null>(null);
  if (!stableRef.current) {
    stableRef.current = {
      stateRefs: {
        setDraft: vi.fn(),
        setUndoStack: vi.fn(),
        setRedoStack: vi.fn(),
        setIsDirty: vi.fn(),
      },
      sessionSpies: {
        patchItem: vi.fn(),
        adoptLease: vi.fn(),
        clearLease: vi.fn(),
        markLockedByOther: vi.fn(),
      },
      submitMut: vi.fn().mockResolvedValue({ ok: true, version: 3, item: makeItem(item.id, 3) }),
      submitState: { isPending: false },
      notify: vi.fn(),
      handleSubmitError: vi.fn(() => false),
    };
  }
  const { stateRefs, sessionSpies, submitMut, submitState, notify, handleSubmitError } =
    stableRef.current;
  const submitMutHandle = {
    mutateAsync: submitMut,
    get isPending() {
      return submitState.isPending;
    },
  } as unknown as Parameters<typeof useConflictResolution>[0]['submitMut'];
  const noop = useCallback(() => {}, []);
  const state = {
    conflictModal,
    setConflictModal,
    draft,
    setDraft: stateRefs.setDraft,
    setUndoStack: stateRefs.setUndoStack,
    setRedoStack: stateRefs.setRedoStack,
    setIsDirty: stateRefs.setIsDirty,
    setSelectedTarget: noop,
    setHoverTarget: noop,
    setHoverHandle: noop,
    setHoverVertex: noop,
    setHoverEdge: noop,
    setHiddenKeys: noop,
    setLockedKeys: noop,
    setLabelPicker: noop,
  } as unknown as WorkbenchState;
  const session = {
    adoptLease: sessionSpies.adoptLease,
    clearLease: sessionSpies.clearLease,
    markLockedByOther: sessionSpies.markLockedByOther,
    patchItem: sessionSpies.patchItem,
    isActiveItem: (id: number) => item.id === id,
    isCurrentItem: (id: number) => item.id === id,
    isLeaseHeldFor: (id: number) => leaseHeld && item.id === id,
    isMounted: () => true,
  } as unknown as WorkbenchLease;

  const resolution = useConflictResolution({
    state,
    runtime,
    session,
    isSeg,
    clientSessionId: 'sid',
    qc: new QueryClient(),
    submitMut: submitMutHandle,
    handleSubmitError: handleSubmitError as (
      err: unknown,
      intent: ConflictIntent,
      itemId?: number,
    ) => boolean,
    notify: notify as (msg: string) => void,
    onReviewAdvance,
  });
  return {
    conflictModal,
    setConflictModal,
    resolution,
    runtime,
    stateRefs,
    sessionSpies,
    submitMut,
    submitState,
    notify,
    handleSubmitError,
  };
}

const SHARED_POLYGON: SegPolygon = {
  id: 'shared',
  cls: 0,
  points: [
    [0.1, 0.1],
    [0.5, 0.1],
    [0.3, 0.5],
  ],
};
const SHARED_BRUSH: BrushMask = {
  id: 'shared',
  cls: 0,
  mask: { format: 'rle', width: 4, height: 1, data: 'AAID' },
};

describe('useConflictResolution activation-scoped modal cleanup', () => {
  it('closes a stale conflict modal after switching items (A->B) and notifies nothing', () => {
    const item1 = makeItem(1, 1);
    const item2 = makeItem(2, 5);
    const { result, rerender } = renderHook(
      ({ item }) => useHarness({ item, serverItem: makeItem(item.id, 2) }),
      {
        initialProps: { item: item1 },
      },
    );

    expect(result.current.conflictModal).not.toBeNull();
    expect(result.current.conflictModal?.serverItem.id).toBe(1);

    act(() => {
      rerender({ item: item2 });
    });
    expect(result.current.conflictModal).toBeNull();

    // Returning to the original item (A->B->A) must not resurrect the old modal.
    act(() => {
      rerender({ item: item1 });
    });
    expect(result.current.conflictModal).toBeNull();
  });
});

describe('useConflictResolution merge fixes', () => {
  it('adoptLatest syncs the loaded item cursor and patches the item cache', () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2, {
      boxes: [{ cls: 0, cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 }],
    });
    const { result, rerender } = renderHook(() =>
      useHarness({ item, serverItem }),
    );

    act(() => {
      result.current.resolution.adoptLatest();
    });

    const h = result.current;
    expect(h.conflictModal).toBeNull();
    expect(h.runtime.loadedVersionRef.current).toBe(2);
    expect(h.runtime.loadedItemRef.current).toEqual({ id: 1, ver: 2 });
    expect(h.sessionSpies.patchItem).toHaveBeenCalledWith(serverItem);
    expect(h.stateRefs.setDraft).toHaveBeenCalledWith(
      expect.objectContaining({ boxes: serverItem.boxes }),
    );
    rerender();
  });

  it('mergeAndSave clears undo/redo history and resolves cross-shape region_id collisions', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2, { polygons: [SHARED_POLYGON], polygon_count: 1 });
    const draft: LabelState = {
      boxes: [],
      polygons: [],
      brush_masks: [SHARED_BRUSH],
    };
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, draft, isSeg: true }),
    );

    await act(async () => {
      await result.current.resolution.mergeAndSave();
    });

    const h = result.current;
    expect(h.stateRefs.setUndoStack).toHaveBeenCalledWith([]);
    expect(h.stateRefs.setRedoStack).toHaveBeenCalledWith([]);
    expect(h.stateRefs.setDraft).toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith('已智能合并并保存为新版本');
    const payload = h.submitMut.mock.calls[0][0] as {
      polygons: SegPolygon[];
      brushMasks: BrushMask[];
    };
    const ids = [
      ...payload.polygons.map((p) => p.id),
      ...payload.brushMasks.map((b) => b.id),
    ];
    expect(ids).toContain('shared');
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(payload.polygons[0].id).toBe('shared');
    expect(payload.brushMasks[0].id).not.toBe('shared');
    // Merged draft written to the canvas carries the resolved ids as well.
    const setDraftCall = h.stateRefs.setDraft.mock.calls[0][0] as LabelState;
    expect(setDraftCall.brush_masks[0].id).not.toBe('shared');
  });

  it('advances the queue after a review-intent merge save succeeds', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const onReviewAdvance = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'review', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.mergeAndSave();
    });

    expect(result.current.conflictModal).toBeNull();
    expect(onReviewAdvance).toHaveBeenCalledWith(1, 'review', 'pending');
    expect(result.current.submitMut).toHaveBeenCalledWith(
      expect.objectContaining({ asDraft: false, keepLock: false }),
    );
  });

  it('advances the queue after a review-intent overwrite succeeds', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const onReviewAdvance = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'review', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.overwrite();
    });

    expect(result.current.conflictModal).toBeNull();
    expect(onReviewAdvance).toHaveBeenCalledWith(1, 'review', 'pending');
    expect(result.current.submitMut).toHaveBeenCalledWith(
      expect.objectContaining({ asDraft: false, keepLock: false, forceOverwrite: true }),
    );
  });

  it('does not advance the queue for draft-intent merges', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const onReviewAdvance = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'draft', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.mergeAndSave();
    });

    expect(onReviewAdvance).not.toHaveBeenCalled();
  });

  it('submits approve intent with autoApprove and advances the queue with server status', async () => {
    const item = makeItem(1, 1, { status: 'in_review' });
    const serverItem = makeItem(1, 2, { status: 'in_review' });
    const onReviewAdvance = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'approve', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.mergeAndSave();
    });

    expect(result.current.submitMut).toHaveBeenCalledWith(
      expect.objectContaining({ asDraft: false, autoApprove: true, keepLock: false }),
    );
    expect(result.current.notify).toHaveBeenCalledWith('已智能合并并通过审核');
    expect(onReviewAdvance).toHaveBeenCalledWith(1, 'approve', 'in_review');
  });

  it('submits approve intent on overwrite with autoApprove and advances the queue', async () => {
    const item = makeItem(1, 1, { status: 'in_review' });
    const serverItem = makeItem(1, 2, { status: 'in_review' });
    const onReviewAdvance = vi.fn();
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'approve', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.overwrite();
    });

    expect(result.current.submitMut).toHaveBeenCalledWith(
      expect.objectContaining({
        asDraft: false,
        autoApprove: true,
        keepLock: false,
        forceOverwrite: true,
      }),
    );
    expect(result.current.notify).toHaveBeenCalledWith(
      '已覆盖并通过审核（对方版本仍保留在历史记录）',
    );
    expect(onReviewAdvance).toHaveBeenCalledWith(1, 'approve', 'in_review');
  });

  it('merges to canvas and re-acquires the lease without submitting or advancing', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const onReviewAdvance = vi.fn();
    const claimedItem = makeItem(1, 2);
    const claimSpy = vi
      .spyOn(api, 'claimItem')
      .mockResolvedValue({ ok: true, item: claimedItem });
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'review', onReviewAdvance }),
    );

    await act(async () => {
      await result.current.resolution.mergeToCanvas();
    });

    expect(claimSpy).toHaveBeenCalledWith({ itemId: 1, clientSessionId: 'sid' });
    expect(result.current.sessionSpies.adoptLease).toHaveBeenCalledWith(1, claimedItem);
    expect(result.current.submitMut).not.toHaveBeenCalled();
    expect(onReviewAdvance).not.toHaveBeenCalled();
    expect(result.current.runtime.loadedVersionRef.current).toBe(2);
    expect(result.current.notify).toHaveBeenCalledWith(
      '已合并到画布，请检查后点击「通过」提交',
    );
  });

  it('adoptLatest does nothing while a submit is pending', () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const { result } = renderHook(() => useHarness({ item, serverItem }));

    result.current.submitState.isPending = true;
    act(() => {
      result.current.resolution.adoptLatest();
    });

    expect(result.current.conflictModal).not.toBeNull();
    expect(result.current.runtime.loadedVersionRef.current).toBe(0);
    expect(result.current.stateRefs.setDraft).not.toHaveBeenCalled();
    expect(result.current.notify).not.toHaveBeenCalled();
  });

  it('ignores a mergeAndSave response that resolves after adoptLatest superseded it', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    const onReviewAdvance = vi.fn();
    let resolveSubmit!: (value: unknown) => void;
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'review', onReviewAdvance }),
    );
    result.current.submitMut.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    let mergePromise!: Promise<void>;
    act(() => {
      mergePromise = result.current.resolution.mergeAndSave();
    });
    expect(result.current.submitMut).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.resolution.adoptLatest();
    });
    expect(result.current.stateRefs.setDraft).toHaveBeenCalledTimes(1);
    expect(result.current.stateRefs.setUndoStack).toHaveBeenCalledTimes(1);
    expect(result.current.notify).toHaveBeenCalledWith('已切换为服务端最新版本 v2');

    await act(async () => {
      resolveSubmit({ ok: true, version: 3, item: makeItem(1, 3) });
      await mergePromise;
    });

    expect(result.current.stateRefs.setDraft).toHaveBeenCalledTimes(1);
    expect(result.current.stateRefs.setUndoStack).toHaveBeenCalledTimes(1);
    expect(result.current.notify).toHaveBeenCalledTimes(1);
    expect(onReviewAdvance).not.toHaveBeenCalled();
    expect(result.current.runtime.loadedVersionRef.current).toBe(2);
    expect(result.current.runtime.loadedItemRef.current).toEqual({ id: 1, ver: 2 });
  });

  it('releases a stale mergeToCanvas claim when another conflict modal supersedes it', async () => {
    const item = makeItem(1, 1);
    const serverItem = makeItem(1, 2);
    let resolveClaim!: (value: { ok: boolean; item: DatasetItem }) => void;
    const claimSpy = vi.spyOn(api, 'claimItem').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClaim = resolve;
        }),
    );
    const releaseSpy = vi
      .spyOn(api, 'releaseItem')
      .mockResolvedValue({ ok: true, item: serverItem });
    const { result } = renderHook(() =>
      useHarness({ item, serverItem, intent: 'review', leaseHeld: false }),
    );

    let mergePromise!: Promise<void>;
    act(() => {
      mergePromise = result.current.resolution.mergeToCanvas();
    });
    expect(claimSpy).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.setConflictModal({
        baseVersion: 1,
        serverVersion: 3,
        serverItem: makeItem(1, 3),
        intent: 'review',
        activationEpoch: result.current.runtime.activationEpochRef.current,
      });
    });

    await act(async () => {
      resolveClaim({ ok: true, item: makeItem(1, 2) });
      await mergePromise;
    });

    expect(result.current.sessionSpies.adoptLease).not.toHaveBeenCalled();
    expect(releaseSpy).toHaveBeenCalledWith({ itemId: 1, clientSessionId: 'sid' });
    expect(result.current.notify).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
