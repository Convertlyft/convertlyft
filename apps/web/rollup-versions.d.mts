// Hand-written declarations for rollup-versions.mjs (see explore-sql.d.mts).
/** The events rule version (rollup_state.events_v) the rollup writer stamps. */
export declare const ROLLUP_EVENTS_V: number;
/** CVL-388 S5: the event rule without and with the V388 change; a reader accepts either. */
export declare const ROLLUP_EVENTS_V_PLAIN: number;
export declare const ROLLUP_EVENTS_V_388: number;
/** The sessions rule version (rollup_state.sessions_v) the rollup writer stamps. */
export declare const ROLLUP_SESSIONS_V: number;
/** CVL-388 S6: the session rule without and with the country split; a reader accepts either. */
export declare const ROLLUP_SESSIONS_V_PLAIN: number;
export declare const ROLLUP_SESSIONS_V_COUNTRY: number;
/** CVL-388 FLIP 2 (CVL_ROLLUP_V389): equal to the V388 pair until the first grain lands in rollup-v389-grains.mjs. */
export declare const ROLLUP_EVENTS_V_389: number;
export declare const ROLLUP_SESSIONS_V_389: number;
/** CVL-863: every event / session version a ready site may carry (the writer's own accept lists). */
export declare const ROLLUP_EVENTS_V_OK: readonly number[];
export declare const ROLLUP_SESSIONS_V_OK: readonly number[];
