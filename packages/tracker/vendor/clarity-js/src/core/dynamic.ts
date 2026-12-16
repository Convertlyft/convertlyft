// Modified by Convertlyft (E1, SPEED-SCALE-BUILD): upstream loaded a script URL the server named in
// an upload response ("MODULE"). Our fork never loads code it was told to load.
export function start(): void {}
export function stop(): void {}
export function register(_stopCallback: () => void): void {}
export function event(_signal: string): void {}
