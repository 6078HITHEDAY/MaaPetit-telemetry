// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DatasetItem } from '../../../../../api/types';
import type { DraftAccess } from '../runtime';
import { useDraftActions } from '../useDraftActions';

const ITEM: DatasetItem = {
  id: 1,
  dataset_id: 'ds1',
  token: 't1',
  image_token: 'img1',
  mask_token: '',
  name: '1.png',
  split: 'train',
  width: 100,
  height: 100,
  status: 'annotating',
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

function makeDraftAccess(): DraftAccess {
  return {
    read: () => ({ boxes: [], polygons: [] }),
    write: () => {},
    bumpEditSeq: () => {},
    getEditSeq: () => 3,
  };
}

function renderActions() {
  const mutateAsync = vi.fn().mockResolvedValue({ ok: true });
  const notify = vi.fn();
  const handleSubmitError = vi.fn(() => false);
  const { result } = renderHook(() =>
    useDraftActions({
      activeItem: ITEM,
      lockedByOther: false,
      submitMut: { isPending: false, mutateAsync } as never,
      handleSubmitError,
      draftAccess: makeDraftAccess(),
      notify,
    }),
  );
  return { result, mutateAsync, notify, handleSubmitError };
}

describe('useDraftActions saveDraftNow retained snapshot contract', () => {
  it('preserves the retained snapshot by default when keepLock is true', async () => {
    const { result, mutateAsync, notify } = renderActions();
    const ok = await result.current.saveDraftNow();
    expect(ok).toBe(true);
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 1,
        asDraft: true,
        keepLock: true,
        preserveRetained: true,
      }),
    );
    expect(notify).toHaveBeenCalledWith('已保存');
  });

  it('clears the retained snapshot only for explicit releasing saves (keepLock=false)', async () => {
    const { result, mutateAsync } = renderActions();
    const ok = await result.current.saveDraftNow(false);
    expect(ok).toBe(true);
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        keepLock: false,
        preserveRetained: false,
      }),
    );
  });
});
