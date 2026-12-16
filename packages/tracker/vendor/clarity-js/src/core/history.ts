import { BooleanFlag, Code, Constant, Metric, Setting, Severity } from "@clarity-types/data";
import * as clarity from "@src/clarity";
import * as core from "@src/core";
import config from "@src/core/config";
import { bind } from "@src/core/event";
import * as internal from "@src/diagnostic/internal";
import * as metric from "@src/data/metric";
import * as upload from "@src/data/upload";

let pushState = null;
let replaceState = null;
let url = null;
let depth = 0;

export function start(): void {
    url = getCurrentUrl();
    depth = 0;
    bind(window, "popstate", compute);
    pushState = proxyHistory(pushState, "pushState");
    replaceState = proxyHistory(replaceState, "replaceState");
}

function proxyHistory(original: Function, method: string): Function {
    if (original === null) {
        try {
            original = history[method];
            history[method] = function(): void {
                // Cap re-entrancy so a foreign history wrapper (e.g. Chrome for iOS) that
                // re-enters this proxy can't recurse until the stack overflows.
                if (depth >= Setting.CallStackDepth) {
                    internal.log(Code.CallStackDepth, Severity.Info);
                    return;
                }
                depth++;
                try {
                    // Modified by Convertlyft (CVL-462 D31): stop BEFORE an in-site move into a page the site skips,
                    // so this page's last upload still names this page and nothing of the next one is recorded.
                    if (core.active() && arguments[2] != null && skipped(String(arguments[2]))) { skipStop(); }
                    original.apply(this, arguments);
                } finally {
                    depth--;
                }
                if (core.active()) {
                    compute();
                }
            };
        } catch (e) {
            // history method may be readonly (e.g., Safari iOS WKWebView)
            original = null;
        }
    }
    return original;
}

function compute(): void {
    if (url !== getCurrentUrl()) {
        // Modified by Convertlyft (CVL-462 D31): a Back/Forward move into a skipped page: what is pending is dropped.
        if (skipped(location.href)) { upload.dropNextFinal(); skipStop(); return; }
        // If the url changed, start tracking it as a new page
        clarity.stop();
        window.setTimeout(restart, config.restart ?? Setting.RestartDelay);
    }
}

function restart(): void {
    // Modified by Convertlyft (CVL-462 D31): never start on a skipped page (a back/forward move into one).
    if (skipped(location.href)) { (window as any).__cvlRecSkipped = Date.now(); return; }
    clarity.start();
    metric.max(Metric.SinglePage, BooleanFlag.True);
}

// Modified by Convertlyft (CVL-462 D31): the site's Pages to skip, handed over by rec.ts as window.__cvlRecSkip.
function skipped(url: string): boolean {
    try {
        let skip = (window as any).__cvlRecSkip;
        return typeof skip === "function" && skip(new URL(url, location.href).pathname);
    } catch (e) {
        return false;
    }
}

// Modified by Convertlyft (CVL-462 D31): stopped BECAUSE of a skipped page, and when. rec.ts starts the recorder again
// on the next allowed page only after this stop, never after one for another reason (an END, an "off" answer).
function skipStop(): void {
    (window as any).__cvlRecSkipped = Date.now();
    clarity.stop();
}

function getCurrentUrl(): string {
    return location.href ? location.href.replace(location.hash, Constant.Empty) : location.href;
}

export function stop(): void {
    url = null;
    depth = 0;
}
