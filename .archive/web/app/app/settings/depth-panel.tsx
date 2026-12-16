'use client';

import { useEffect, useState } from 'react';

/**
 * CVL-96 S8b seam 3 — HOW DEEP WE LOOK, and what it costs, on the settings
 * page beside the other two things an owner sets about their site.
 *
 * The ticket's Done clause is a property of THIS component: "a depth change
 * is reflected in the quoted price before the owner confirms." So the whole
 * board — every offered depth, already priced and already worded — arrives in
 * one response, and moving the control swaps which sentence is shown. No
 * round trip, no spinner between choosing and seeing, and no arithmetic in
 * the browser: every figure below was composed by the server from one read of
 * the provider's own price list, and this file only decides which of them is
 * on screen.
 *
 * IT COMPOSES NO SENTENCE ABOUT MONEY. The four strings it can print that the
 * server did not send are the two failures ("we could not…"), and neither
 * carries a figure. That is deliberate: a price this file assembled would be a
 * price nothing measured.
 */

interface DepthOption {
  depth: number;
  pages: number;
  /** Null when the provider's price list could not be quoted from at all. */
  price_line: string | null;
  reach_line: string;
}

interface Board {
  tracking: boolean;
  current_depth?: number;
  keywords?: number;
  usd_per_page?: number | null;
  live?: boolean;
  basis_line?: string | null;
  blocked_line?: string | null;
  measured_line?: string;
  options: DepthOption[];
  /** Set on the not-tracking board, and on every PATCH reply. */
  sentence?: string;
}

const LOAD_FAILED = 'We could not price a depth change just now. Nothing has changed.';
const CONFIRM_FAILED = 'We could not change the depth for this site. Nothing has changed.';
const START_FAILED = 'We could not start checking positions for this site. Nothing has changed.';

/** Offered rather than assumed, and shown in the field so it is a default the
 *  owner can see. A locale nobody was told about is the drift manual §5(b)
 *  exists for. */
const DEFAULT_LANGUAGE = 'English';

const START_EXPLAINER =
  'One search per line — the words someone would actually type into Google. We ' +
  'check them once a night, on desktop, in the country and language you give ' +
  'us. You will see the price before anything starts, and nothing is charged ' +
  'until the first check runs.';

/**
 * It said "— the price above is for your own keyword list, at your own
 * settings", and both halves of that clause were wrong in a state this panel
 * actually reaches: while a change is pending the price above is for the
 * PROPOSED depth, not the settings; and when the price list cannot be quoted
 * from there is no price above at all. The price line names its own keyword
 * count and depth, so the clause was carrying nothing the reader did not
 * already have.
 */
const EXPLAINER =
  'This is how far down each search result page we look. We buy results by the ' +
  'page of 10, so looking deeper costs more and shows you more.';

/** Amber is leak/warn: we refused to spend past what you were quoted. Red is
 *  reserved for a thing that is broken, which a refused confirmation is not. */
const WARN = { color: 'var(--amber)' } as const;

