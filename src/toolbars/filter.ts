// Workspace filter for the bars: hides buttons of functions the current workspace does not show. Only the view is
// filtered; the stored arrangement (content of the bars and groups) stays as it is. No filter = everything shown.
let filter: ((id: string) => boolean) | null = null;

export function setToolbarItemFilter(f: ((id: string) => boolean) | null): void {
  filter = f;
}

export const toolbarFilterActive = () => filter !== null;
export const toolbarItemShown = (id: string) => !filter || filter(id);
