// CVL-482 1.4 / 1.5 / 1.6 (?seo=rivals): the Competitors screen with the account's one allowance ("3 of 5 used across
// your sites"), a site the owner added that no check has seen yet, and You vs them agreeing with Domains (4 of 19).
// Demo data only (fixtures/demo.js rules); nothing reaches a server.
const LOC = 2840;
const ADDED = 'a-rival-the-owner-added-with-a-long-name.example';
const seoState = () => new URLSearchParams(globalThis.location?.search ?? '').get('seo');

const competitors = {
  market: LOC, lane: 'business', basedOn: 19, refreshedAt: '2026-10-01T05:00:00Z', scoredAt: '2026-10-11T02:40:00Z', laneCounts: { authority: 1 }, nothingFound: null, hiddenUnrelated: 0,
  allowance: { limit: 5, used: 3 },
  rows: [
    { domain: ADDED, label: 'business', score: null, sharedMoney: 0, ofMoney: 19, top3: 0, state: 'pinned', used: true, notSeen: true, reason: 'Added, not seen in your checked searches yet' },
    { domain: 'linenhouse-rival.example', label: 'business', score: 1081, sharedMoney: 4, ofMoney: 19, top3: 1, state: 'auto', used: true, notSeen: false, reason: 'ranks on 4 of your 19 money keywords, top 3 on 1' },
    { domain: 'tablecloth-store.example', label: 'business', score: 412, sharedMoney: 3, ofMoney: 19, top3: 0, state: 'auto', used: true, notSeen: false, reason: 'ranks on 3 of your 19 money keywords, top 3 on 0' },
  ],
};
const compare = { metrics: ['moneyRanked', 'top3', 'top10', 'avgPositionShared'], rivalsPending: false, ofMoney: 19,
  columns: [
    { domain: 'you', moneyRanked: 6, top3: 1, top10: 4, avgPositionShared: 8.5 },
    { domain: ADDED, notSeen: true, moneyRanked: null, top3: null, top10: null, avgPositionShared: null }, // nothing read: "not read yet"
    { domain: 'linenhouse-rival.example', moneyRanked: 4, top3: 1, top10: 3, avgPositionShared: 14 },
    { domain: 'tablecloth-store.example', moneyRanked: 3, top3: 0, top10: 2, avgPositionShared: 11.3 },
  ] };

/** The ?seo=rivals answer for a read, or undefined to fall through to the other states. */
export const rivalsOnly = (route) => (seoState() !== 'rivals' ? undefined : { competitors, compare }[route]);
