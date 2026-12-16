'use client';

import { Fragment, useState, type ReactNode } from 'react';
import type { OnboardingStatus } from './types';

/**
 * The design draft's "Paste this on every page" panel, plus the completion
 * hand-off the picked template needs (PRD A6 / panel v2 H8 + H11):
 *  - install hand-off for whoever (or whatever) edits the site,
 *  - Ecommerce: the builder instruction that makes orders carry amount+currency,
 *  - Lead-gen: the secret-key server call that closes the funnel.
 * Every string comes from the API, so what a seam test asserts is what a
 * customer copies.
 */
export default function SnippetPanel({ status }: { status: OnboardingStatus }) {
  const { snippet, workspace } = status;
  return (
    <>
      <div className="panel" style={{ marginTop: 14 }}>
        <div className="panel-h">
          <h2>Paste this on every page</h2>
          <span className="sub">inside &lt;head&gt;</span>
          <span className="chip mut">Read-only</span>
          <CopyButton text={snippet.tag} label="Copy" style={{ marginLeft: 'auto' }} />
        </div>
        <div className="panel-b">
          <div className="snippet">
            <SnippetTag tag={snippet.tag} publicKey={workspace.public_key} />
          </div>
          <p style={{ marginTop: 10, fontSize: 13.5, color: 'var(--muted)' }}>
            The tag observes only: it can see what happens on your pages, and can never change your
            site.
          </p>
          <p style={{ marginTop: 12, fontSize: 13.5, color: 'var(--muted)' }}>
            Never edited code?{' '}
            <CopyButton
              text={snippet.builder_install_instructions}
              label="Copy instructions for my builder"
              copiedLabel="Copied — paste it into your builder's chat"
            />{' '}
            — then paste them into your AI site builder, or send them to whoever built the site.
          </p>
        </div>
      </div>

      {snippet.builder_revenue_instructions ? (
        <HandoffPanel
          title="The order total"
          sub="so revenue is exact"
          body={
            <>
              Your snippet already picks up add-to-cart, checkout and orders on its own. The one
              thing it cannot invent is the amount — so your order-confirmation page hands it over,
              exactly once. The instructions below cover both shapes an order page comes in; your
              builder follows whichever matches.
            </>
          }
          instructions={snippet.builder_revenue_instructions}
          copyLabel="Copy instructions for my builder"
          copiedLabel="Copied — paste it into your builder's chat"
        />
      ) : null}

      {snippet.server_purchase_instructions ? (
        <HandoffPanel
          title="When a deal closes"
          sub="post it from your server, with your secret key"
          body={
            <>
              Deals close off the site, so the last step comes from your side: post the deal with
              your secret key and it lands in your funnel as a Purchase. Never put the secret key in
              your website code — only your server should hold it. Your key was shown once, when
              this workspace was created; we keep only a fingerprint of it and cannot show it
              again. Lost it? Settings issues a new one and retires the old.
            </>
          }
          instructions={snippet.server_purchase_instructions}
          copyLabel="Copy the example"
        />
      ) : null}
    </>
  );
}

function HandoffPanel({
  title,
  sub,
  body,
  instructions,
  copyLabel,
  copiedLabel,
}: {
  title: string;
  sub: string;
  body: ReactNode;
  instructions: string;
  copyLabel: string;
  copiedLabel?: string;
}) {
  return (
    <div className="panel" style={{ marginTop: 14 }}>
      <div className="panel-h">
        <h2>{title}</h2>
        <span className="sub">{sub}</span>
        <CopyButton
          text={instructions}
          label={copyLabel}
          copiedLabel={copiedLabel}
          style={{ marginLeft: 'auto' }}
        />
      </div>
      <div className="panel-b">
        <p style={{ fontSize: 13.5, color: 'var(--muted)' }}>{body}</p>
        <div className="snippet wrap">{instructions}</div>
      </div>
    </div>
  );
}

/** The draft's copy affordance: the button says what happened, then resets. */
export function CopyButton({
  text,
  label,
  copiedLabel = 'Copied',
  style,
}: {
  text: string;
  label: string;
  copiedLabel?: string;
  style?: React.CSSProperties;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard blocked — the block below stays selectable.
    }
  }

  return (
    <button className="btn2" type="button" onClick={() => void copy()} style={style}>
      {copied ? copiedLabel : label}
    </button>
  );
}

/** Highlight the src and the key, exactly as the draft's `.g` spans do. */
function SnippetTag({ tag, publicKey }: { tag: string; publicKey: string }) {
  const parts: ReactNode[] = [];
  let rest = tag;
  for (const highlight of [tag.match(/src="([^"]+)"/)?.[1], publicKey]) {
    if (!highlight) continue;
    const at = rest.indexOf(highlight);
    if (at < 0) continue;
    parts.push(rest.slice(0, at), <span className="g">{highlight}</span>);
    rest = rest.slice(at + highlight.length);
  }
  parts.push(rest);
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>{part}</Fragment>
      ))}
    </>
  );
}