export default function DepthPanel({ isOwner }: { isOwner: boolean }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // The start form's own state. It exists only while `tracking` is false.
  const [typedKeywords, setTypedKeywords] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  /** The quote the owner has been SHOWN for the list they typed, or null when
   *  there is none to echo — which is also what decides whether the button
   *  that spends money is on screen at all. */
  const [quote, setQuote] = useState<{
    usdPerPage: number;
    live: boolean;
    keywords: number;
  } | null>(null);
  /** The reply to the LAST confirmation, and nothing else. It is cleared the
   *  moment the selection moves, because a sentence about the depth we just
   *  set is not a sentence about the depth now on screen — and the control is
   *  locked while a confirmation is open so the selection cannot move out from
   *  under a reply that is already on its way. */
  const [result, setResult] = useState<{ ok: boolean; sentence: string } | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const res = await fetch('/api/seo/rank-depth').catch(() => null);
      if (!live) return;
      if (!res?.ok) {
        setLoadFailed(true);
        return;
      }
      // A 2xx that is not JSON rejects here. Unguarded that rejection escaped
      // this async IIFE and neither branch of state ran, so the panel rendered
      // its heading over nothing at all — no board, and no sentence saying
      // why. The confirm path below already does this correctly.
      const body = (await res.json().catch(() => null)) as Board | null;
      if (!live) return;
      if (!body) {
        setLoadFailed(true);
        return;
      }
      setBoard(body);
      setSelected(body.current_depth ?? null);
    })();
    return () => {
      live = false;
    };
  }, []);

  /**
   * The typed list, counted the way the server will count it — trimmed, inner
   * whitespace collapsed, blanks dropped, repeats dropped CASE-INSENSITIVELY.
   *
   * THE CASE RULE IS NOT A DETAIL, AND GETTING IT WRONG DEADLOCKED THE FORM.
   * This de-duplicated case-sensitively while `readKeywordList` on the server
   * de-duplicated case-insensitively. A blind critic (2026-08-18, F2) drove the
   * [removed when published: a note that named a real site or a private business detail]
   * [removed when published: a note that named a real site or a private business detail]
   * quote check refused with *"The keywords on this site changed while this
   * page was open"* — which was false, nothing had changed — and then invited a
   * re-confirm that re-quoted 3 and refused identically. A tenant whose list
   * contained any case-varying repeat could never start tracking at all.
   *
   * ponytail: this is still the counting half of `readKeywordList` duplicated
   * into a client component, because that module is server-only and the button
   * has to know whether there is anything to price. It is kept honest by test
   * 279, which runs BOTH implementations over the same awkward inputs and
   * asserts the counts match — the guard that would have caught the deadlock
   * before it shipped. The server's copy is still the one that decides what is
   * stored.
   */
  const typedList = typedKeywords
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(
      (line, index, all) =>
        line.length > 0 &&
        all.findIndex((other) => other.toLowerCase() === line.toLowerCase()) === index,
    );

  /** Step one: what would this list cost? A free read, and nothing is written. */
  async function priceIt(): Promise<void> {
    setBusy(true);
    setResult(null);
    const res = await fetch(
      `/api/seo/rank-depth?keywords=${encodeURIComponent(String(typedList.length))}`,
    ).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as Board | null;
    if (!res?.ok || !body || typeof body.usd_per_page !== 'number') {
      // No figure, so no offer to start: the button that spends money only
      // appears beside a price that exists.
      setQuote(null);
      setResult({ ok: false, sentence: LOAD_FAILED });
      return;
    }
    setBoard(body);
    setSelected(body.current_depth ?? null);
    setQuote({
      usdPerPage: body.usd_per_page,
      live: body.live === true,
      keywords: typedList.length,
    });
  }

  /** Step two: start, echoing the quote they were just shown. */
  async function startIt(): Promise<void> {
    if (!quote || selected === null) return;
    setBusy(true);
    setResult(null);
    const res = await fetch('/api/seo/rank-depth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        country,
        language: language.trim().length > 0 ? language : undefined,
        keywords: typedKeywords,
        // The browser is the only thing that knows this, and it is what the
        // nightly window is registered against.
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        depth: selected,
        quoted_usd_per_page: quote.usdPerPage,
        quoted_live: quote.live,
        quoted_keywords: quote.keywords,
      }),
    }).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as Board | null;
    if (!body?.sentence) {
      setResult({ ok: false, sentence: START_FAILED });
      return;
    }
    setBoard(body);
    if (res?.ok) {
      setQuote(null);
      setTypedKeywords('');
    }
    setResult({ ok: res?.ok === true, sentence: body.sentence });
  }

  async function confirm(): Promise<void> {
    if (
      !board ||
      selected === null ||
      typeof board.usd_per_page !== 'number' ||
      typeof board.live !== 'boolean' ||
      typeof board.keywords !== 'number'
    ) {
      return;
    }
    setBusy(true);
    setResult(null);
    const res = await fetch('/api/seo/rank-depth', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      // THE QUOTE THE OWNER WAS SHOWN, handed back whole so the server can
      // check it against today's before it writes anything. This is the reason
      // a quote is not merely decoration — and it is the WHOLE quote, not one
      // of its parts:
      //
      //   usd_per_page  the rate;
      //   live          whether that rate was read from the provider or taken
      //                 from the pin. Dropping it left the server unable to
      //                 tell the two apart, and its refusal then reported a
      //                 price movement it had only one end of;
      //   keywords      the count the price line was multiplied by. The rate
      //                 can hold while the list grows, and the promise is the
      //                 product.
      body: JSON.stringify({
        depth: selected,
        quoted_usd_per_page: board.usd_per_page,
        quoted_live: board.live,
        quoted_keywords: board.keywords,
      }),
    }).catch(() => null);
    setBusy(false);
    if (!res) {
      setResult({ ok: false, sentence: CONFIRM_FAILED });
      return;
    }
    const body = (await res.json().catch(() => null)) as Board | null;
    if (!body?.sentence) {
      setResult({ ok: false, sentence: CONFIRM_FAILED });
      return;
    }
    setBoard(body);
    // A REFUSAL LEAVES THE CHOICE STANDING. The owner still wants that depth;
    // what changed is the price, and the refusal's own last clause invites
    // them to confirm again — so the control must still be on their number,
    // now beside today's figure rather than the expired one.
    if (res.ok) setSelected(body.current_depth ?? selected);
    setResult({ ok: res.ok, sentence: body.sentence });
  }

  const option = board?.options.find((candidate) => candidate.depth === selected) ?? null;
  const priced = typeof board?.usd_per_page === 'number';
  const changed = board?.tracking === true && selected !== board.current_depth;

  /**
   * A PATCH reply can hand back a refusal the rebuilt board ALREADY carries —
   * a price list that lost the line, or a site that stopped tracking between
   * the render and the button. Printed in both places the owner reads the
   * identical sentence twice, three rows apart, which reads as two separate
   * findings about two separate things. It is the same defect that took the
   * price out of the success sentence.
   */
  const alsoOnBoard =
    result !== null &&
    (result.sentence === board?.blocked_line ||
      (board?.tracking === false && result.sentence === board.sentence));

  return (
    <div className="panel">
      <div className="panel-h">
        <h2>Search positions</h2>
        {isOwner && board?.tracking && board.options.length > 0 ? (
          <select
            aria-label="How far down the results we look"
            value={selected ?? ''}
            /**
             * LOCKED WHILE A CONFIRMATION IS OPEN, and that is a correctness
             * property, not a courtesy. The reply is composed server-side for
             * the depth that was SENT. Leave the control live and an owner can
             * move it while the request is in flight: the refusal computed for
             * the top 100 — "confirm again if you still want the top 100" —
             * then lands above a price line for the top 20 and a button
             * reading "Confirm the top 20". The sentence invites a press and
             * the button beside it writes a depth that sentence was never
             * about. On the success path the same race snaps the control back
             * and discards what the owner just chose, silently.
             *
             * ponytail: locking the control is one attribute, and it closes
             * the race at the only place an owner can start it. Carrying the
             * requested depth on the request and discarding a mismatched reply
             * would be the upgrade path if this panel ever gains a second way
             * to change the selection.
             */
            disabled={busy}
            onChange={(e) => {
              setSelected(Number(e.target.value));
              setResult(null);
            }}
          >
            {board.options.map((candidate) => (
              <option key={candidate.depth} value={candidate.depth}>
                Top {candidate.depth}
              </option>
            ))}
          </select>
        ) : (
          <span className="sub">how deep we look</span>
        )}
      </div>

      {loadFailed ? (
        <div className="setrow">
          <span className="val fail">{LOAD_FAILED}</span>
        </div>
      ) : null}

      {board && !board.tracking ? (
        <div className="setrow">
          <span className="val">{board.sentence}</span>
        </div>
      ) : null}

      {/* THE START FORM, and the reason it is two steps.
          `seo_rank_targets` had no writer at all, so this panel showed the
          sentence above to every site and nothing could ever move past it. It
          is Price-then-Start rather than one button because the ticket's own
          clause is that the price is reflected BEFORE the owner confirms, and
          the list they are typing is what the price is a function of — so the
          quote has to be asked for after the list exists and echoed back when
          they commit to it. It also means no fetch per keystroke on an
          endpoint the nightly batch's pre-flight shares. */}
      {board && !board.tracking && isOwner ? (
        <div className="panel-b">
          <label className="setrow" htmlFor="rank-keywords">
            <b>Keywords</b>
          </label>
          <textarea
            id="rank-keywords"
            className="input"
            rows={4}
            value={typedKeywords}
            aria-label="The searches you want to be found for, one per line"
            placeholder={'emergency plumber\nboiler repair'}
            onChange={(e) => {
              setTypedKeywords(e.target.value);
              // The quote on screen was for the previous list, so it stops
              // being shown the moment the list stops matching it.
              setQuote(null);
            }}
          />
          <div className="addrow">
            <input
              className="input"
              type="text"
              value={country}
              aria-label="The country you want to be found in"
              placeholder="United Arab Emirates"
              onChange={(e) => setCountry(e.target.value)}
            />
            <input
              className="input"
              type="text"
              value={language}
              aria-label="The language people search in"
              placeholder={DEFAULT_LANGUAGE}
              onChange={(e) => setLanguage(e.target.value)}
            />
          </div>
          <div className="addrow">
            <button
              type="button"
              className="btn2"
              disabled={busy || typedList.length === 0}
              onClick={() => void priceIt()}
            >
              {busy ? 'Pricing…' : 'Show me the price'}
            </button>
            {quote ? (
              <button type="button" className="btn2" disabled={busy} onClick={() => void startIt()}>
                {busy ? 'Starting…' : `Start checking ${typedList.length === 1 ? 'it' : 'them'}`}
              </button>
            ) : null}
          </div>
          <div className="note">{START_EXPLAINER}</div>
        </div>
      ) : null}

      {option ? (
        <div className="setrow">
          <span className="val">{option.reach_line}</span>
        </div>
      ) : null}

      {option?.price_line ? (
        <div className="setrow">
          <b>Cost</b>
          <span className="val">{option.price_line}</span>
        </div>
      ) : null}

      {board?.basis_line ? (
        <div className="setrow">
          <span className="val">{board.basis_line}</span>
        </div>
      ) : null}

      {board?.blocked_line ? (
        <div className="setrow">
          <span className="val" style={WARN}>
            {board.blocked_line}
          </span>
        </div>
      ) : null}

      {/* ABOVE the button, not below it. A refusal reads "confirm again if you
          still want the top 20" — under the button, an owner has pressed it
          again before reaching the sentence that says why it did nothing. */}
      {result && !alsoOnBoard ? (
        <div className="setrow">
          <span className="val" style={result.ok ? undefined : WARN}>
            {result.sentence}
          </span>
        </div>
      ) : null}

      {isOwner && changed && priced ? (
        <div className="panel-b">
          <div className="addrow">
            <button type="button" className="btn2" disabled={busy} onClick={() => void confirm()}>
              {busy ? 'Changing…' : `Confirm the top ${selected}`}
            </button>
          </div>
        </div>
      ) : null}

      {/* It points at no figure on this page — it used to, and the figure it
          pointed at was the depth the owner had SELECTED, which is not their
          bill until they confirm it. It is still shown only beside a real
          quote, because "for scale" needs something to be a scale of. */}
      {board?.tracking && priced && (board.keywords ?? 0) > 0 ? (
        <div className="note">{board.measured_line}</div>
      ) : null}
      {board?.tracking ? <div className="note">{EXPLAINER}</div> : null}
    </div>
  );
}
