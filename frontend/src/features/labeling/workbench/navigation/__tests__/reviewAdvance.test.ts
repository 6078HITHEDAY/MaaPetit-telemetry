import { describe, expect, it } from 'vitest';
import { computeReviewAdvance } from '../reviewAdvance';

describe('computeReviewAdvance', () => {
  it('continues inside the in_review queue when approving an in_review server item', () => {
    expect(
      computeReviewAdvance({
        statusFilter: '',
        intent: 'approve',
        serverStatus: 'in_review',
        activeStatus: 'in_review',
      }),
    ).toEqual({
      filter: 'in_review',
      switchFilter: 'in_review',
      errorMessage: '加载审核列表失败',
      options: { fallbackOnEmpty: true },
    });
  });

  it('does not switch the filter when already filtering in_review', () => {
    const action = computeReviewAdvance({
      statusFilter: 'in_review',
      intent: 'approve',
      serverStatus: 'in_review',
    });
    expect(action).toEqual({
      filter: 'in_review',
      switchFilter: undefined,
      errorMessage: '加载审核列表失败',
      options: { fallbackOnEmpty: true },
    });
  });

  it('uses the active in_review status when the server item status differs', () => {
    expect(
      computeReviewAdvance({
        statusFilter: 'pending',
        intent: 'approve',
        serverStatus: 'pending',
        activeStatus: 'in_review',
      }),
    ).toEqual({
      filter: 'in_review',
      switchFilter: 'in_review',
      errorMessage: '加载审核列表失败',
      options: { fallbackOnEmpty: true },
    });
  });

  it('claims the next default item when approving a non-in_review item', () => {
    expect(
      computeReviewAdvance({
        statusFilter: 'pending',
        intent: 'approve',
        serverStatus: 'pending',
        activeStatus: 'pending',
      }),
    ).toEqual({
      filter: '',
      errorMessage: '加载图片列表失败',
      options: { fallbackOnEmpty: true },
    });
  });

  it('keeps the current non-in_review filter for review-intent conflicts', () => {
    expect(
      computeReviewAdvance({
        statusFilter: 'pending',
        intent: 'review',
        serverStatus: 'pending',
      }),
    ).toEqual({ filter: 'pending' });
  });

  it('does not advance for review intent without a filter or with in_review filter', () => {
    expect(
      computeReviewAdvance({ statusFilter: '', intent: 'review', serverStatus: 'pending' }),
    ).toBeNull();
    expect(
      computeReviewAdvance({
        statusFilter: 'in_review',
        intent: 'review',
        serverStatus: 'in_review',
      }),
    ).toBeNull();
  });
});
