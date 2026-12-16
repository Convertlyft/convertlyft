/** The GET /api/onboarding/status contract, as the wizard reads it. */
export interface OnboardingStatus {
  workspace: {
    id: string;
    name: string;
    site_url: string | null;
    public_key: string;
    funnel_id: string | null;
    template: 'ecommerce' | 'lead_gen' | null;
  };
  /**
   * CVL-313 — which of this workspace's funnel stages nothing can ever stamp,
   * and why. Computed once by `onboardingSnapshot` (CVL-280 seam 2, CVL-310)
   * and passed straight through by the route; the wizard renders it and does
   * not re-derive it.
   *
   * `template` is here as well as on `workspace` because it is what makes the
   * stage list readable: `null` means no template was ever applied and the
   * workspace is on the default mappings, a value means a mapping was removed
   * after one was. The same `unreachable_stages` is two different sentences
   * under those two states.
   */
  funnel_wiring: {
    template: 'ecommerce' | 'lead_gen' | null;
    /** Stage keys with no event mapping at all, in funnel order. */
    unreachable_stages: string[];
    /** Mapped, and not stamped once in the workspace's whole history. */
    never_stamped_stages: string[];
    /** Stamped at least once, ever, in funnel order. */
    stamped_stages: string[];
  };
  snippet: {
    tag: string;
    builder_install_instructions: string;
    builder_revenue_instructions: string | null;
    server_purchase_instructions: string | null;
  };
  live_check: {
    /**
     * CVL-104: `blocked` means we read the site's Content-Security-Policy and
     * it refuses our tag. Adding it here is not cosmetic — while this union
     * said three states, `blocked` fell through the panel's ternary into the
     * optimistic "Listening…" line, so the case the ticket exists for rendered
     * BETTER than it had before. A stale client contract type-checks perfectly.
     */
    state: 'listening' | 'help' | 'confirmed' | 'blocked';
    install_check:
      | { status: 'skipped' }
      | { status: 'allowed' }
      | { status: 'blocked'; origin: string; directives: string[]; fix: string; snippet: string }
      | { status: 'unavailable'; note: string };
    event_count: number;
    first_event: {
      event_key: string;
      path: string | null;
      country: string | null;
      occurred_at: string;
    } | null;
    test_page_url: string;
  };
}
