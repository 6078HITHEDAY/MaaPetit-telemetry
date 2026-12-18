// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DatasetItem } from '../../../../../api/types';
import type { WorkbenchState } from '../../session';
import type { LabelState } from '../../types';
import { getModeHint } from '../getModeHint';
import { useToolSwitch } from '../hooks/useToolSwitch';
import { useWorkbenchCommands } from '../hooks/useWorkbenchCommands';

function makeItem(overrides: Partial<DatasetItem> = {}): DatasetItem {
  return {
    id: 1,
    dataset_id: 'ds1',
    token: 't1',
    image_token: 'img1',
    mask_token: '',
    name: 'a.png',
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
    annotation_version: 1,
    annotation_source: 'human',
    annotation_author: '',
    review_note: '',
    reviewed_by: '',
    ...overrides,
  };
}

function baseModeHint(overrides: Record<string, unknown> = {}) {
  return {
    activeItem: makeItem(),
    lockedByOther: false,
    isSameUserOtherTab: false,
    lockOwnerDisplay: 'alice',
    statusBlocked: false,
    isInReview: false,
    canReview: false,
    retainedReadOnly: false,
    needsRevalidation: false,
    leaseState: 'leased' as const,
    leaseInvalid: false,
    isSeg: false,
    tool: 'draw' as const,
    brushSize: 12,
    ...overrides,
  };
}

describe('getModeHint', () => {
  it('returns the approved hint for approved items and never the in_review branch', () => {
    const hint = getModeHint(
      baseModeHint({
        activeItem: makeItem({ status: 'approved' }),
        statusBlocked: true,
        isInReview: false,
        canReview: false,
      }),
    );
    expect(hint).toContain('样本已通过，仅可查看标注');
    expect(hint).not.toContain('待审核');
  });

  it('distinguishes reviewable in_review items from lease-blocked ones', () => {
    const reviewable = getModeHint(
      baseModeHint({
        activeItem: makeItem({ status: 'in_review' }),
        statusBlocked: true,
        isInReview: true,
        canReview: true,
      }),
    );
    expect(reviewable).toContain('待审核：可微调标注后点击「通过」或「需修改」完成审核');
    expect(reviewable).toContain('Shift/Alt+拖拽可平移画布');

    const blocked = getModeHint(
      baseModeHint({
        activeItem: makeItem({ status: 'in_review' }),
        statusBlocked: true,
        isInReview: true,
        canReview: false,
      }),
    );
    expect(blocked).toContain('审核租约由他人/其他标签页持有或正在校验');
    expect(blocked).toContain('只读模式');

    const notLeased = getModeHint(
      baseModeHint({
        activeItem: makeItem({ status: 'in_review' }),
        statusBlocked: true,
        isInReview: true,
        canReview: true,
        leaseState: 'released',
      }),
    );
    expect(notLeased).toContain('审核租约由他人/其他标签页持有或正在校验');

    const retained = getModeHint(
      baseModeHint({
        activeItem: makeItem({ status: 'in_review' }),
        statusBlocked: true,
        isInReview: true,
        canReview: true,
        retainedReadOnly: true,
      }),
    );
    expect(retained).toContain('审核租约由他人/其他标签页持有或正在校验');
  });

  it('explains other-tab takeover vs another owner lock', () => {
    const otherTab = getModeHint(
      baseModeHint({ lockedByOther: true, isSameUserOtherTab: true }),
    );
    expect(otherTab).toContain('在此标签页接管');
    const otherUser = getModeHint(
      baseModeHint({ lockedByOther: true, lockOwnerDisplay: 'bob' }),
    );
    expect(otherUser).toContain('正由 @bob 编辑');
  });

  it('covers retained/released revalidation and seg brush hints', () => {
    expect(
      getModeHint(baseModeHint({ retainedReadOnly: true, needsRevalidation: true })),
    ).toContain('保留样本租约校验失败，正在重新校验');
    expect(
      getModeHint(
        baseModeHint({
          leaseState: 'released',
          leaseInvalid: true,
          retainedReadOnly: false,
        }),
      ),
    ).toContain('样本不存在或租约已失效');
    expect(
      getModeHint(baseModeHint({ isSeg: true, tool: 'brush', brushSize: 24 })),
    ).toContain('大小 24px');
  });
});

