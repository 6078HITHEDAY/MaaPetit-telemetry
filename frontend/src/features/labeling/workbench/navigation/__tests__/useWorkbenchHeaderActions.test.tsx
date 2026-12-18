// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../../api/client';
import type { DatasetItem } from '../../../../../api/types';
import type { AnnotationMutations, DraftAccess } from '../../draft';
import type { WorkbenchLease, WorkbenchState } from '../../session';
import { useWorkbenchHeaderActions } from '../useWorkbenchHeaderActions';

function makeItem(id: number, status: DatasetItem['status']): DatasetItem {
  return {
    id,
    dataset_id: 'ds1',
    token: `token-${id}`,
    image_token: `image-${id}`,
    mask_token: '',
    name: `${id}.png`,
    split: 'train',
    width: 100,
    height: 100,
    status,
    lock_owner: '',
    lock_session_id: '',
    lock_expires_at: 0,
    boxes: [],
    box_count: 0,
    polygons: [],
    polygon_count: 0,
    annotation_version: 1,
    annotation_source: 'human',
    annotation_author: '',
    review_note: '',
    reviewed_by: '',
  };
}

function setupHeaderActions({
  activeItem = makeItem(1, 'in_review'),
  statusFilter = '',
  isDirty = false,
  autoSave = true,
  lockedByOther = false,
  draftLockedByOther,
  canReview = true,
  saveDraftNowResult = true,
}: {
  activeItem?: DatasetItem;
  statusFilter?: string;
  isDirty?: boolean;
  autoSave?: boolean;
  lockedByOther?: boolean;
  draftLockedByOther?: boolean;
  canReview?: boolean;
  saveDraftNowResult?: boolean;
} = {}) {
  const navigate = vi.fn();
  const notify = vi.fn();
  const releaseCurrentIfClean = vi.fn(async () => {});
  const saveDraftNow = vi.fn(async () => saveDraftNowResult);
  const reviewMutateAsync = vi.fn(async () => ({
    item: { ...activeItem, status: 'rejected' as DatasetItem['status'] },
  }));
  const submitMutateAsync = vi.fn(async () => ({ item: activeItem, version: 2 }));
  const releaseMutateAsync = vi.fn(async () => ({ ok: true }));
  const advanceToNextAvailable = vi.fn(async () => {});
  const handleSubmitError = vi.fn(() => true);
  let pendingDiscardAction: (() => void | Promise<void>) | null = null;
  const setPendingSwitchId = vi.fn();
  const setPendingDiscardAction = vi.fn((update: unknown) => {
    pendingDiscardAction =
      typeof update === 'function'
        ? (update as (prev: (() => void | Promise<void>) | null) => (() => void | Promise<void>) | null)(null)
        : (update as (() => void | Promise<void>) | null);
  });
  const abortStroke = vi.fn();

  const state = {
    statusFilter,
    setPendingSwitchId,
    setPendingDiscardAction,
  } as unknown as WorkbenchState;
  const session = {
    releaseCurrentIfClean,
    adoptLease: vi.fn(),
    clearLease: vi.fn(),
    markLockedByOther: vi.fn(),
  } as unknown as WorkbenchLease;
  const draftAccess = { getEditSeq: () => 4 } as unknown as DraftAccess;
  const submitMut = {
    mutateAsync: submitMutateAsync,
    isPending: false,
  } as unknown as AnnotationMutations['submitMut'];
  const reviewMut = {
    mutateAsync: reviewMutateAsync,
    isPending: false,
  } as unknown as AnnotationMutations['reviewMut'];
  const releaseMut = {
    mutateAsync: releaseMutateAsync,
  } as unknown as AnnotationMutations['releaseMut'];
  const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;

  const { result } = renderHook(() =>
    useWorkbenchHeaderActions({
      state,
      session,
      draftAccess,
      activeItem,
      datasetId: 'ds1',
      clientSessionId: 'sid',
      isDirty,
      autoSave,
      lockedByOther,
      draftLockedByOther,
      canReview,
      navigate,
      qc,
      submitMut,
      reviewMut,
      releaseMut,
      handleSubmitError,
      saveDraftNow,
      advanceToNextAvailable,
      abortStroke,
      notify,
    }),
  );

  return {
    result,
    navigate,
    notify,
    releaseCurrentIfClean,
    saveDraftNow,
    reviewMutateAsync,
    submitMutateAsync,
    releaseMutateAsync,
    advanceToNextAvailable,
    handleSubmitError,
    setPendingSwitchId,
    setPendingDiscardAction,
    abortStroke,
    runPendingDiscard: async () => {
      const action = pendingDiscardAction;
      pendingDiscardAction = null;
      await action?.();
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('leaveTo unsaved draft protection', () => {
  it('blocks leaving and notifies when manual save mode has dirty edits', async () => {
    const h = setupHeaderActions({ isDirty: true, autoSave: false });
    await act(async () => {
      await h.result.current.leaveTo('/datasets');
    });
    expect(h.notify).toHaveBeenCalledWith('当前有未保存修改，请先保存或放弃后再离开');
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.saveDraftNow).not.toHaveBeenCalled();
    expect(h.releaseCurrentIfClean).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('saves a dirty draft before leaving when autoSave is enabled', async () => {
    const h = setupHeaderActions({ isDirty: true, autoSave: true });
    await act(async () => {
      await h.result.current.leaveTo('/datasets');
    });
    expect(h.saveDraftNow).toHaveBeenCalledWith(false);
    expect(h.releaseCurrentIfClean).not.toHaveBeenCalled();
    expect(h.navigate).toHaveBeenCalledWith('/datasets');
  });

  it('cancels leaving when the pre-leave save fails', async () => {
    const h = setupHeaderActions({
      isDirty: true,
      autoSave: true,
      saveDraftNowResult: false,
    });
    await act(async () => {
      await h.result.current.leaveTo('/organize');
    });
    expect(h.saveDraftNow).toHaveBeenCalledWith(false);
    expect(h.releaseCurrentIfClean).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('releases the clean lease and navigates without saving', async () => {
    const h = setupHeaderActions({ activeItem: makeItem(3, 'pending'), isDirty: false });
    await act(async () => {
      await h.result.current.leaveTo('/datasets');
    });
    expect(h.saveDraftNow).not.toHaveBeenCalled();
    expect(h.releaseCurrentIfClean).toHaveBeenCalledWith(3);
    expect(h.navigate).toHaveBeenCalledWith('/datasets');
  });
  it('still guards dirty drafts when read-only comes from transient revalidation', async () => {
    const manual = setupHeaderActions({
      activeItem: makeItem(1, 'pending'),
      isDirty: true,
      autoSave: false,
      lockedByOther: true,
      draftLockedByOther: false,
    });
    await act(async () => {
      await manual.result.current.leaveTo('/datasets');
    });
    expect(manual.notify).toHaveBeenCalledWith('当前有未保存修改，请先保存或放弃后再离开');
    expect(manual.saveDraftNow).not.toHaveBeenCalled();
    expect(manual.navigate).not.toHaveBeenCalled();

    const auto = setupHeaderActions({
      activeItem: makeItem(1, 'pending'),
      isDirty: true,
      autoSave: true,
      lockedByOther: true,
      draftLockedByOther: false,
    });
    await act(async () => {
      await auto.result.current.leaveTo('/organize');
    });
    expect(auto.saveDraftNow).toHaveBeenCalledWith(false);
    expect(auto.navigate).toHaveBeenCalledWith('/organize');
  });

  it('asks for explicit discard confirmation when a save-blocked draft tries to leave', async () => {
    const h = setupHeaderActions({
      activeItem: makeItem(1, 'pending'),
      isDirty: true,
      autoSave: false,
      lockedByOther: true,
      draftLockedByOther: true,
    });
    await act(async () => {
      await h.result.current.leaveTo('/datasets');
    });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.saveDraftNow).not.toHaveBeenCalled();
    expect(h.setPendingDiscardAction).toHaveBeenCalledTimes(1);
    expect(h.navigate).not.toHaveBeenCalled();

    await act(async () => {
      await h.runPendingDiscard();
    });
    expect(h.releaseCurrentIfClean).toHaveBeenCalledWith(1);
    expect(h.navigate).toHaveBeenCalledWith('/datasets');
  });
});

describe('header actions abort active brush strokes', () => {
  it('aborts before leaving, taking over, submitting or requesting changes', async () => {
    const claimSpy = vi
      .spyOn(api, 'claimItem')
      .mockResolvedValue({ ok: true, item: makeItem(1, 'in_review') });

    const leave = setupHeaderActions({ activeItem: makeItem(3, 'pending'), isDirty: false });
    await act(async () => {
      await leave.result.current.leaveTo('/datasets');
    });
    expect(leave.abortStroke).toHaveBeenCalledTimes(1);
    expect(leave.abortStroke.mock.invocationCallOrder[0]).toBeLessThan(
      leave.releaseCurrentIfClean.mock.invocationCallOrder[0],
    );

    const takeover = setupHeaderActions({ activeItem: makeItem(1, 'in_review') });
    await act(async () => {
      await takeover.result.current.takeoverSameTab();
    });
    expect(takeover.abortStroke).toHaveBeenCalledTimes(1);
    expect(claimSpy).toHaveBeenCalled();

    const force = setupHeaderActions({ activeItem: makeItem(1, 'in_review') });
    await act(async () => {
      await force.result.current.forceTakeover();
    });
    expect(force.abortStroke).toHaveBeenCalledTimes(1);
    expect(force.abortStroke.mock.invocationCallOrder[0]).toBeLessThan(
      force.releaseMutateAsync.mock.invocationCallOrder[0],
    );

    const submit = setupHeaderActions({ activeItem: makeItem(1, 'pending') });
    await act(async () => {
      await submit.result.current.submitForReview();
    });
    expect(submit.abortStroke).toHaveBeenCalledTimes(1);
    expect(submit.abortStroke.mock.invocationCallOrder[0]).toBeLessThan(
      submit.submitMutateAsync.mock.invocationCallOrder[0],
    );

    const changes = setupHeaderActions({ statusFilter: 'in_review', canReview: true });
    await act(async () => {
      await changes.result.current.markNeedsChanges();
    });
    expect(changes.abortStroke).toHaveBeenCalledTimes(1);
    expect(changes.abortStroke.mock.invocationCallOrder[0]).toBeLessThan(
      changes.reviewMutateAsync.mock.invocationCallOrder[0],
    );

    claimSpy.mockRestore();
  });
});

describe('markNeedsChanges review targeting', () => {
  it('passes the captured item id and expected status explicitly to reviewMut', async () => {
    const h = setupHeaderActions({ statusFilter: 'in_review', canReview: true });
    await act(async () => {
      await h.result.current.markNeedsChanges();
    });
    expect(h.reviewMutateAsync).toHaveBeenCalledWith({
      itemId: 1,
      expectedStatus: 'in_review',
      decision: 'rejected',
      preserveRetained: true,
    });
    expect(h.notify).toHaveBeenCalledWith('已标记为需修改');
    expect(h.advanceToNextAvailable).toHaveBeenCalledWith(1, 'in_review');
  });

  it('does nothing when review is not allowed for the current item state', async () => {
    const notReviewable = setupHeaderActions({ activeItem: makeItem(1, 'pending') });
    await act(async () => {
      await notReviewable.result.current.markNeedsChanges();
    });
    expect(notReviewable.reviewMutateAsync).not.toHaveBeenCalled();

    const leaseBlocked = setupHeaderActions({ canReview: false });
    await act(async () => {
      await leaseBlocked.result.current.markNeedsChanges();
    });
    expect(leaseBlocked.reviewMutateAsync).not.toHaveBeenCalled();
  });
});
