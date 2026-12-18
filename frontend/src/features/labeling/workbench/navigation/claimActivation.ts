import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import { isItemLocked } from '../../../../api/errors';
import type { WorkbenchLease, WorkbenchState } from '../session';
import type { ClaimAttempt, SharedWaiter } from './claimPipeline';

export type ClaimOutcome = 'ok' | 'conflict' | 'error' | 'stale';
export type LocateMode = 'target' | 'whenLocationChanged';

export interface TargetOptions {
  nextOffset?: number;
  nextStatusFilter?: string;
  locate?: LocateMode;
}

export type ClaimAndActivate = (
  targetId: number,
  seq: number,
  nextOffset?: number,
  nextStatusFilter?: string,
  knownTarget?: DatasetItem,
) => Promise<ClaimOutcome>;

export type ActivateClaimed = (
  targetId: number,
  item: DatasetItem | undefined,
  options?: TargetOptions,
) => void;

export interface ClaimActivationOptions {
  datasetId: string;
  clientSessionId: string;
  activeItem: DatasetItem | undefined;
  navSeqRef: MutableRefObject<number>;
  acquireClaim: (targetId: number) => SharedWaiter<ClaimAttempt>;
  isLeaseHeldFor: WorkbenchLease['isLeaseHeldFor'];
  isMounted: WorkbenchLease['isMounted'];
  adoptLease: WorkbenchLease['adoptLease'];
  releaseLeaseForSwitch: WorkbenchLease['releaseLeaseForSwitch'];
  clearLease: WorkbenchLease['clearLease'];
  setStatusFilter: WorkbenchState['setStatusFilter'];
  setPageOffset: WorkbenchState['setPageOffset'];
  setPendingLocateId: WorkbenchState['setPendingLocateId'];
  setSelectedId: WorkbenchState['setSelectedId'];
  notify: (msg: string) => void;
  qc: QueryClient;
}

/**
 * Shared claim-target activation pipeline: claim first, then release the previous clean lease,
 * adopt the target (which installs off-page targets as a verified temporary retained buffer), and
 * commit selection/filter/page state. Approved targets stay strictly view-only.
 */
export function useClaimActivation({
  datasetId,
  clientSessionId,
  activeItem,
  navSeqRef,
  acquireClaim,
  isLeaseHeldFor,
  isMounted,
  adoptLease,
  releaseLeaseForSwitch,
  clearLease,
  setStatusFilter,
  setPageOffset,
  setPendingLocateId,
  setSelectedId,
  notify,
  qc,
}: ClaimActivationOptions) {
  const selectTarget = useCallback(
    (targetId: number, options?: TargetOptions) => {
      const { nextOffset, nextStatusFilter, locate = 'target' } = options ?? {};
      if (typeof nextStatusFilter === 'string') setStatusFilter(nextStatusFilter);
      if (typeof nextOffset === 'number') setPageOffset(nextOffset);
      if (locate === 'target') {
        setPendingLocateId(targetId);
      } else if (typeof nextOffset === 'number' || typeof nextStatusFilter === 'string') {
        setPendingLocateId(targetId);
      } else {
        setPendingLocateId(null);
      }
      setSelectedId(targetId);
    },
    [setPageOffset, setPendingLocateId, setSelectedId, setStatusFilter],
  );

  const activateClaimed = useCallback<ActivateClaimed>(
    (targetId, item, options) => {
      releaseLeaseForSwitch(targetId, activeItem?.id ?? null);
      adoptLease(targetId, item);
      selectTarget(targetId, options);
    },
    [activeItem?.id, adoptLease, releaseLeaseForSwitch, selectTarget],
  );

  const claimAndActivate = useCallback<ClaimAndActivate>(
    async (targetId, seq, nextOffset, nextStatusFilter, knownTarget) => {
      if (!isMounted() || seq !== navSeqRef.current) return 'stale';
      const finishViewOnly = () =>
        selectTarget(targetId, { nextOffset, nextStatusFilter, locate: 'whenLocationChanged' });
      const activateViewOnly = (claimedGrant: boolean): ClaimOutcome => {
        // Approved items are strictly view-only: never claim them when the row is already known,
        // and release any granted lock if a claim response reveals the approved status.
        const heldBefore = isLeaseHeldFor(targetId);
        if (claimedGrant && !heldBefore) {
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        releaseLeaseForSwitch(targetId, activeItem?.id ?? null);
        if (heldBefore) {
          clearLease(targetId);
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        finishViewOnly();
        return 'ok';
      };

      if (knownTarget?.status === 'approved') {
        return activateViewOnly(false);
      }

      const waiter = acquireClaim(targetId);
      const attempt = await waiter.promise;
      const remaining = waiter.done();
      const staleAfterAttempt = !isMounted() || seq !== navSeqRef.current;
      if (!attempt.ok) {
        if (staleAfterAttempt) return 'stale';
        if (isLeaseHeldFor(targetId)) clearLease(targetId);
        if (isItemLocked(attempt.err)) {
          qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
          notify('图片已被其他人领取，请选择其他图片');
          return 'conflict';
        }
        notify(attempt.err instanceof Error && attempt.err.message ? attempt.err.message : '切换图片失败');
        return 'error';
      }
      if (attempt.res.item?.status === 'approved') {
        if (staleAfterAttempt) {
          if (remaining === 0 && !isLeaseHeldFor(targetId)) {
            void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
          }
          return 'stale';
        }
        return activateViewOnly(remaining === 0 && !isLeaseHeldFor(targetId));
      }
      if (staleAfterAttempt) {
        if (remaining === 0 && !isLeaseHeldFor(targetId)) {
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        return 'stale';
      }

      activateClaimed(targetId, attempt.res.item, {
        nextOffset,
        nextStatusFilter,
        locate: 'whenLocationChanged',
      });
      return 'ok';
    },
    [
      acquireClaim,
      activateClaimed,
      activeItem?.id,
      clearLease,
      clientSessionId,
      datasetId,
      isLeaseHeldFor,
      isMounted,
      navSeqRef,
      notify,
      qc,
      releaseLeaseForSwitch,
      selectTarget,
    ],
  );

  return { selectTarget, activateClaimed, claimAndActivate };
}
