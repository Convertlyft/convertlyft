// Where wb talks, and the port a check may start its own workbench on. On the ops box port 3000 is the LIVE
// workbench (cvl-workbench.service), so anything that is not the live terminal names its target (CVL-994, 30 Nov:
// a wrong variable name sent two dev reads to the live service).

/** wb's workbench: WB_URL, then WB_PORT, then PORT, then the live default 3000. */
export function wbTarget(env = process.env) {
  if (env.WB_URL) {
    let u;
    try { u = new URL(env.WB_URL); } catch { u = null; }
    if (!u || !/^https?:$/.test(u.protocol)) throw new Error(`WB_URL must be an http address, e.g. http://127.0.0.1:3300 (it is "${env.WB_URL}").`);
    return u.origin;
  }
  for (const name of ['WB_PORT', 'PORT']) {
    if (!env[name]) continue;
    const p = Number(env[name]);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`${name} must be a port number (it is "${env[name]}").`);
    return `http://127.0.0.1:${p}`;
  }
  return 'http://127.0.0.1:3000';
}

/** A check's own port: the variable or the default, never 3000 (the live workbench) unless --live-screen is passed. */
export function sparePort(value, fallback, argv = process.argv) {
  const p = Number(value) || fallback;
  if (p === 3000 && !argv.includes('--live-screen')) throw new Error('Port 3000 is the live workbench; a check runs on a spare port. Pass --live-screen only to mean the live screen.');
  return p;
}
