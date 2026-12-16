export const HOST: string;
export const KEY: string;
export function parseSitemap(xml: string): Map<string, string>;
export function changedUrls(beforeXml: string, afterXml: string): string[];
