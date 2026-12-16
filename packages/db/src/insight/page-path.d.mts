// Hand-written declarations for page-path.mjs (plain JS so the SEO server's graph can load it).
export declare const LOCALE: RegExp;
export declare function pathSegments(pathOrUrl: string | null | undefined): string[];
export declare function isConfirmationPath(pathOrUrl: string | null | undefined): boolean;
export declare function deliberateKind(pathOrUrl: string | null | undefined): string | null;
