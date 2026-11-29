// What a generator panel or input may read from the app (#341, #211): a narrow, read-only view instead of the
// Editor. Plugins later get the same data through host functions.
import type { Pt } from '../model';

/** A selected top-level object: its name and its closed outlines in workspace mm */
export interface GenSelected {
  name: string;
  polys: Pt[][];
}

/** A calibrated camera image in bed size (world 0 … bed width/height) and, if taken, the photo of the empty bed */
export interface GenCameraImage {
  image: HTMLCanvasElement | null;
  empty: HTMLCanvasElement | null;
}

export interface GenHost {
  selection(): GenSelected[];
  bed(): { w: number; h: number };
  cameraImages(): GenCameraImage[];
  /** The selected image of the drawing (the first one): its decoded picture, its id in the image store and name */
  selectedImage?(): { image: CanvasImageSource; width: number; height: number; asset: string; name: string } | null;
  /** Keep an image file with the project (image store); its id, or null when it cannot be read */
  keepImage?(file: Blob): Promise<string | null>;
  /** Ask the user for a 3D model file (STL, OBJ) and keep it in the model store; null on cancel or error */
  pickModel?(): Promise<{ id: string; name: string } | null>;
  /** Ask the user for a UTF-8 text file (JSON, SVG, KiCad …); null on cancel or error */
  pickTextFile?(accept?: string[]): Promise<{ name: string; ext: string; text: string } | null>;
  /** Offer to save a UTF-8 text file returned by a plugin action; false on cancel */
  saveTextFile?(file: { name: string; ext?: string; text: string }): Promise<boolean>;
}

/** What the app hands to Generator.fromInputs for the inputs a generator declares */
export interface GenInputs {
  selection?: GenSelected[];
  /** A loaded 3D model: id in the model store and the file name without extension */
  model?: { id: string; name: string };
}
