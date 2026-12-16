export function fileForLoc(loc: string): string;
export function addLastmod(xml: string, dateFor: (pageFile: string) => string | null): string;
export function gitLastmod(file: string, repo: string): string | null;
export const RENDERED_BY: Readonly<Record<string, readonly string[]>>;
export function pageLastmod(file: string, site: string, repo: string): string | null;
