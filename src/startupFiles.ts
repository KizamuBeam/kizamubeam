/** What opening the files of the command line needs from the app (separate so it can be tested without Tauri) */
export interface StartupFileHost {
  /** Full paths of the files waiting to be opened; each one is handed out once */
  take: () => Promise<string[]>;
  isProject: (path: string) => boolean;
  openProject: (path: string) => Promise<void>;
  /** Import into a tab of its own, never into a project that is already open */
  importFile: (path: string) => Promise<void>;
  error: (path: string, error: unknown) => void;
}

/**
 * Open the files the app was started with ("Open with", command line): projects in tabs, everything
 * else as an import. One file that cannot be read does not keep the others from opening.
 */
export async function openStartupFiles(host: StartupFileHost): Promise<void> {
  for (const path of await host.take()) {
    try {
      await (host.isProject(path) ? host.openProject(path) : host.importFile(path));
    } catch (e) {
      host.error(path, e);
    }
  }
}

/** One run after the other: files of a second launch wait until the earlier ones are in their tabs */
export function startupFileOpener(host: StartupFileHost): () => Promise<void> {
  let last = Promise.resolve();
  return () => (last = last.then(() => openStartupFiles(host)).catch((e) => console.error(e)));
}
