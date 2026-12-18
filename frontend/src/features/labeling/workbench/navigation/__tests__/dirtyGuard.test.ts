import { describe, expect, it, vi } from 'vitest';
import type { DatasetItem } from '../../../../../api/types';
import { isDraftSaveBlocked } from '../../session';
import { guardDirtyDraft } from '../dirtyGuard';

function makeItem(): DatasetItem {
  return {
    id: 1,
    dataset_id: 'ds1',
    token: 't1',
    image_token: 'img1',
    mask_token: '',
    name: 'a.png',
    split: 'train',
    width: 640,
    height: 480,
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
  };
}

function baseOptions(overrides: Partial<Parameters<typeof guardDirtyDraft>[0]> = {}) {
  return {
    isDirty: true,
    activeItem: makeItem(),
    draftLockedByOther: false,
    autoSave: true,
    saveDraftNow: vi.fn(async () => true),
    notify: vi.fn(),
    unsavedMessage: '当前有未保存修改，请先保存或放弃后再翻页',
    isSeqCurrent: () => true,
    ...overrides,
  };
}

describe('guardDirtyDraft', () => {
  it('proceeds without saving when clean or missing an active item', async () => {
    for (const overrides of [{ isDirty: false }, { activeItem: undefined }]) {
      const opts = baseOptions(overrides);
      await expect(guardDirtyDraft(opts)).resolves.toBe('proceed');
      expect(opts.saveDraftNow).not.toHaveBeenCalled();
      expect(opts.notify).not.toHaveBeenCalled();
    }
  });

  it('autosaves with keepLock and proceeds when the sequence is still current', async () => {
    const opts = baseOptions();
    await expect(guardDirtyDraft(opts)).resolves.toBe('proceed');
    expect(opts.saveDraftNow).toHaveBeenCalledWith(true, true);
    expect(opts.notify).not.toHaveBeenCalled();
  });

  it('stops when autosave fails and reports stale when the sequence moved on', async () => {
    const failed = baseOptions({ saveDraftNow: vi.fn(async () => false) });
    await expect(guardDirtyDraft(failed)).resolves.toBe('stop');
    expect(failed.notify).not.toHaveBeenCalled();

    const stale = baseOptions({ isSeqCurrent: () => false });
    await expect(guardDirtyDraft(stale)).resolves.toBe('stale');
    expect(stale.saveDraftNow).toHaveBeenCalledWith(true, true);
  });

  it('asks to confirm a row switch when autosave is off', async () => {
    const setPendingSwitchId = vi.fn();
    const opts = baseOptions({
      autoSave: false,
      requestSwitch: { targetId: 7, setPendingSwitchId },
    });
    await expect(guardDirtyDraft(opts)).resolves.toBe('ask');
    expect(setPendingSwitchId).toHaveBeenCalledWith(7);
    expect(opts.saveDraftNow).not.toHaveBeenCalled();
    expect(opts.notify).not.toHaveBeenCalled();
  });

  it('notifies and stops other dirty navigation flows when autosave is off', async () => {
    const opts = baseOptions({ autoSave: false });
    await expect(guardDirtyDraft(opts)).resolves.toBe('stop');
    expect(opts.notify).toHaveBeenCalledWith('当前有未保存修改，请先保存或放弃后再翻页');
    expect(opts.saveDraftNow).not.toHaveBeenCalled();
  });

  it('asks for explicit discard confirmation when leaseInvalid or needsRevalidation blocks saving', async () => {
    for (const flags of [
      { leaseInvalid: true, needsRevalidation: false },
      { leaseInvalid: false, needsRevalidation: true },
    ]) {
      const saveBlocked = isDraftSaveBlocked({
        lockedByOther: false,
        statusViewOnly: false,
        ...flags,
      });
      expect(saveBlocked).toBe(true);
      const requestDiscardConfirm = vi.fn();
      const opts = baseOptions({
        draftLockedByOther: saveBlocked,
        autoSave: true,
        requestDiscardConfirm,
      });
      await expect(guardDirtyDraft(opts)).resolves.toBe('ask');
      expect(requestDiscardConfirm).toHaveBeenCalledTimes(1);
      expect(opts.saveDraftNow).not.toHaveBeenCalled();
      expect(opts.notify).not.toHaveBeenCalled();
    }
  });

  it('asks for explicit discard confirmation on row switches for save-blocked drafts', async () => {
    const setPendingSwitchId = vi.fn();
    const opts = baseOptions({
      draftLockedByOther: true,
      autoSave: true,
      requestSwitch: { targetId: 9, setPendingSwitchId },
    });
    await expect(guardDirtyDraft(opts)).resolves.toBe('ask');
    expect(setPendingSwitchId).toHaveBeenCalledWith(9);
    expect(opts.saveDraftNow).not.toHaveBeenCalled();
  });

  it('notifies and stops save-blocked navigation when no confirmation UI is available', async () => {
    const opts = baseOptions({ draftLockedByOther: true, autoSave: true });
    await expect(guardDirtyDraft(opts)).resolves.toBe('stop');
    expect(opts.notify).toHaveBeenCalledWith('当前有未保存修改，请先保存或放弃后再翻页');
    expect(opts.saveDraftNow).not.toHaveBeenCalled();
  });
});

