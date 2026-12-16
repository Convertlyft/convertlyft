import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Pricing v2 launch leak 2 (Q9 + GLOSSARY D24): with the switch on, no tool description, argument
 * description or output-schema description says "credit" — MCP clients, the REST OpenAPI and Ask read
 * these. Field and argument NAMES (credits_used, confirm_cost) are the API's and are not checked.
 * The switch is read when the catalogue loads, so each case loads it fresh.
 */
async function catalogue(v2: boolean) {
  vi.resetModules();
  vi.stubEnv('CVL_PRICING_V2', v2 ? '1' : '');
  return import('../../../packages/tools/src/index');
}

function descriptions(value: unknown, path: string, out: Array<[string, string]>): void {
  if (Array.isArray(value)) { value.forEach((v, i) => descriptions(v, `${path}[${i}]`, out)); return; }
  if (value === null || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((k === 'description' || k === 'title') && typeof v === 'string') out.push([`${path}.${k}`, v]);
    else descriptions(v, `${path}.${k}`, out);
  }
}

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('tool text under Pricing v2', () => {
  it('switch on: no description in the whole catalogue says credit', async () => {
    const { TOOL_SPECS, NOT_EXECUTED_SENTENCE } = await catalogue(true);
    const found: Array<[string, string]> = [];
    descriptions(TOOL_SPECS, 'TOOL_SPECS', found);
    const leaks = found.filter(([, text]) => /credit/i.test(text)).map(([where, text]) => `${where}: ${text.slice(0, 120)}`);
    expect(leaks).toEqual([]);
    expect(NOT_EXECUTED_SENTENCE).not.toMatch(/credit/i);
    expect(found.length).toBeGreaterThan(200);
  });

  // guard: CVL-448 (a) — credits are a hidden cost meter; the v1 wording that named them is gone, switch or not.
  it('switch off: still no description says credit (CVL-448: one wording, no v1)', async () => {
    const { TOOL_SPECS, NOT_EXECUTED_SENTENCE } = await catalogue(false);
    const found: Array<[string, string]> = [];
    descriptions(TOOL_SPECS, 'TOOL_SPECS', found);
    expect(found.filter(([, text]) => /credit/i.test(text)).map(([where]) => where)).toEqual([]);
    expect(NOT_EXECUTED_SENTENCE).not.toMatch(/credit/i);
    expect(found.length).toBeGreaterThan(200);
  });

  // CVL-446 #7 (#1485 merge review): every paid tool's text says what the dry run really answers. No "estimate"
  // (estimated_credits_max is always null), no "limit left" (fits_today never says how much is left), and confirm_cost
  // never claimed to cap a call on every plan (Pricing v2 ignores it).
  it('every dry_run description names fits_today and claims no estimate, no limit left and no cap', async () => {
    const { TOOL_SPECS } = await catalogue(true);
    const paid = (TOOL_SPECS as unknown as ReadonlyArray<{ name: string; description: string; inputSchema?: { properties?: Record<string, { description?: string }> } }>)
      .filter((t) => t.inputSchema?.properties?.dry_run || t.inputSchema?.properties?.confirm_cost);
    expect(paid.length).toBeGreaterThan(5);
    for (const t of paid) {
      const text = `${t.description} ${t.inputSchema!.properties!.dry_run?.description ?? ''} ${t.inputSchema!.properties!.confirm_cost?.description ?? ''}`;
      expect(text, t.name).not.toMatch(/limit left|confirm_cost caps|the estimate and|estimate is at most|run only if/i);
      // A dry run that reads today's limit says whether the call fits (a crawl's says pages left instead).
      if (/dry_run: true/.test(t.description) && /today’s limit|daily limit/.test(t.description)) expect(t.description, t.name).toMatch(/fits_today/);
    }
  });
});
