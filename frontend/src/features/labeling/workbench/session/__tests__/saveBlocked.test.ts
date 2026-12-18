import { describe, expect, it } from 'vitest';
import { isDraftSaveBlocked } from '../leaseUtils';

const EDITABLE = {
  lockedByOther: false,
  statusViewOnly: false,
  leaseInvalid: false,
  needsRevalidation: false,
};

describe('isDraftSaveBlocked', () => {
  it('allows saving only for an editable, valid lease', () => {
    expect(isDraftSaveBlocked(EDITABLE)).toBe(false);
  });

  it.each([
    ['another user/tab lock', { lockedByOther: true }],
    ['approved view-only status', { statusViewOnly: true }],
    ['terminal invalid/deleted lease', { leaseInvalid: true }],
    ['lease awaiting guarded revalidation', { needsRevalidation: true }],
  ])('blocks saving for %s', (_name, overrides) => {
    expect(isDraftSaveBlocked({ ...EDITABLE, ...overrides })).toBe(true);
  });
});
