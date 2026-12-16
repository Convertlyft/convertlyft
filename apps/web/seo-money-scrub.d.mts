// Hand-written declarations for seo-money-scrub.mjs (CVL-446 #7b).
export declare const CREDIT_KEY: RegExp;
export declare const DOLLAR_KEY: RegExp;
export declare const OWNER_MONEY_KEY: RegExp;
export declare const PRICED_TEXT: RegExp;
export declare function scrubMoney<T>(value: T, v2: boolean): T;
