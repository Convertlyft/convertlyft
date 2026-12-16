type Step = { visits: number; priceUsdMonthly: number };
type Terms = { commissionPercent: number; commissionMonths: number };
export declare function earningsRows(steps: readonly Step[], terms: Terms): { visits: number; priceCents: number; monthCents: number; periodCents: number }[];
export declare function renderEarnings(steps: readonly Step[], terms: Terms): string;
export declare function renderAffiliatesPage(html: string, opts: { steps: readonly Step[]; terms: Terms; join: string }): string;
