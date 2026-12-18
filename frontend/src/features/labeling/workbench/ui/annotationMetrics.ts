export function polygonAreaPixels(
  points: Array<[number, number]>,
  imgW: number,
  imgH: number,
): number | null {
  if (imgW <= 0 || imgH <= 0 || points.length < 3) return null;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum / 2) * imgW * imgH;
}
