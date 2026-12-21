// The core pack as built by `npm run plugin:core` (part of `npm run build` and `npm run dev`), bundled with the app.
// Only the app imports this module; tests read the file themselves.
import text from '../../plugins/core/dist/org.kizamubeam.core-generators.kzp?raw';

export const CORE_PACK_TEXT: string = text;
// The built-in fill patterns (#639), built from plugins/core-fills by the same script
import fills from '../../plugins/core/dist/org.kizamubeam.core-fills.kzp?raw';

export const CORE_FILLS_TEXT: string = fills;
