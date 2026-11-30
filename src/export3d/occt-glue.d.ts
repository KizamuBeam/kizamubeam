declare module 'occt-wasm/dist/occt-wasm.js' {
  const createModule: (options: Record<string, unknown>) => Promise<unknown>;
  export default createModule;
}
