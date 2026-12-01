// Shared lazy-loaded OpenCascade (occt-wasm) ES module Web Worker.
// Serves both STEP export (#450) and STEP flat-part import (#449) from a single WASM instance.
import { OcctKernel } from 'occt-wasm';
import occtWasmUrl from 'occt-wasm/dist/occt-wasm.wasm?url';
import createOcctModule from 'occt-wasm/dist/occt-wasm.js';
import { exportStepWithKernel, StepExportRequest, StepProgressStage } from '../export3d/stepCore';
import { analyzeStepWithKernel, StepImportProgressStage } from '../import3d/stepAnalyze';
import type { ImportedFlatModel } from '../import3d/types';

export type OcctWorkerRequest =
  | { id: number; kind: 'exportStep'; req: StepExportRequest }
  | { id: number; kind: 'importStep'; stepText: string; sourceName: string };

export type OcctWorkerResponse =
  | { id: number; type: 'progress'; stage: StepProgressStage | StepImportProgressStage; current: number; total: number }
  | { id: number; type: 'exportStepDone'; files: { name: string; bytes: Uint8Array }[]; notes: string[] }
  | { id: number; type: 'importStepDone'; model: ImportedFlatModel }
  | { id: number; type: 'error'; message: string };

let kernelPromise: Promise<OcctKernel> | null = null;

function getKernel(): Promise<OcctKernel> {
  if (!kernelPromise) {
    kernelPromise = OcctKernel.init({
      createModule: createOcctModule as unknown as (options: Record<string, unknown>) => Promise<unknown>,
      wasm: occtWasmUrl,
    }).catch((err) => {
      kernelPromise = null;
      throw err;
    });
  }
  return kernelPromise;
}

self.addEventListener('message', (ev: MessageEvent<OcctWorkerRequest>) => {
  const msg = ev.data;
  void (async () => {
    const post = (res: OcctWorkerResponse, transfer?: Transferable[]) => {
      if (transfer?.length) (self as unknown as Worker).postMessage(res, transfer);
      else (self as unknown as Worker).postMessage(res);
    };
    try {
      if (!kernelPromise) post({ id: msg.id, type: 'progress', stage: 'loading', current: 0, total: 1 });
      const kernel = await getKernel();

      if (msg.kind === 'exportStep') {
        const result = exportStepWithKernel(kernel, msg.req, (stage, current, total) => {
          post({ id: msg.id, type: 'progress', stage, current, total });
        });
        const transfer: Transferable[] = result.files.map((f) => f.bytes.buffer);
        post({ id: msg.id, type: 'exportStepDone', files: result.files, notes: result.notes }, transfer);
      } else {
        const model = analyzeStepWithKernel(kernel, msg.stepText, msg.sourceName, (stage, current, total) => {
          post({ id: msg.id, type: 'progress', stage, current, total });
        });
        post({ id: msg.id, type: 'importStepDone', model });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      post({ id: msg.id, type: 'error', message });
    }
  })();
});
