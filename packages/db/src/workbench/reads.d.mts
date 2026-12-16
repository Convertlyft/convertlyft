import type { PgDriver } from '../driver';

/**
 * A question in the lab's query text: "range=7d&g=device&f=country:is:AE". Its own source and site are overwritten.
 * Revenue is read only when it asks: rev=1, or a revenue measure or sort. Where the login may not read purchases the
 * answer comes without it, with `revenue: 'unavailable'` and a `revenue_reason`.
 */
type Question = string;
type Answer = Record<string, unknown>;

export interface WorkbenchReads {
  fields(question: Question): Answer;
  answer(question: Question): Promise<Answer>;
  /** The whole answer the lab's screen reads: series, table and the users of an open number from `offset` on. */
  model(question: Question, opts?: { offset?: number }): Promise<Answer>;
  /** The days a question means on this site: begin and end in milliseconds, and the zone of a site that counts its own days. */
  days(question: Question): Promise<{ from: number; to: number; zone: string | null }>;
  values(question: Question, field: string): Promise<Answer>;
  funnel(question: Question, steps: string[]): Promise<Answer>;
  users(question: Question, opts?: { offset?: number; recorded?: boolean }): Promise<Answer>;
  /** Null when the site has no such user in the question's dates. */
  user(question: Question, id: string): Promise<Answer | null>;
  pages(question: Question): Promise<Answer>;
  clicks(question: Question, opts: { path: string; device?: string | null }): Promise<Answer>;
  scroll(question: Question, opts: { path: string; device?: string | null }): Promise<Answer>;
  outbound(question: Question, opts?: { path?: string | null }): Promise<Answer>;
  friction(question: Question, opts?: { device?: string | null }): Promise<Answer>;
}

/** CVL-994 C8 S1: the workbench's reads for ONE site. Every statement binds `workspaceId`; see reads.mjs. */
export declare function workbenchReads(driver: PgDriver, workspaceId: string, opts?: { now?: number | null }): WorkbenchReads;
