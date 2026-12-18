import { useCallback, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { api } from '../../../../api/client';
import type { ClaimNextItemResponse } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import { claimNextAvailable } from './backendAdapter';

export type ClaimResult = Awaited<ReturnType<typeof api.claimItem>>;
export type ClaimAttempt = { ok: true; res: ClaimResult } | { ok: false; err: unknown };
export type NextClaimAttempt = { ok: true; res: ClaimNextItemResponse } | { ok: false; err: unknown };

export interface SharedWaiter<T> {
  promise: Promise<T>;
  done: () => number;
}

interface SharedFlight<T> {
  promise: Promise<T>;
  waiters: number;
}

/**
 * Share one in-flight request per key between concurrent callers. `done()` reports how many
 * waiters on that specific flight still hold the result; 0 means the last waiter finished
 * and a lease nobody adopted should be released. Each flight keeps its own waiter count, so
 * a late waiter from an older flight cannot cancel the count of a newer flight.
 */
function acquireShared<K, T>(
  flights: Map<K, SharedFlight<T>>,
  key: K,
  start: () => Promise<T>,
): SharedWaiter<T> {
  let flight = flights.get(key);
  if (!flight) {
    const holder: { current: SharedFlight<T> | null } = { current: null };
    const promise = (async (): Promise<T> => {
      try {
        return await start();
      } finally {
        if (flights.get(key) === holder.current) flights.delete(key);
      }
    })();
    const created: SharedFlight<T> = { promise, waiters: 0 };
    holder.current = created;
    flights.set(key, created);
    flight = created;
  }
  flight.waiters += 1;
  const bound = flight;
  return {
    promise: bound.promise,
    done: () => {
      bound.waiters = Math.max(0, bound.waiters - 1);
      return bound.waiters;
    },
  };
}

export interface NextClaimRequest {
  excludeItemId?: number;
  status?: string;
  afterId?: number;
}

/** In-flight request deduplication for claim-item and claim-next requests. */
export function useClaimFlights({
  datasetId,
  clientSessionId,
}: {
  datasetId: string;
  clientSessionId: string;
}) {
  const claimFlightsRef = useRef<Map<number, SharedFlight<ClaimAttempt>>>(new Map());
  const nextClaimFlightsRef = useRef<Map<string, SharedFlight<NextClaimAttempt>>>(new Map());

  const acquireClaim = useCallback(
    (targetId: number): SharedWaiter<ClaimAttempt> =>
      acquireShared(claimFlightsRef.current, targetId, async (): Promise<ClaimAttempt> => {
        try {
          return { ok: true, res: await api.claimItem({ itemId: targetId, clientSessionId }) };
        } catch (err) {
          return { ok: false, err };
        }
      }),
    [clientSessionId],
  );

  const acquireNextClaim = useCallback(
    ({ excludeItemId, status, afterId }: NextClaimRequest = {}): SharedWaiter<NextClaimAttempt> => {
      const key = `${datasetId}:${excludeItemId ?? ''}:${status ?? ''}:${afterId ?? ''}`;
      return acquireShared(
        nextClaimFlightsRef.current,
        key,
        async (): Promise<NextClaimAttempt> => {
          try {
            return {
              ok: true,
              res: await claimNextAvailable({
                datasetId,
                clientSessionId,
                excludeItemId,
                status,
                afterId,
              }),
            };
          } catch (err) {
            return { ok: false, err };
          }
        },
      );
    },
    [clientSessionId, datasetId],
  );

  return { acquireClaim, acquireNextClaim };
}

export type NextClaimOutcome =
  | { kind: 'stale' }
  | { kind: 'error'; error: unknown }
  | { kind: 'empty' }
  | { kind: 'claimed'; item: DatasetItem };

/**
 * Shared claim-next pipeline used by verify-and-next, claim-next-and-select, and
 * advance-to-next-available. Handles shared flight waiters, stale-sequence release, and result
 * classification so each caller only maps outcomes to its own notices/fallbacks.
 */
export function useNextClaimRunner({
  acquireNextClaim,
  isMounted,
  isLeaseHeldFor,
  clientSessionId,
  navSeqRef,
}: {
  acquireNextClaim: (request?: NextClaimRequest) => SharedWaiter<NextClaimAttempt>;
  isMounted: () => boolean;
  isLeaseHeldFor: (itemId: number) => boolean;
  clientSessionId: string;
  navSeqRef: MutableRefObject<number>;
}) {
  return useCallback(
    async (request: NextClaimRequest, seq: number): Promise<NextClaimOutcome> => {
      const waiter = acquireNextClaim(request);
      let attempt: NextClaimAttempt;
      try {
        attempt = await waiter.promise;
      } catch (error) {
        waiter.done();
        return { kind: 'error', error };
      }
      const remaining = waiter.done();
      const stale = !isMounted() || seq !== navSeqRef.current;
      if (!attempt.ok) {
        return stale ? { kind: 'stale' } : { kind: 'error', error: attempt.err };
      }
      const item = attempt.res.item;
      if (stale) {
        if (item && remaining === 0 && !isLeaseHeldFor(item.id)) {
          void api.releaseItem({ itemId: item.id, clientSessionId }).catch(() => {});
        }
        return { kind: 'stale' };
      }
      if (attempt.res.empty || !item) return { kind: 'empty' };
      return { kind: 'claimed', item };
    },
    [acquireNextClaim, clientSessionId, isLeaseHeldFor, isMounted, navSeqRef],
  );
}
