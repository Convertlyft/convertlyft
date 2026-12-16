// [removed when published: a note that named a real site or a private business detail]
//
// The crawl export is one .xlsx with a sheet per question (inlinks, outlinks,
// anchors, images, redirects, findings by page). No spreadsheet library is in
// this repository and none is needed for what we write: an .xlsx is a zip of
// a few XML files, each sheet a list of rows of text and numbers. This file
// writes exactly that and nothing more — inline strings, plain numbers, a bold
// header row, a frozen first row — and reads nothing.
//
// ONE PASS, MANY SHEETS, FLAT MEMORY. The route reads a crawl's rows a page
// at a time, and each row feeds every sheet. A zip is written one entry after
// another, so the sheets cannot stream out side by side; each one is written
// COMPRESSED TO ITS OWN TEMPORARY FILE while the pass runs (256 KB of XML at a
// time, deflated, written and dropped), and the zip streams those files out
// once the pass is done. What this process holds is one batch per sheet,
// [removed when published: a note that named a real site or a private business detail]
// Each batch is its own raw-deflate stream ended with a sync flush, and the
// last ends the entry: concatenated, they are one valid deflate stream (how
// pigz writes in parallel), so nothing here waits on a stream event.
//
// A FULL SHEET CONTINUES. `addSeries` rolls a sheet that reaches Excel's row
// limit into "Name (2)", placed right after it, so nothing is left out.
// `addSheet` keeps a hard cap (and counts what it drops) for callers that want one.
//
// Every sheet has its header row frozen and an auto-filter over its columns.
//
// WHAT A CELL MAY CARRY:
// [removed when published: a note that named a real site or a private business detail]
//     src/data/csv-export.ts neutraliseFormula): a crawled title or anchor is
//     attacker-controlled text, and a file handed to a client must not run it;
//   - only characters XML 1.0 allows — one control character in a crawled
//     title is a workbook Excel refuses to open;
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// and COUNTED, so the route can say what a sheet left out.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import zlib from 'node:zlib';

/** Excel's own limits: characters in a cell, rows under the header row. */
export const MAX_CELL = 32_767;
export const MAX_DATA_ROWS = 1_048_575;

const FORMULA_LEAD = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * The crawler's formula guard, its rule exactly: a cell a spreadsheet would
 * evaluate as a formula gets a leading single quote; a plain number does not
 * (`-5` is a number to a spreadsheet, and quoting it would break the column).
 */
export function neutraliseFormula(s) {
  return FORMULA_LEAD.test(s) && !PLAIN_NUMBER.test(s) ? `'${s}` : s;
}

