/** What opening the files of the command line needs from the app (separate so it can be tested without Tauri) */
export interface StartupFileHost {
  /** Full paths of the files the app was started with; empty on every further call */
  take: () => Promise<string[]>;
  isProject: (path: string) => boolean;
  openProject: (path: string) => Promise<void>;
  importFile: (path: string) => Promise<void>;
  error: (path: string, error: unknown) => void;
}

/**
 * Open the files the app was started with ("Open with", double click, command line): projects in tabs, everything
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
