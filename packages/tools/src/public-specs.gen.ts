/**
 * GENERATED from production's MCP registry (.archive/web/lib/mcp/registry.ts) by
 * .archive/web/tests/649-public-specs-gen.test.ts — do not edit. Regenerate: CVL_WRITE_PUBLIC_SPECS=1 npx vitest run
 * .archive/web/tests/649-public-specs-gen.test.ts. CVL-649 S5.3: Ask's loop shows these to the model, because Ask's
 * door calls these tools there.
 */
export const PUBLIC_SPECS: Readonly<Record<string, { title: string; description: string; inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] } }>> = {
  "cvl_funnels_list": {
    "title": "Which funnels does this workspace have?",
    "description": "The funnels this credential may read — id, name, created_at, kind, and how many stages each one has. default_funnel is the main funnel set up for the site type (the one the Funnels page opens on; null until the site has a type and sends a result). needs_fixing on a funnel names the events it uses that this site has never sent, with the reason in words: such a funnel can never count anyone, so do not read its zero as a result. The id is what the funnel reports require, and this is the only credential-reachable way to learn one, so call this before any funnel report rather than guessing an id. `total` is the true count and `truncated` says whether the list was capped, so a cut list can never be mistaken for a whole one.",
    "inputSchema": {
      "type": "object",
      "properties": {}
    }
  },
  "cvl_install_verify": {
    "title": "Is the Convertlyft tag working on this site?",
    "description": "Whether this workspace’s tag has ever run, and when it is not reporting, which of the diagnosable reasons applies — nothing seen at all, only crawler traffic (which means the tag WORKS), or events from a single page path. Read `reason` and `detail`, not just `installed`: a bot-filtered site is installed. counts.real_visits is visits (sessions); counts.real_events is events. `replays` says whether visits are being recorded. Pass verbose: true for the reasons this build cannot derive, so four reasons are never mistaken for all of them.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "verbose": {
          "type": "boolean",
          "description": "true adds reasons_not_derivable — the same two entries on every call, so they are left out by default."
        }
      }
    }
  },
  "cvl_issue_detail": {
    "title": "One error, in full",
    "description": "Everything known about one error, by fingerprint: title, culprit, level, whether it is site-wide, how many people hit it, first and last seen, its status, and a symbolicated stack with a fix instruction. Fingerprints come from the errors report. An unknown fingerprint is refused with code issue_not_found and tells you how many issues the window did hold — an error outside your window is not an error that does not exist.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "fingerprint": {
          "type": "string",
          "description": "The issue fingerprint, exactly as the errors report gave it."
        },
        "window_handle": {
          "type": "string",
          "description": "The handle from an earlier call in this chain. Present it and you get that call’s exact window back. Takes precedence over from/to."
        },
        "from": {
          "type": "string",
          "description": "Start of the window, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone (2026-01-01) means the start of that day, UTC. Omit from and to (and window_handle) and it defaults to 30 days ago, whole UTC days: the answer’s window then says default: last_30_days. all_time: true reads every retained day."
        },
        "to": {
          "type": "string",
          "description": "End of the window, same full-timestamp shape: 2026-01-10T23:59:59Z. A date alone means the end of that day, UTC. Omit for now."
        },
        "all_time": {
          "type": "boolean",
          "description": "true reads every retained day (all time) instead of the last 30 days. Send it without from, to or window_handle."
        }
      },
      "required": [
        "fingerprint"
      ]
    }
  },
  "cvl_proposals_list": {
    "title": "What is queued for the owner to decide",
    "description": "Fixes this workspace has been offered and not yet decided on, oldest first. Default is what still needs a decision (queued_for_approval); pass status to see other states. A proposal is APPLIED BY A HUMAN — listing one here is not permission to act on it, and nothing on this server lets a credential approve its own proposal.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "status": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "drafted",
              "queued_for_approval",
              "approved",
              "applying",
              "applied",
              "apply_failed",
              "rejected",
              "superseded",
              "reverting",
              "reverted",
              "revert_failed"
            ]
          },
          "description": "Which states to include. Omit for queued_for_approval only."
        }
      }
    }
  },
  "cvl_recall": {
    "title": "What this workspace already knows",
    "description": "The decision ledger for this workspace, newest first: what was found before, with the evidence behind each and the window it was computed over, decisions that were made, stated preferences, and questions previously put to the owner that nobody answered. Call this FIRST in a conversation — anything here has already been established and does not need deriving again. total and returned are both given, so you can tell a page from the whole set. A row with receipt_stale is historical: quote it with its date, never as a current figure.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "finding",
            "decision",
            "preference",
            "question"
          ],
          "description": "Restrict to one kind. Omit for all four."
        },
        "since": {
          "type": "string",
          "description": "ISO 8601. Only rows recorded at or after this instant."
        }
      }
    }
  },
  "cvl_remember": {
    "title": "Record what you concluded",
    "description": "Append one row to this workspace’s ledger so the next conversation does not derive it again. A claim about the data (kind \"finding\") MUST carry the receipt_id (the evidence id) of the call it came from and the window it covers — a claim with no evidence behind it is refused, by design. A decision, preference or question needs no evidence. You cannot delete anything here; only the owner can, from their settings.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "finding",
            "decision",
            "preference",
            "question"
          ],
          "description": "finding = a claim about the data, needs an evidence id. decision = what was chosen. preference = how this owner wants things done. question = something you asked and nobody answered."
        },
        "statement": {
          "type": "string",
          "description": "One sentence, in the words a person would read."
        },
        "receipt_id": {
          "type": "string",
          "description": "Required for a claim about the data (kind \"finding\"): the receipt_id returned by the call the claim came from."
        },
        "from": {
          "type": "string",
          "description": "ISO 8601 start of the window the claim covers. Omit for all time."
        },
        "to": {
          "type": "string",
          "description": "ISO 8601 end. Required for a claim about the data (kind \"finding\")."
        },
        "window_from": {
          "type": "string",
          "description": "Older name for from, still accepted."
        },
        "window_to": {
          "type": "string",
          "description": "Older name for to, still accepted."
        }
      },
      "required": [
        "kind",
        "statement"
      ]
    }
  }
};
