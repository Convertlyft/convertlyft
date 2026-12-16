import * as React from 'react';
import { DEFAULT_ZONE, safeZone } from './lib/time';

// The timezone filter every admin screen reads (R19: UTC by default, any zone
// on request). Remembered per browser; blocked storage just means UTC.
const KEY = 'cvl-admin-zone';
const ZoneContext = React.createContext({ zone: DEFAULT_ZONE, setZone: () => {} });

function stored() {
  try {
    return safeZone(window.localStorage.getItem(KEY) || DEFAULT_ZONE);
  } catch {
    return DEFAULT_ZONE;
  }
}

export function ZoneProvider({ children }) {
  const [zone, setZoneState] = React.useState(stored);
  const setZone = React.useCallback((next) => {
    const z = safeZone(next);
    setZoneState(z);
    try {
      window.localStorage.setItem(KEY, z);
    } catch {
      // Not remembered; UTC next time.
    }
  }, []);
  const value = React.useMemo(() => ({ zone, setZone }), [zone, setZone]);
  return <ZoneContext.Provider value={value}>{children}</ZoneContext.Provider>;
}

export const useZone = () => React.useContext(ZoneContext);
