/**
 * CHROME'S WEBMCP ORIGIN TRIAL, FOR THE MARKETING SITE'S TWO TOOL FORMS (S39).
 *
 * /seo-audit and /agent-readiness declare their forms as WebMCP tools. Stock
 * Chrome registers them only while the page carries our origin-trial token
 * (Chrome 149 to 156), and ours is a THIRD-PARTY token: Chrome honours it only
 * when a script served from convertlyft.example creates the meta tag — never from
 * a <meta> in the served HTML, never from an inline script. This is that
 * script, loaded from each page's <head> so the trial is on before the forms
 * are parsed.
 *
 * NOT A SECOND INJECTOR. It is the dashboard's own (adapter.js
 * injectOriginTrialToken: the meta, its mark, and nothing after the trial's
 * last day, read from the one place apps/web keeps it). The token is a deploy
 * variable, never committed: scripts/build-public-tools.mjs builds it in at
 * deploy, and with none — staging, a local build — this injects nothing and
 * the forms are still forms.
 */
import { injectOriginTrialToken } from '../dashboard/internals/webmcp/adapter';

/* global __CVL_WEBMCP_TRIAL_TOKEN__ */
// eslint-disable-next-line no-undef
injectOriginTrialToken(document, typeof __CVL_WEBMCP_TRIAL_TOKEN__ === 'string' ? __CVL_WEBMCP_TRIAL_TOKEN__ : '');
