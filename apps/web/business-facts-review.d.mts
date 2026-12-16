// Hand-written declarations for business-facts-review.mjs (CVL-750 S2), read by connect-server's review route.
export type FactRecommendation =
  | { action: 'edit'; yes_offered: false }
  | { action: 'use'; yes_offered: true }
  | { action: 'dont'; yes_offered: true; why: string | null };
export declare function factRecommendation(fact: any): FactRecommendation;
export declare function factGroup(fact: any): 'decide' | 'decided' | 'inUse' | null;
export declare function ownPriceValue(v: unknown): { value: Record<string, unknown>; error?: undefined } | { error: string; value?: undefined };
export declare function useFact(fact: any, override?: any, latest?: any): unknown;
