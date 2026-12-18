import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchState } from '../session/useWorkbenchState';

/**
 * Loads the active item's image and optional server-rasterized mask. Depends on token strings
 * (not the polled item object) so 6s polls don't re-decode the image. Clears the previous image
 * before starting a new load so a failed load never leaves a stale picture on the canvas.
 */
export function useImageLoader({
  state,
  canvasRef,
  canvasWrapRef,
  activeItem,
}: {
  state: Pick<WorkbenchState, 'setImgRes' | 'setImgLoadState' | 'imgReloadKey' | 'setCanvasTick'>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  canvasWrapRef: RefObject<HTMLDivElement | null>;
  activeItem: DatasetItem | undefined;
}) {
  const { setImgRes, setImgLoadState, imgReloadKey, setCanvasTick } = state;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const maskImgRef = useRef<HTMLImageElement | null>(null);

  const activeItemIdForImage = activeItem?.id ?? null;
  const activeImageToken = activeItem?.image_token ?? null;
  const activeMaskToken = activeItem?.mask_token ?? null;

  useEffect(() => {
    imgRef.current = null;
    maskImgRef.current = null;
    const cvs = canvasRef.current;
    if (cvs) {
      const ctx = cvs.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, cvs.width, cvs.height);
    }
    if (activeItemIdForImage === null || !activeImageToken) {
      setImgRes({ w: 0, h: 0 });
      setImgLoadState('idle');
      setCanvasTick((v) => v + 1);
      return;
    }
    setImgRes({ w: 0, h: 0 });
    setImgLoadState('loading');
    setCanvasTick((v) => v + 1);

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'use-credentials';
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      setImgRes({ w: img.naturalWidth, h: img.naturalHeight });
      setImgLoadState('ready');
      setCanvasTick((v) => v + 1);
    };
    img.onerror = () => {
      if (cancelled) return;
      imgRef.current = null;
      setImgRes({ w: 0, h: 0 });
      setImgLoadState('error');
      setCanvasTick((v) => v + 1);
    };
    img.src = `/api/datasets/file/${encodeURIComponent(activeImageToken)}`;

    if (activeMaskToken) {
      const mimg = new Image();
      mimg.crossOrigin = 'use-credentials';
      mimg.onload = () => {
        if (cancelled) return;
        maskImgRef.current = mimg;
        setCanvasTick((v) => v + 1);
      };
      mimg.onerror = () => {
        if (cancelled) return;
        maskImgRef.current = null;
        setCanvasTick((v) => v + 1);
      };
      mimg.src = `/api/datasets/file/${encodeURIComponent(activeMaskToken)}`;
    }
    return () => {
      cancelled = true;
    };
  }, [activeImageToken, activeMaskToken, activeItemIdForImage, imgReloadKey, canvasRef, setCanvasTick, setImgLoadState, setImgRes]);

  useEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => setCanvasTick((t) => t + 1));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [canvasWrapRef, setCanvasTick]);

  return { imgRef, maskImgRef };
}