describe('useToolSwitch', () => {
  function makeState(overrides: Record<string, unknown> = {}) {
    return {
      tool: 'edit',
      setTool: vi.fn(),
      setHoverTarget: vi.fn(),
      setHoverHandle: vi.fn(),
      setHoverVertex: vi.fn(),
      setHoverEdge: vi.fn(),
      setTwoClickAnchor: vi.fn(),
      setDrawingPoly: vi.fn(),
      setSelectedTarget: vi.fn(),
      setHiddenKeys: vi.fn(),
      setLockedKeys: vi.fn(),
      ...overrides,
    } as unknown as WorkbenchState;
  }

  const draft: LabelState = {
    boxes: [],
    polygons: [{ id: 'poly-1', cls: 0, points: [[0, 0], [1, 0], [1, 1]] }],
    brush_masks: [],
  };

  it('aborts an active brush stroke before switching tools and clears transient state', () => {
    const state = makeState();
    const abortStroke = vi.fn();
    const openPickerForShape = vi.fn();
    const { result } = renderHook(() =>
      useToolSwitch({
        state,
        draft,
        allHidden: false,
        lockedKeys: new Set(),
        lockedByOther: false,
        editing: { openPickerForShape } as never,
        abortStroke,
      }),
    );

    act(() => result.current.onSelectBrushTool());
    expect(abortStroke).toHaveBeenCalledTimes(1);
    expect(state.setTool).toHaveBeenCalledWith('brush');
    expect(state.setTwoClickAnchor).toHaveBeenCalledWith(null);
    expect(state.setDrawingPoly).toHaveBeenCalledWith([]);
    expect(state.setHoverTarget).toHaveBeenCalledWith(null);
    expect(state.setHoverEdge).toHaveBeenCalledWith(null);

    act(() => result.current.onSelectDrawTool());
    expect(state.setTool).toHaveBeenLastCalledWith('draw');
    expect(abortStroke).toHaveBeenCalledTimes(2);
  });

  it('blocks picker opening for locked regions and selects rows read-only safely', () => {
    const state = makeState();
    const abortStroke = vi.fn();
    const openPickerForShape = vi.fn();
    const { result, rerender } = renderHook(
      ({ lockedByOther, lockedKeys }) =>
        useToolSwitch({
          state,
          draft,
          allHidden: false,
          lockedKeys,
          lockedByOther,
          editing: { openPickerForShape } as never,
          abortStroke,
        }),
      { initialProps: { lockedByOther: false, lockedKeys: new Set<string>(['polygon:poly-1']) } },
    );

    act(() => result.current.openShapePickerFromList({ kind: 'polygon', id: 'poly-1' }, 1, 2, false));
    expect(openPickerForShape).not.toHaveBeenCalled();

    rerender({ lockedByOther: true, lockedKeys: new Set<string>() });
    act(() => result.current.selectShapeRow({ kind: 'polygon', id: 'poly-1' }));
    expect(state.setSelectedTarget).toHaveBeenCalledWith({ kind: 'polygon', id: 'poly-1' });
    expect(state.setTool).not.toHaveBeenCalledWith('edit');

    rerender({ lockedByOther: false, lockedKeys: new Set<string>() });
    act(() => result.current.openShapePickerFromList({ kind: 'polygon', id: 'poly-1' }, 5, 6, true));
    expect(abortStroke).toHaveBeenCalled();
    expect(state.setTool).toHaveBeenCalledWith('edit');
    expect(openPickerForShape).toHaveBeenCalledWith(
      { kind: 'polygon', id: 'poly-1' },
      5,
      6,
      false,
      true,
    );
  });
});

describe('useWorkbenchCommands', () => {
  function setup(overrides: Record<string, unknown> = {}) {
    const setPendingSwitchId = vi.fn();
    const switchToItem = vi.fn(async () => {});
    const goPrev = vi.fn();
    const goNext = vi.fn();
    const saveDraftNow = vi.fn(async () => true);
    const abortActiveStroke = vi.fn();
    const props = {
      state: { setPendingSwitchId } as Pick<WorkbenchState, 'setPendingSwitchId'>,
      activeItem: makeItem(),
      selectedId: 1,
      isDirty: true,
      saveBlocked: false,
      switchToItem,
      discardPendingSwitch: vi.fn(),
      saveAndSwitch: vi.fn(async () => {}),
      changePage: vi.fn(async () => {}),
      goPrev,
      goNext,
      claimNextAndSelect: vi.fn(async () => {}),
      verifyAndNext: vi.fn(async () => {}),
      handleStatusFilterChange: vi.fn(async () => {}),
      leaveTo: vi.fn(async () => {}),
      abortActiveStroke,
      saveDraftNow,
      actualSize: vi.fn(),
      ...overrides,
    };
    const { result } = renderHook(() => useWorkbenchCommands(props as never));
    return { result, setPendingSwitchId, switchToItem, goPrev, goNext, saveDraftNow, abortActiveStroke };
  }

  it('aborts the active stroke before paging and saving', () => {
    const h = setup();
    act(() => h.result.current.goPrev());
    act(() => h.result.current.goNext());
    act(() => void h.result.current.saveDraftNow());
    expect(h.abortActiveStroke).toHaveBeenCalledTimes(3);
    expect(h.goPrev).toHaveBeenCalledTimes(1);
    expect(h.goNext).toHaveBeenCalledTimes(1);
    expect(h.saveDraftNow).toHaveBeenCalledWith(undefined, undefined);
    expect(h.abortActiveStroke.mock.invocationCallOrder[0]).toBeLessThan(
      h.goPrev.mock.invocationCallOrder[0],
    );
  });

  it('opens the confirm modal instead of trapping on a save-blocked dirty draft', async () => {
    const h = setup({ saveBlocked: true, isDirty: true });
    await act(async () => {
      await h.result.current.requestSwitchToItem(2);
    });
    expect(h.abortActiveStroke).toHaveBeenCalledTimes(1);
    expect(h.setPendingSwitchId).toHaveBeenCalledWith(2);
    expect(h.switchToItem).not.toHaveBeenCalled();
  });

  it('switches directly when saving is not blocked and skips the same selected item', async () => {
    const h = setup({ saveBlocked: false, isDirty: true });
    await act(async () => {
      await h.result.current.requestSwitchToItem(2);
    });
    expect(h.switchToItem).toHaveBeenCalledWith(2);

    await act(async () => {
      await h.result.current.requestSwitchToItem(1);
    });
    expect(h.switchToItem).toHaveBeenCalledTimes(1);
  });

  it('exposes abortStroke through the shortcut command bag', () => {
    const h = setup();
    expect(h.result.current.shortcutCommands.abortStroke).toBe(h.abortActiveStroke);
  });
});
