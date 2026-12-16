type Gql = (query: string, variables?: Record<string, unknown>) => Promise<any>;
export type RegistryLogin = { username: string; password: string };
export declare const IMAGE: string;
export declare const REPO: string;
export declare const REVISION_LABEL: string;
export declare function parseRef(ref: string | null | undefined): { sha: string; digest: string } | null;
export declare function deployedShaOf(meta: Record<string, unknown> | null | undefined): string | null;
export declare function imageWanted(name: string, setting?: string): boolean;
export declare function registryCredentials(e?: Record<string, string | undefined>): RegistryLogin;
export declare function imageVerified(ref: string, opts?: { credentials?: RegistryLogin; fetchImpl?: typeof fetch }): Promise<boolean>;
export declare function deployAt(opts: {
  gql: Gql;
  projectId: string;
  environmentId: string;
  service: { id: string; name: string };
  sha: string;
  imageRef?: string | null;
  ownSha?: boolean;
  credentials?: RegistryLogin;
}): Promise<string | undefined>;
export declare function restoreSource(opts: {
  gql: Gql;
  environmentId: string;
  service: { id: string; name: string };
  meta: Record<string, unknown> | null | undefined;
}): Promise<({ image: string } | { repo: string }) & { unchanged?: true }>;
