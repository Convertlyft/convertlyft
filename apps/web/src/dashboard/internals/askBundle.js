// C5 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.5): EVERYTHING ASK NEEDS
// UP FRONT, IN ONE CHUNK. Imported only through askLoader.js, and only by a
// build with Ask on (askSwitch.js); production has Ask off, so a signed-in load
// never fetches @assistant-ui.
export { AssistantRuntimeProvider } from '@assistant-ui/react';
export { default as useAskRuntime } from './askRuntime';
// CVL-661 Ask S10: the pane on every page (and its phone chip). In this chunk, so it is built before the first press.
export { default as AskPane } from '../components/ask/AskPane';
