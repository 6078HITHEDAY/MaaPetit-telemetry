import { describe, expect, it } from 'vitest';
import type { DatasetClassSpec, SegPolygon, YoloBox } from '../../../api/types';
import {
  MIN_POLYGON_VERTEX_DISTANCE,
  deletePolygonVertexAt,
  getClassColor,
  hitTestPolygonEdge,
  hitTestPolyVertex,
  insertPolygonVertexAt,
  mergeBoxes,
  mergePolygons,
  projectPointToSegment,
  resolveCrossShapeRegionIds,
} from '../labelHelpers';

const TF = { ox: 0, oy: 0, drawW: 200, drawH: 200 };

function triangle(overrides: Partial<SegPolygon> = {}): SegPolygon {
  return {
    id: 'poly_a',
    cls: 0,
    points: [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ],
    ...overrides,
  };
}

describe('polygon edge editing helpers', () => {
  it('projects points onto segments and hit-tests the nearest polygon edge', () => {
    const proj = projectPointToSegment(50, 20, 10, 10, 90, 10);
    expect(proj.t).toBeCloseTo(0.5);
    expect(proj.x).toBeCloseTo(50);
    expect(proj.y).toBeCloseTo(10);
    expect(proj.dist).toBeCloseTo(10);

    // Triangle vertices in local pixels: (20,20), (180,20), (100,180).
    const edge = hitTestPolygonEdge(triangle(), 100, 23, TF);
    expect(edge).not.toBeNull();
    expect(edge!.segIdx).toBe(0);
    expect(edge!.t).toBeCloseTo(0.5);
    expect(edge!.point[0]).toBeCloseTo(0.5);
    expect(edge!.point[1]).toBeCloseTo(0.1);

    const diagonal = hitTestPolygonEdge(triangle(), 140, 100, TF);
    expect(diagonal).not.toBeNull();
    expect(diagonal!.segIdx).toBe(1);

    expect(hitTestPolygonEdge(triangle(), 100, 100, TF)).toBeNull();
    expect(hitTestPolygonEdge({ ...triangle(), points: [[0.1, 0.1], [0.2, 0.2]] }, 20, 20, TF)).toBeNull();
  });

  it('hit-tests vertices in screen pixels and returns -1 when outside tolerance', () => {
    expect(hitTestPolyVertex(triangle(), 22, 20, TF)).toBe(0);
    expect(hitTestPolyVertex(triangle(), 101, 181, TF)).toBe(2);
    expect(hitTestPolyVertex(triangle(), 0, 0, TF)).toBe(-1);
  });

  it('inserts a vertex on an edge while preserving id/class and rejecting duplicates', () => {
    const poly = triangle();
    const inserted = insertPolygonVertexAt(poly, 0, [0.5, 0.1]);
    expect(inserted).not.toBeNull();
    expect(inserted!.id).toBe('poly_a');
    expect(inserted!.cls).toBe(0);
    expect(inserted!.points).toEqual([
      [0.1, 0.1],
      [0.5, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ]);
    // Original polygon is not mutated.
    expect(poly.points).toHaveLength(3);

    // Closing edge (last -> first) inserts after the last point.
    const closing = insertPolygonVertexAt(inserted!, 3, [0.3, 0.5]);
    expect(closing!.points).toHaveLength(5);
    expect(closing!.points[4]).toEqual([0.3, 0.5]);
  });

  it('rejects duplicate, zero-length, invalid segment and out-of-bounds inserts', () => {
    const poly = triangle();
    expect(insertPolygonVertexAt(poly, 0, [0.1, 0.1])).toBeNull();
    expect(insertPolygonVertexAt(poly, 0, [0.9, 0.1])).toBeNull();
    expect(
      insertPolygonVertexAt(poly, 0, [0.1 + MIN_POLYGON_VERTEX_DISTANCE / 2, 0.1]),
    ).toBeNull();
    expect(insertPolygonVertexAt(poly, 0, [0.5, 0.1 + MIN_POLYGON_VERTEX_DISTANCE])).not.toBeNull();

    expect(insertPolygonVertexAt(poly, 0, [1.2, 0.5])).toBeNull();
    expect(insertPolygonVertexAt(poly, 0, [-0.1, 0.5])).toBeNull();
    expect(insertPolygonVertexAt(poly, 0, [Number.NaN, 0.5])).toBeNull();
    expect(insertPolygonVertexAt(poly, -1, [0.5, 0.1])).toBeNull();
    expect(insertPolygonVertexAt(poly, 3, [0.5, 0.1])).toBeNull();
    expect(insertPolygonVertexAt(poly, 0.5, [0.5, 0.1])).toBeNull();

    const degenerate = triangle({
      points: [
        [0.5, 0.5],
        [0.5, 0.5],
        [0.9, 0.9],
      ],
    });
    expect(insertPolygonVertexAt(degenerate, 0, [0.5, 0.5])).toBeNull();
  });

  it('deletes a vertex only when at least three vertices remain', () => {
    const quad = triangle({
      points: [
        [0.1, 0.1],
        [0.5, 0.1],
        [0.9, 0.1],
        [0.5, 0.9],
      ],
    });
    const deleted = deletePolygonVertexAt(quad, 1);
    expect(deleted).not.toBeNull();
    expect(deleted!.points).toEqual([
      [0.1, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ]);
    expect(deletePolygonVertexAt(deleted!, 0)).toBeNull();
    expect(deletePolygonVertexAt(triangle(), 0)).toBeNull();
    expect(deletePolygonVertexAt(quad, -1)).toBeNull();
    expect(deletePolygonVertexAt(quad, 4)).toBeNull();
    expect(deletePolygonVertexAt(quad, 1.2)).toBeNull();
  });
});

describe('class colors', () => {
  const classes: DatasetClassSpec[] = [
    { id: 3, name: 'reef', label: 'reef', color: [10, 20, 30, 255] },
    { id: 4, name: 'float', label: 'float', color: [200, 100, 50, 0.5] },
  ];

  it('uses dataset RGBA colors and palette fallback', () => {
    const reef = getClassColor(3, classes);
    expect(reef.stroke).toBe('rgb(10, 20, 30)');
    expect(reef.tagBg).toBe('rgb(10, 20, 30)');
    expect(reef.fill.startsWith('rgba(10, 20, 30,')).toBe(true);

    const float = getClassColor(4, classes);
    expect(float.stroke).toBe('rgb(200, 100, 50)');

    // Clamps bad channel values but keeps dataset identity.
    const clamped = getClassColor(3, [{ id: 3, name: 'x', label: 'x', color: [999, -5, 12.6, 2] }]);
    expect(clamped.stroke).toBe('rgb(255, 0, 13)');

    const fallbackA = getClassColor(0);
    const fallbackB = getClassColor(0, classes);
    expect(fallbackA).toEqual(fallbackB);
  });
});

describe('box conflict merge', () => {
  it('keeps server boxes and appends only non-duplicate local boxes', () => {
    const server: YoloBox[] = [{ cls: 0, cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 }];
    const localSame: YoloBox = { cls: 0, cx: 0.502, cy: 0.502, w: 0.2, h: 0.2 };
    const localOtherCls: YoloBox = { cls: 1, cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 };
    const localNew: YoloBox = { cls: 0, cx: 0.8, cy: 0.8, w: 0.1, h: 0.1 };

    const merged = mergeBoxes(server, [localSame, localOtherCls, localNew]);
    expect(merged).toEqual([server[0], localOtherCls, localNew]);
    expect(merged[0]).not.toBe(server[0]);
    expect(server[0].cx).toBe(0.5);
    expect(localNew).toEqual({ cls: 0, cx: 0.8, cy: 0.8, w: 0.1, h: 0.1 });
  });
});

describe('polygon conflict merge', () => {
  it('keeps local edits on same-id polygons, dedupes geometry, and preserves server-only regions', () => {
    const serverA = triangle();
    const serverNew = triangle({
      id: 'poly_server_new',
      cls: 3,
      points: [
        [0.05, 0.05],
        [0.15, 0.05],
        [0.1, 0.15],
      ],
    });
    const serverNoId = triangle({
      id: undefined,
      cls: 1,
      points: [
        [0.2, 0.2],
        [0.3, 0.2],
        [0.2, 0.3],
      ],
    });
    const localSameIdEdited = triangle({
      points: [
        [0.4, 0.4],
        [0.6, 0.4],
        [0.5, 0.6],
      ],
    });
    const localSameGeometryNoId = {
      cls: 1,
      points: [
        [0.201, 0.2],
        [0.3, 0.2],
        [0.2, 0.3],
      ] as Array<[number, number]>,
    };
    const localOnly = triangle({
      id: 'poly_local',
      cls: 2,
      points: [
        [0.6, 0.6],
        [0.8, 0.6],
        [0.7, 0.8],
      ],
    });

    const merged = mergePolygons(
      [serverA, serverNew, serverNoId],
      [localSameIdEdited, localSameGeometryNoId, localOnly],
    );
    expect(merged.map((p) => p.id)).toEqual([
      'poly_a',
      'poly_server_new',
      undefined,
      'poly_local',
    ]);
    // Same-id local edit replaces the server entry in place without duplicating the id.
    expect(merged[0]).toEqual(localSameIdEdited);
    expect(merged[0]).not.toBe(localSameIdEdited);
    expect(merged[0].points).not.toBe(localSameIdEdited.points);
    expect(merged[1]).toEqual(serverNew);
    expect(merged[3]).toEqual(localOnly);
    expect(merged[3].points).not.toBe(localOnly.points);
    // Inputs are never mutated.
    expect(serverA.points[0]).toEqual([0.1, 0.1]);
  });

  it('dedupes same-id polygons with identical content while keeping server order', () => {
    const serverA = triangle();
    const serverNew = triangle({
      id: 'poly_server_new',
      cls: 1,
      points: [
        [0.7, 0.7],
        [0.8, 0.7],
        [0.75, 0.8],
      ],
    });
    const localSame = triangle();

    const merged = mergePolygons([serverA, serverNew], [localSame]);
    expect(merged.map((p) => p.id)).toEqual(['poly_a', 'poly_server_new']);
    expect(merged[0]).toEqual(serverA);
    expect(merged[0]).not.toBe(serverA);
    expect(merged[0].points).not.toBe(serverA.points);
    expect(merged[1]).toEqual(serverNew);
  });

  it('resolves duplicate polygon region ids without dropping or mutating shapes', () => {
    const polygonA = triangle({ id: 'shared' });
    const polygonB = triangle({ id: 'poly_b', cls: 1 });
    const polygonDup = triangle({ id: 'shared', cls: 2 });

    const resolved = resolveCrossShapeRegionIds([polygonA, polygonB, polygonDup]);
    const ids = resolved.polygons.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64)).toBe(true);
    // The first occurrence keeps its id; duplicate ids are reassigned in place.
    expect(resolved.polygons[0].id).toBe('shared');
    expect(resolved.polygons[1].id).toBe('poly_b');
    expect(resolved.polygons[2].id).not.toBe('shared');
    expect(resolved.polygons[2].points).toEqual(polygonDup.points);
    // Original inputs are untouched.
    expect(polygonA.id).toBe('shared');
  });

  it('reassigns missing/invalid polygon ids during cross-shape resolution', () => {
    const noId = triangle({ id: undefined });
    const badId = triangle({ id: 'has spaces!' });
    const resolved = resolveCrossShapeRegionIds([noId, badId]);
    const ids = resolved.polygons.map((p) => p.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id ?? ''))).toBe(true);
  });
});
