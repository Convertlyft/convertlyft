export function mergeStylesheets(html: string, read: (name: string) => string): { html: string; sheets: Map<string, string> };
