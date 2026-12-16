/*! convertlyft session recorder. Includes clarity-js 0.8.71, Copyright (c) Microsoft Corporation, MIT License; modified by Convertlyft. Full notice: packages/tracker/THIRD-PARTY-NOTICES.md */
// E1: the /rec.js bundle entry. Plain JS on purpose: the vendored recorder
// keeps its upstream (non-strict) compiler settings and is type-checked with
// vendor/clarity-js/tsconfig.json, not with this package's strict config.
import '../vendor/clarity-js/src/global';
import './rec';
