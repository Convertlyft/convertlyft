// Hand-written declarations for view-as.mjs (admin A7), for the connect server.
import type http from 'node:http';

export interface ViewAsClaims {
  actorId: string;
  workspaceId: string;
  jti: string;
  exp: number;
}

export declare const VIEW_AS_COOKIE: string;
export declare const VIEW_AS_AUD: string;
export declare const VIEW_AS_MINUTES: number;
export declare function viewAsKey(env?: Record<string, string | undefined>): string | null;
export declare function signViewAs(
  grant: { jti: string; actorId: string; workspaceId: string; exp: number },
  key: string,
): string;
export declare function verifyViewAs(token: string, key: string | null, nowSeconds?: number): ViewAsClaims | null;
export declare function viewAsCookie(req: Pick<http.IncomingMessage, 'headers'>): string | null;
export declare function isReadMethod(method: string | undefined): boolean;
