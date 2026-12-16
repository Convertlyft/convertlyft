// CVL-562 / CVL-730: the click names live in packages/db/src/element-name-sql.mjs, the one source both doors read (the
// rooms here, the MCP's click tools through behavior.ts). Re-exported so every room's import stays as it was.
export { CLICK_NAME_WORDS, elementMarkupNameSql, elementNameSql, elementTextSql } from '../../packages/db/src/element-name-sql.mjs';
