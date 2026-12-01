// Layout, 2D SVG preview builder, and PathShape Obj builder for flat-part 3D import (Issue #449).
// Pure TypeScript without DOM dependencies (shared by dialog, MCP import_file, and Node tests).
import type { Obj, Pt, SubPath } from '../model';
import { newId } from '../model';
import { subsToD } from '../geom';
import { arrangeParts } from '../generators/build';
import { rotateSubsNormalized, subsTightBounds, translateSubs } from './geom2d';
import { adaptAssemblyThickness } from './jointsAdapt';
import type { AnalyzedFlatPart, Import3dOptions, ImportedFlatModel, PartAdaptReport } from './types';

export interface PlacedFlatPart {
  part: AnalyzedFlatPart;
  report: PartAdaptReport;
  /** Local SubPaths (normalized to min corner (0, 0), optionally rotated & thickness-adapted) */
  subs: SubPath[];
  /** Placement offset on the sheet (mm) */
  at: Pt;
  width: number;
  height: number;
}

export interface PreparedFlatImport {
  placed: PlacedFlatPart[];
  reports: Map<string, PartAdaptReport>;
  totalWidth: number;
  totalHeight: number;
  /** Build named PathShape objects ready for ed.placeNew() */
  toObjs: (layer: number) => Obj[];
  /** Build a trusted SVG preview string (contains only numeric path data and part numbers, never untrusted text) */
  previewSvg: () => string;
}

/** Run optional Stage-3 thickness adaptation, rotation, and packing/nesting on an ImportedFlatModel */
export function prepareFlatImport(
  model: ImportedFlatModel,
  opts: Import3dOptions,
  selectedIds?: Set<string>,
): PreparedFlatImport {
  const reportList = adaptAssemblyThickness(model, {
    enabled: opts.adaptThickness,
    targetThickness: opts.targetThickness,
    clearance: opts.clearance,
    referenceMode: opts.referenceMode,
  });
  const reports = new Map<string, PartAdaptReport>();
  reportList.forEach((r) => reports.set(r.partId, r));

  const chosen = model.parts.filter((p) => !selectedIds || selectedIds.has(p.id));
  const prepped = chosen.map((part) => {
    const report = reports.get(part.id)!;
    const subs = opts.autoRotate
      ? rotateSubsNormalized(report.subs, part.autoRotateRad)
      : (() => {
          const b = subsTightBounds(report.subs);
          return translateSubs(report.subs, -b.minX, -b.minY);
        })();
    const b = subsTightBounds(subs);
    return { key: part.id, part, report, subs, width: b.w, height: b.h };
  });

  if (!prepped.length) {
    return {
      placed: [],
      reports,
      totalWidth: 0,
      totalHeight: 0,
      toObjs: () => [],
      previewSvg: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"></svg>',
    };
  }

  const arranged = arrangeParts(prepped, opts.gap, opts.layout);

  // Shift entire arrangement so global minX = 0, minY = 0
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const it of arranged) {
    if (it.at.x < minX) minX = it.at.x;
    if (it.at.y < minY) minY = it.at.y;
    if (it.at.x + it.width > maxX) maxX = it.at.x + it.width;
    if (it.at.y + it.height > maxY) maxY = it.at.y + it.height;
  }

  const placed: PlacedFlatPart[] = arranged.map((it) => ({
    part: it.part,
    report: it.report,
    subs: it.subs,
    at: { x: it.at.x - minX, y: it.at.y - minY },
    width: it.width,
    height: it.height,
  }));

  const totalWidth = Math.max(0.1, maxX - minX);
  const totalHeight = Math.max(0.1, maxY - minY);

  const toObjs = (layer: number): Obj[] =>
    placed.map((p): Obj => ({
      id: newId(),
      name: p.part.name,
      m: [1, 0, 0, 1, p.at.x, p.at.y],
      layer,
      shape: { kind: 'path', subs: p.subs },
    }));

  const previewSvg = (): string => {
    const pad = Math.max(totalWidth, totalHeight) * 0.05 + 2;
    const vx = -pad;
    const vy = -pad;
    const vw = totalWidth + pad * 2;
    const vh = totalHeight + pad * 2;
    const strokeW = Math.max(0.25, Math.max(vw, vh) * 0.0032);
    const fontSize = Math.max(3, Math.min(18, Math.max(vw, vh) * 0.032));

    const pieces = placed.map((p, idx) => {
      const d = subsToD(p.subs, [1, 0, 0, 1, p.at.x, p.at.y]);
      const warn = p.part.silhouetteOnly || p.report.warnings.length > 0;
      const adapted = p.report.adjustedFeatures > 0;
      const cls = warn ? 'i3d-part-warn' : adapted ? 'i3d-part-adapted' : 'i3d-part';
      const cx = (p.at.x + p.width / 2).toFixed(2);
      const cy = (p.at.y + p.height / 2).toFixed(2);
      return `<path class="${cls}" d="${d}" fill-rule="evenodd" stroke-width="${strokeW.toFixed(3)}"/><text class="i3d-idx" x="${cx}" y="${cy}" font-size="${fontSize.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${idx + 1}</text>`;
    });

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" preserveAspectRatio="xMidYMid meet">${pieces.join('')}</svg>`;
  };

  return { placed, reports, totalWidth, totalHeight, toObjs, previewSvg };
}