// What XML 1.0 cannot carry: C0 controls but tab, newline and return; a
// surrogate with no partner; U+FFFE and U+FFFF.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A–Z, AA… for a 0-based column. */
function column(i) {
  let n = i + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** How many uncompressed bytes a sheet gathers before they are deflated and dropped. */
const BATCH_BYTES = 256 * 1024;
const SYNC = { finishFlush: zlib.constants.Z_SYNC_FLUSH };

/** One sheet's XML, deflated as it is written. */
class Sheet {
  constructor(name, header, { widths = [], maxRows = MAX_DATA_ROWS } = {}) {
    this.name = name;
    this.width = header.length;
    this.maxRows = maxRows;
    /** Rows written under the header, rows left out at the limit, cells cut at Excel's limit. */
    this.rows = 0;
    this.dropped = 0;
    this.cutCells = 0;
    this.file = path.join(os.tmpdir(), `cvl-xlsx-${randomUUID()}.part`);
    this.fd = fs.openSync(this.file, 'w');
    this.crc = 0;
    this.size = 0;
    this.compressed = 0;
    this.pending = [];
    this.pendingBytes = 0;
    const cols = widths.length > 0
      ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(w) || 12}" customWidth="1"/>`).join('')}</cols>`
      : '';
    this.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
      + `</sheetView></sheetViews>${cols}<sheetData>`);
    this.line(1, header, 1);
  }

  push(text) {
    this.pending.push(text);
    this.pendingBytes += text.length;
    if (this.pendingBytes >= BATCH_BYTES) this.flush(false);
  }

  flush(last) {
    const buf = Buffer.from(this.pending.join(''), 'utf8');
    this.pending = [];
    this.pendingBytes = 0;
    if (buf.length === 0 && !last) return;
    this.crc = zlib.crc32(buf, this.crc);
    this.size += buf.length;
    const out = zlib.deflateRawSync(buf, last ? undefined : SYNC);
    this.compressed += out.length;
    fs.writeSync(this.fd, out);
  }

  /** The last column's letter: the auto-filter's right edge. */
  get lastColumn() {
    return column(this.width - 1);
  }

  /** The XML of one row. `style` 1 is the bold header. */
  line(r, values, style = 0) {
    let xml = `<row r="${r}">`;
    for (let i = 0; i < Math.min(values.length, this.width); i += 1) {
      const v = values[i];
      const ref = `${column(i)}${r}`;
      const s = style ? ` s="${style}"` : '';
      if (typeof v === 'number') {
        if (Number.isFinite(v)) xml += `<c r="${ref}"${s}><v>${v}</v></c>`;
        continue;
      }
      if (v === null || v === undefined) continue;
      let text = neutraliseFormula(String(v).replace(NOT_XML, ''));
      if (text === '') continue;
      if (text.length > MAX_CELL) {
        // Never split a surrogate pair at the cut.
        text = text.slice(0, MAX_CELL);
        if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
        this.cutCells += 1;
      }
      xml += `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
    }
    this.push(`${xml}</row>`);
  }

  /** One row under the header; false (and counted) once the sheet is full. */
  row(values) {
    if (this.closed) throw new Error(`sheet ${this.name} is already written`);
    if (this.rows >= this.maxRows) {
      this.dropped += 1;
      return false;
    }
    this.rows += 1;
    this.line(this.rows + 1, values);
    return true;
  }

  close() {
    if (this.closed) return;
    this.push(`</sheetData><autoFilter ref="A1:${this.lastColumn}${this.rows + 1}"/></worksheet>`);
    this.flush(true);
    fs.closeSync(this.fd);
    this.closed = true;
  }

  /** Its temporary file, gone. Safe to call twice, and before close. */
  dispose() {
    try { if (!this.closed) fs.closeSync(this.fd); } catch { /* already closed */ }
    this.closed = true;
    fs.rmSync(this.file, { force: true });
  }
}

/** An entry whose bytes are known whole: deflated once. */
function fixedEntry(name, text) {
  const buf = Buffer.from(text, 'utf8');
  const out = zlib.deflateRawSync(buf);
  return { name, crc: zlib.crc32(buf), size: buf.length, compressed: out.length, bytes: out };
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

/** DOS time and date for a zip header: the moment the file is written, UTC. */
function dosStamp(at) {
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2);
  const date = ((Math.max(at.getUTCFullYear(), 1980) - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  return { time, date };
}

/**
 * A workbook. `addSheet(name, header, { widths })` in the order the sheets
 * appear; each sheet's `row([...])` takes strings and numbers (null or '' is
 * an empty cell). `writeTo(sink)` closes every sheet and writes the zip to a
 * response-like sink (`write`, `once('drain')`), waiting whenever it asks to,
 * and resolves to the byte count. `size()` is that count, known before any
 * byte is written, so the route can send Content-Length.
 */
export function createWorkbook({ now = new Date() } = {}) {
  const sheets = [];
  const names = new Set();
  let entries = null;

  function finish() {
    if (entries) return entries;
    for (const s of sheets) s.close();
    const list = sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
    // Each sheet's auto-filter range, named as Excel names it.
    const filters = sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">`
      + `'${escapeXml(s.name.replace(/'/g, "''"))}'!$A$1:$${s.lastColumn}$${s.rows + 1}</definedName>`).join('');
    const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
    const overrides = sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    entries = [
      fixedEntry('[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + `${overrides}</Types>`),
      fixedEntry('_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '</Relationships>'),
      fixedEntry('xl/workbook.xml', `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" `
        + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list}</sheets>`
        + `<definedNames>${filters}</definedNames></workbook>`),
      fixedEntry('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `${rels}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
        + '</Relationships>'),
      fixedEntry('xl/styles.xml', STYLES),
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, crc: s.crc, size: s.size, compressed: s.compressed, file: s.file })),
    ];
    // No zip64 here: a sheet is capped at Excel's row limit long before 4 GB.
    for (const e of entries) {
      if (e.size > 0xFFFFFFFF || e.compressed > 0xFFFFFFFF) throw new Error(`${e.name} is larger than a zip without zip64 holds`);
    }
    return entries;
  }

  function headers() {
    const { time, date } = dosStamp(now);
    let offset = 0;
    const locals = [];
    const centrals = [];
    for (const e of finish()) {
      const name = Buffer.from(e.name, 'utf8');
      const local = Buffer.alloc(30 + name.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(8, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(e.crc >>> 0, 14);
      local.writeUInt32LE(e.compressed, 18);
      local.writeUInt32LE(e.size, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);
      name.copy(local, 30);
      const central = Buffer.alloc(46 + name.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0800, 8);
      central.writeUInt16LE(8, 10);
      central.writeUInt16LE(time, 12);
      central.writeUInt16LE(date, 14);
      central.writeUInt32LE(e.crc >>> 0, 16);
      central.writeUInt32LE(e.compressed, 20);
      central.writeUInt32LE(e.size, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      name.copy(central, 46);
      locals.push(local);
      centrals.push(central);
      offset += local.length + e.compressed;
    }
    const cdSize = centrals.reduce((n, c) => n + c.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(offset, 16);
    return { locals, centrals, end, total: offset + cdSize + end.length };
  }

  return {
    addSheet(name, header, opts) {
      if (entries) throw new Error('the workbook is already written');
      if (typeof name !== 'string' || name.length === 0 || name.length > 31 || /[[\]:*?/\\]/.test(name)) {
        throw new Error(`"${name}" is not a sheet name a spreadsheet accepts`);
      }
      if (names.has(name.toLowerCase())) throw new Error(`two sheets are named "${name}"`);
      names.add(name.toLowerCase());
      const sheet = new Sheet(name, header, opts);
      sheets.push(sheet);
      return sheet;
    },

    /**
     * A sheet that never drops a row: at its limit it continues in "Name (2)",
     * "Name (3)" …, each placed right after the one before. `rows` is the total.
     */
    addSeries(name, header, opts = {}) {
      const book = this;
      const parts = [book.addSheet(name, header, opts)];
      return {
        name,
        get rows() { return parts.reduce((n, p) => n + p.rows, 0); },
        get cutCells() { return parts.reduce((n, p) => n + p.cutCells, 0); },
        get sheets() { return parts.map((p) => p.name); },
        dropped: 0,
        row(values) {
          let last = parts[parts.length - 1];
          if (last.rows >= last.maxRows) {
            const next = new Sheet(`${name} (${parts.length + 1})`.slice(0, 31), header, opts);
            sheets.splice(sheets.indexOf(last) + 1, 0, next);
            names.add(next.name.toLowerCase());
            parts.push(next);
            last = next;
          }
          return last.row(values);
        },
      };
    },

    /** Every temporary file, removed: after a write, or when the request is abandoned. */
    dispose() {
      for (const s of sheets) s.dispose();
    },

    size() {
      return headers().total;
    },

    async writeTo(sink) {
      const { locals, centrals, end, total } = headers();
      const send = async (buf) => {
        if (buf.length === 0) return;
        if (sink.write(buf) === false) await new Promise((resolve) => sink.once('drain', resolve));
      };
      try {
        for (const [i, e] of entries.entries()) {
          await send(locals[i]);
          if (e.bytes) { await send(e.bytes); continue; }
          // A sheet streams from its file, one megabyte at a time.
          const fd = fs.openSync(e.file, 'r');
          try {
            for (;;) {
              const buf = Buffer.allocUnsafe(1024 * 1024);
              const n = fs.readSync(fd, buf, 0, buf.length, null);
              if (n === 0) break;
              await send(buf.subarray(0, n));
            }
          } finally {
            fs.closeSync(fd);
          }
        }
        for (const c of centrals) await send(c);
        await send(end);
        return total;
      } finally {
        for (const s of sheets) s.dispose();
      }
    },
  };
}
