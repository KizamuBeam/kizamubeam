// Pure-TypeScript single-part flat-plate analyzer for STL meshes (Issue #449).
// Finds the largest planar face cluster, orients it onto Z = 0, detects thickness & non-flat features,
// and projects the top view into closed outer + hole cut contours.
import type { Pt } from '../model';
import type { Mesh } from '../model3d/mesh';
import {
  buildOrthonormalFrame,
  computeMinBboxAngle,
  detectCommonThickness,
  subsTightBounds,
  translateSubs,
  unionTrianglesToSubs,
  v3Cross,
  v3Dot,
  v3Len,
  v3Sub,
} from './geom2d';
import type { AnalyzedFlatPart, ImportedFlatModel, NonFlatReason, PlateFrame3D, Vec3Tuple } from './types';

interface TriInfo {
  a: Vec3Tuple;
  b: Vec3Tuple;
  c: Vec3Tuple;
  n: Vec3Tuple;
  area: number;
}

/** Analyze a single triangulated Mesh (STL/OBJ) as a flat plate seen from above */
export function analyzeStlMesh(mesh: Mesh, sourceName: string): ImportedFlatModel {
  const pos = mesh.pos;
  const tri = mesh.tri;
  const tris: TriInfo[] = [];

  for (let i = 0; i < tri.length; i += 3) {
    const i0 = tri[i] * 3;
    const i1 = tri[i + 1] * 3;
    const i2 = tri[i + 2] * 3;
    const a: Vec3Tuple = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
    const b: Vec3Tuple = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
    const c: Vec3Tuple = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
    const cr = v3Cross(v3Sub(b, a), v3Sub(c, a));
    const len = v3Len(cr);
    if (len < 1e-10) continue;
    tris.push({ a, b, c, n: [cr[0] / len, cr[1] / len, cr[2] / len], area: len / 2 });
  }

  if (!tris.length) {
    throw new Error('Das 3D-Modell enthält keine gültigen Dreiecke.');
  }

  // Cluster triangle normals by unsigned direction (~2° tolerance) weighted by area
  const clusters: { n: Vec3Tuple; tris: TriInfo[]; area: number }[] = [];
  for (const t of tris) {
    const hit = clusters.find((cl) => Math.abs(v3Dot(cl.n, t.n)) > 0.9993);
    if (hit) {
      hit.tris.push(t);
      hit.area += t.area;
    } else {
      clusters.push({ n: t.n, tris: [t], area: t.area });
    }
  }

  // Score each normal direction by the sum of its two largest coplanar layers (bottom + top face of a flat plate)
  let bestScore = -1;
  let bestNormal: Vec3Tuple = [0, 0, 1];
  for (const cl of clusters) {
    const layers: { z: number; area: number }[] = [];
    for (const t of cl.tris) {
      const z = (v3Dot(t.a, cl.n) + v3Dot(t.b, cl.n) + v3Dot(t.c, cl.n)) / 3;
      const hit = layers.find((l) => Math.abs(l.z - z) <= 0.08);
      if (hit) hit.area += t.area;
      else layers.push({ z, area: t.area });
    }
    layers.sort((a, b) => b.area - a.area);
    const score = (layers[0]?.area ?? 0) + (layers[1]?.area ?? 0);
    if (score > bestScore) {
      bestScore = score;
      bestNormal = layers.length >= 2 && layers[1].z < layers[0].z ? [-cl.n[0], -cl.n[1], -cl.n[2]] : cl.n;
    }
  }

  const { u, v, n } = buildOrthonormalFrame(bestNormal);

  // Project all vertices onto n to find exact thickness
  let zMin = Infinity,
    zMax = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const z = pos[i] * n[0] + pos[i + 1] * n[1] + pos[i + 2] * n[2];
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  const thickness = zMax - zMin;
  if (!Number.isFinite(thickness) || thickness < 0.02) {
    throw new Error('Die Materialdicke des 3D-Modells konnte nicht bestimmt werden.');
  }

  const Z_TOL = Math.max(0.06, Math.min(0.25, thickness * 0.04));
  const reasons = new Set<NonFlatReason>();
  let bottomArea = 0;
  let topArea = 0;
  let stepArea = 0;
  let slopedArea = 0;

  const project2D = (p: Vec3Tuple): Pt => ({
    x: v3Dot(p, u),
    y: -v3Dot(p, v),
  });

  const allTris2d: [Pt, Pt, Pt][] = [];
  const bottomTris2d: [Pt, Pt, Pt][] = [];

  for (const t of tris) {
    const nz = Math.abs(v3Dot(t.n, n));
    const za = v3Dot(t.a, n) - zMin;
    const zb = v3Dot(t.b, n) - zMin;
    const zc = v3Dot(t.c, n) - zMin;
    const zAvg = (za + zb + zc) / 3;

    const p2a = project2D(t.a);
    const p2b = project2D(t.b);
    const p2c = project2D(t.c);
    allTris2d.push([p2a, p2b, p2c]);

    if (nz > 0.995) {
      if (Math.abs(zAvg) <= Z_TOL) {
        bottomArea += t.area;
        bottomTris2d.push([p2a, p2b, p2c]);
      } else if (Math.abs(zAvg - thickness) <= Z_TOL) {
        topArea += t.area;
      } else {
        stepArea += t.area;
      }
    } else if (nz >= 0.04) {
      slopedArea += t.area;
    }
  }

  const mainArea = Math.max(bottomArea, topArea, 1e-3);
  if (stepArea > mainArea * 0.005 || Math.abs(topArea - bottomArea) > mainArea * 0.03 || bottomArea < 1e-3 || topArea < 1e-3) {
    reasons.add('steps_or_pockets');
  }
  if (slopedArea > mainArea * 0.01) {
    reasons.add('curved_or_sloped');
  }

  const isFlat = reasons.size === 0;
  const subs = unionTrianglesToSubs(isFlat && bottomTris2d.length ? bottomTris2d : allTris2d, 0.03);
  if (!subs.length) {
    throw new Error('Aus dem 3D-Modell ließen sich keine geschlossenen 2D-Konturen erzeugen.');
  }

  const bounds = subsTightBounds(subs);
  const normalizedSubs = translateSubs(subs, -bounds.minX, -bounds.minY);
  const autoRotateRad = computeMinBboxAngle(normalizedSubs);

  const frame3d: PlateFrame3D = {
    o: [n[0] * zMin, n[1] * zMin, n[2] * zMin],
    u,
    v,
    n,
  };

  const stem = sourceName.replace(/\.[^.]+$/, '') || 'Flachteil';
  const part: AnalyzedFlatPart = {
    id: 'stl-1',
    name: stem,
    subs: normalizedSubs,
    localOffset: [bounds.minX, bounds.minY],
    thickness: Math.round(thickness * 1000) / 1000,
    width: Math.round(bounds.w * 1000) / 1000,
    height: Math.round(bounds.h * 1000) / 1000,
    autoRotateRad,
    isFlat,
    silhouetteOnly: !isFlat,
    nonFlatReasons: [...reasons],
    frame3d,
  };

  const common = detectCommonThickness([part]);
  return {
    sourceName,
    format: 'stl',
    parts: [part],
    commonThickness: common.thickness,
    commonThicknessCount: common.count,
    notes: [],
  };
}
