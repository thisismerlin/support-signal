// Support Signal engine. Pure functions, no dependencies; runs in the browser and in Node.
// Everything it judges comes from the rules object (compiled from rules/rules.yaml),
// its version number included: the engine has none of its own.

// ---------- CSV ----------
// Which character separates the fields. Excel saves "CSV" with semicolons wherever the
// comma is the decimal mark, which is most of Europe, and some systems export tabs. A
// comma-only reader took such a file as one wide column and reported that the required
// columns were missing, which named the wrong fault. Decided from the header line
// alone, counting only outside quotes; a tie or no separator at all stays a comma.
// Excel's own "sep=;" first line is honoured and skipped.
const DELIMITERS = [",", ";", "\t"];
export function detectDelimiter(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  // Seven characters, not six: Excel on Windows ends the line with CR LF, and a
  // six-character window cut the LF off, so the hint was missed on exactly the files
  // that carry one and "sep=" was read as the header.
  const hint = text.slice(i, i + 7).match(/^sep=(.)\r?\n/i);
  if (hint) return { delimiter: hint[1], skip: i + hint[0].length };
  const counts = Object.fromEntries(DELIMITERS.map((d) => [d, 0]));
  let q = false;
  for (let k = i; k < text.length; k++) {
    const ch = text[k];
    if (ch === '"') q = !q;
    else if (!q && (ch === "\n" || ch === "\r")) break;
    else if (!q && ch in counts) counts[ch]++;
  }
  let best = ",";
  for (const d of DELIMITERS) if (counts[d] > counts[best]) best = d;
  return { delimiter: best, skip: i };
}

export function parseCSV(text) {
  const rows = [];
  const { delimiter, skip } = detectDelimiter(text);
  let row = [], field = "", i = skip, q = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return { headers: [], records: [], delimiter };
  const headers = rows[0].map((h) => h.trim());
  const records = rows.slice(1).map((r) => Object.fromEntries(headers.map((h, k) => [h, r[k] ?? ""])));
  return { headers, records, delimiter };
}

// ---------- JSON ----------
// Most AI agent vendors hand their conversations over as JSON from an API, not as a
// spreadsheet: a list of records, each with its fields nested inside one another. The
// page took CSV only, so those exports could not be opened at all. This turns one
// into the same {headers, records} table a CSV gives, and nothing downstream knows
// the difference.
//
//   nested object   -> one column per leaf, named by its path: ai_agent.resolution_state
//   list of values  -> one cell, joined with "; "
//   list of objects -> <path>.count, plus the first one's fields as <path>.0.<field>.
//                      A conversation usually has one customer, and the first is the
//                      one a join needs; the count says when there were more.
//   text holding JSON -> opened and flattened like any other object. One vendor ships
//                      its session data, satisfaction score included, as a string.
//
// A file of one JSON object per line (JSONL) reads the same way. Where the list sits
// inside a wrapper ({"data": [...]}) the longest list of objects is taken and named in
// `json_path`, so the reader can see which one was read.
const JSON_MAX_DEPTH = 6;
function flattenInto(out, value, path, depth) {
  if (value === null || value === undefined) { if (path) out[path] = ""; return; }
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) { out[path] = value.filter((v) => v != null).join("; "); return; }
    out[`${path}.count`] = String(value.length);
    const first = value.find((v) => v && typeof v === "object");
    if (first && depth < JSON_MAX_DEPTH) flattenInto(out, first, `${path}.0`, depth + 1);
    return;
  }
  if (typeof value === "object") {
    if (depth >= JSON_MAX_DEPTH) { out[path] = ""; return; }
    for (const [k, v] of Object.entries(value)) flattenInto(out, v, path ? `${path}.${k}` : k, depth + 1);
    return;
  }
  if (typeof value === "string") {
    const t = value.trim();
    if (t.length > 1 && t[0] === "{" && t[t.length - 1] === "}" && depth < JSON_MAX_DEPTH) {
      try { const inner = JSON.parse(t); if (inner && typeof inner === "object" && !Array.isArray(inner)) { flattenInto(out, inner, path, depth + 1); return; } } catch { /* ordinary text that happens to start with a brace */ }
    }
    out[path] = value;
    return;
  }
  out[path] = String(value);
}

// The list of records inside whatever was parsed, and where it was found.
function recordsIn(value) {
  if (Array.isArray(value)) return { rows: value, path: null };
  if (!value || typeof value !== "object") return { rows: [], path: null };
  let best = null;
  const walk = (obj, path, depth) => {
    for (const [k, v] of Object.entries(obj)) {
      const here = path ? `${path}.${k}` : k;
      if (Array.isArray(v) && v.some((x) => x && typeof x === "object" && !Array.isArray(x))) {
        if (!best || v.length > best.rows.length) best = { rows: v, path: here };
      } else if (v && typeof v === "object" && !Array.isArray(v) && depth < 2) walk(v, here, depth + 1);
    }
  };
  walk(value, "", 0);
  return best || { rows: [value], path: null };   // a single record on its own
}

export function parseJSONTable(text) {
  const src = String(text ?? "").replace(/^\ufeff/, "").trim();
  let value, format = "json";
  try { value = JSON.parse(src); }
  catch (whole) {
    // Not one document. One object per line is the other shape these exports take.
    const lines = src.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    try { value = lines.map((l) => JSON.parse(l)); format = "jsonl"; }
    catch { return { headers: [], records: [], format: "json", error: `This looks like JSON but could not be read: ${whole.message}` }; }
  }
  const { rows, path } = recordsIn(value);
  const flat = rows.filter((r) => r && typeof r === "object" && !Array.isArray(r)).map((r) => { const o = {}; flattenInto(o, r, "", 0); return o; });
  const headers = [];
  const seen = new Set();
  for (const r of flat) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); headers.push(k); }
  // Every record carries every column, as a CSV row would: a field one record lacks is
  // an empty cell, not a missing key the checks would have to guard against.
  const records = flat.map((r) => Object.fromEntries(headers.map((h) => [h, r[h] ?? ""])));
  return { headers, records, format, ...(path ? { json_path: path } : {}) };
}

// What a file is, from its first bytes, before anything tries to read it as text. A
// spreadsheet picked by mistake was read as UTF-8 and its ZIP bytes became a row of
// garbage headers that the page then offered to map. A file the page can't read is
// named, with what to do instead. UTF-16 is how Excel saves "Unicode text", and was
// read as UTF-8 with a NUL between every letter.
const SPREADSHEET = "Save it from your spreadsheet app as CSV (comma or tab delimited), then choose that file.";
export function sniffBytes(bytes) {
  const b = bytes || new Uint8Array(0);
  const at = (i) => b[i];
  if (at(0) === 0xff && at(1) === 0xfe) return { kind: "text", encoding: "utf-16le" };
  if (at(0) === 0xfe && at(1) === 0xff) return { kind: "text", encoding: "utf-16be" };
  if (at(0) === 0x50 && at(1) === 0x4b && at(2) === 0x03 && at(3) === 0x04)
    return { kind: "xlsx", error: `This looks like an Excel workbook (.xlsx), which this page can't read. ${SPREADSHEET}` };
  if (at(0) === 0xd0 && at(1) === 0xcf && at(2) === 0x11 && at(3) === 0xe0)
    return { kind: "xls", error: `This looks like an older Excel workbook (.xls), which this page can't read. ${SPREADSHEET}` };
  if (at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46)
    return { kind: "pdf", error: "This looks like a PDF, which this page can't read. Export the cases from your helpdesk as CSV or JSON instead." };
  // A NUL in the first few kilobytes, with no UTF-16 mark: not a text export.
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++) if (b[i] === 0)
    return { kind: "binary", error: "This file isn't text, so it can't be read as a CSV or JSON export. Export the cases from your helpdesk as CSV or JSON instead." };
  return { kind: "text", encoding: "utf-8" };
}

// One door for an uploaded file, whatever it is. JSON is told by its first character;
// anything else is a delimited file.
export function parseTable(text) {
  const first = String(text ?? "").replace(/^\ufeff/, "").trimStart()[0];
  if (first === "[" || first === "{") return parseJSONTable(text);
  return { ...parseCSV(text), format: "csv" };
}

// Largest and smallest of a list, by loop. Math.max(...xs) passes every value as an
// argument, and past roughly 100,000 values (a year of comment-level rows) the browser
// throws RangeError and the report never appears. Empty gives -Infinity / Infinity,
// the same as the spread did.
export function maxOf(xs) { let m = -Infinity; for (const x of xs) if (x > m) m = x; return m; }
export function minOf(xs) { let m = Infinity; for (const x of xs) if (x < m) m = x; return m; }

// One survey answer, read as a number or as a word, never one turned into the other.
// "Good" read with Number() was NaN and dropped, so a column of word ratings counted
// as "no responses" and never fired the low-CSAT flag. Returns null for a blank, a
// survey sent and not answered, or a word on no list.
export function csatValue(v, rules) {
  if (v === undefined || v === null) return null;
  const t = String(v).trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return null;
  const n = Number(t);
  if (Number.isFinite(n)) return n >= 1 ? { num: n } : null;
  const ct = (rules && rules.csat_text) || {};
  const first = t.split(/[^\p{L}]+/u)[0];
  if ((ct.no_response || []).includes(t)) return null;
  for (const k of ["good", "bad"]) if ((ct[k] || []).includes(t) || (ct[k] || []).includes(first)) return { text: k };
  return null;
}
// What a set of cases says about satisfaction, for the handoff rows. Numbers average,
// words give a share rated good, and a mix of the two is said to be one, not combined.
export function csatSummary(cases, rules, minN) {
  const vals = cases.map((c) => csatValue(c.csat_score, rules)).filter(Boolean);
  const nums = vals.filter((x) => x.num != null), words = vals.filter((x) => x.text);
  if (!vals.length) return "CSAT: no responses";
  if (nums.length && words.length) return `CSAT: ${vals.length.toLocaleString()} responses mix numbers and words, so they aren't combined`;
  if (vals.length < minN) return `CSAT: too few responses to ${words.length ? "judge" : "average"} (${vals.length.toLocaleString()})`;
  if (words.length) {
    const good = words.filter((x) => x.text === "good").length;
    return `${((good / words.length) * 100).toFixed(1)}% rated good from ${words.length.toLocaleString()} responses`;
  }
  return `CSAT ${(nums.reduce((p, q) => p + q.num, 0) / nums.length).toFixed(2)} from ${nums.length.toLocaleString()} responses`;
}
// A survey sent and not answered. Any other value is a response, even on a scale the
// lists don't know, so coverage is not cut by a word nobody listed.
export const csatUnanswered = (v, rules) => (((rules && rules.csat_text) || {}).no_response || [])
  .includes(String(v ?? "").trim().toLowerCase().replace(/\s+/g, " "));
// Low is 1 or 2 on a number scale, or rated bad.
export const csatLow = (v, rules) => { const x = csatValue(v, rules); return !!x && (x.text === "bad" || (x.num != null && x.num <= 2)); };

// ---------- column mapping ----------
// Real exports don't use our names. Matching is three steps: normalise a header into
// a small set of plausible forms, score every field/header pair, then assign the best
// scores first so one column can never serve two fields.

const norm = (s) => String(s).toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();

// Leading words that describe the column's type rather than its meaning. Stripped only
// as an *extra* candidate, never in place of the full form, so "date closed" can still
// match closed_at by its full name.
const LEAD_NOISE = ["date time", "datetime", "date", "time", "ticket", "case", "custom field", "field"];

// "CreatedDate" -> "Created Date"; "CSATScore" -> "CSAT Score"; "caseId" -> "case Id".
// The first branch keeps acronyms whole by splitting only before the last capital of a run.
const splitCamel = (s) => String(s)
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .replace(/([a-z\d])([A-Z])/g, "$1 $2");

// Every form of a header worth matching on. Order is irrelevant; membership is what counts.
export function headerVariants(raw) {
  let s = String(raw ?? "").replace(/^﻿/, "").trim();
  s = s.replace(/__c$/i, "");            // Salesforce custom field suffix
  s = s.replace(/^[A-Za-z0-9]+__(?=[A-Za-z])/, ""); // Salesforce namespace prefix
  const base = norm(splitCamel(s).replace(/[\/.:#()\[\]{}|,;*"'`~!?+=<>%$@^&]+/g, " "));
  const out = new Set();
  if (base) out.add(base);
  // Drop a type-ish leading word: "date time opened" -> "opened".
  for (const lead of LEAD_NOISE) {
    if (base.startsWith(lead + " ")) {
      const rest = base.slice(lead.length + 1).trim();
      if (rest) out.add(rest);
    }
  }
  // Drop a trailing unit or qualifier: "customer wait mins" -> "customer wait".
  const tail = base.replace(/\s+(mins?|minutes?|hrs?|hours?|days?|secs?|seconds?|utc|gmt|local|id)$/,"").trim();
  if (tail && tail !== base) out.add(tail);
  return [...out];
}

const tokens = (s) => s.split(" ").filter(Boolean);
const dice = (a, b) => {
  const A = new Set(a), B = new Set(b);
  let hit = 0;
  for (const t of A) if (B.has(t)) hit++;
  return (2 * hit) / (A.size + B.size);
};

// How well one candidate name fits one header variant. 0 means no relationship.
function scorePair(cand, variant) {
  if (!cand || !variant) return 0;
  if (cand === variant) return 100;
  const c = tokens(cand), v = tokens(variant);
  const cs = new Set(c), vs = new Set(v);
  if (cs.size === vs.size && [...cs].every((t) => vs.has(t))) return 80;   // same words, any order
  const sub = [...cs].every((t) => vs.has(t)) || [...vs].every((t) => cs.has(t));
  if (sub) return 68;                                                       // one contains the other
  const d = dice(c, v);
  return d >= 0.5 ? Math.round(40 + d * 25) : 0;                            // partial overlap
}

const NAME_FLOOR = 45;       // below this, a name match is a coincidence, not a match
const TRUSTED_NAME = 80;     // exact (100) or the same words in another order (80)
const inScope = (f, scope) => { const s = f.file || "case"; return s === scope || s === "both"; };

// The full result: the map, plus how each field was matched and how strongly, and
// anything that was offered a field and refused it.
export function mapColumns({ headers, rules, scope = "case", records = null }) {
  const fields = Object.entries(rules.fields).filter(([, f]) => inScope(f, scope));
  const order = Object.fromEntries(fields.map(([k], i) => [k, i]));
  const hv = new Map(headers.map((h) => [h, headerVariants(h)]));

  // In a one-row-per-comment export, a column whose values change between rows of one
  // case is not a case-level column, whatever its name says. Mapping it to one anyway
  // is how a comment column ends up filed as `follow_up_of`: the collapse then has to
  // pick one value per case and report the rest as a conflict, for a column that never
  // belonged to the case. Needs the values, like shape inference does, so autoMap()
  // below can't do it.
  const varying = records && records.length ? varyingWithinCase({ headers, records, rules, scope }) : null;

  // One profile per column, shared by the name gate below and by inference. Built
  // once: profiling 300 values a column twice is the same answer at twice the cost.
  const profiles = new Map();
  if (records && records.length) for (const h of headers) {
    const p = profileColumn(records, h);
    if (p) profiles.set(h, p);
  }

  // Score every pair once.
  const pairs = [];
  for (const [key, f] of fields) {
    const cands = [key.replace(/_/g, " "), ...(f.synonyms || [])].flatMap((c) => headerVariants(c));
    for (const h of headers) {
      let best = 0;
      for (const c of cands) for (const v of hv.get(h)) {
        const sc = scorePair(c, v);
        if (sc > best) best = sc;
      }
      // `name_only`: a field where a near miss does more harm than a gap. See contact_id.
      if (best >= (f.name_only ? TRUSTED_NAME : NAME_FLOOR)) pairs.push({ key, header: h, score: best });
    }
  }
  // Best first, then stable by field order and header order, so the result never
  // depends on object iteration luck.
  pairs.sort((a, b) => b.score - a.score || order[a.key] - order[b.key]
    || headers.indexOf(a.header) - headers.indexOf(b.header));

  const map = {}, confidence = {}, scores = {}, refused = {};
  const usedHeader = new Set();
  for (const p of pairs) {
    if (map[p.key] || usedHeader.has(p.header)) continue;   // one field, one column, each way
    // A case-level field will not take a column that changes within a case. The header
    // is left free, so a comment field can still win it by name; if none does, the
    // column stays unmapped and the refusal is reported rather than passed over.
    if (varying && varying.has(p.header) && isCaseLevelField(rules.fields[p.key], p.key)) {
      if (!refused[p.key]) refused[p.key] = { header: p.header, reason: "varies_within_case" };
      continue;
    }
    // Below an exact or same-words match, a comment field's name match is a partial
    // word overlap, which is a guess wearing a match's confidence: "CommentCreatedDate"
    // overlaps comment_id's own name, so a column of dates was filed as an ID and the
    // comment timestamp went unmapped. A loose match whose values contradict the
    // field's shape is refused and the column left for a field that fits.
    if (p.score < TRUSTED_NAME && isCommentField(rules.fields[p.key])
        && contradictsShape(rules.fields[p.key].shape, profiles.get(p.header))) {
      if (!refused[p.key]) refused[p.key] = { header: p.header, reason: "shape_mismatch" };
      continue;
    }
    map[p.key] = p.header; usedHeader.add(p.header);
    confidence[p.key] = "name"; scores[p.key] = p.score;
  }

  // Anything still unmatched may be inferable from what the column contains.
  if (records && records.length) {
    const guessed = inferFromValues({ fields, headers, records, map, usedHeader, varying, rules, profiles });
    for (const [key, header] of Object.entries(guessed)) {
      map[key] = header; usedHeader.add(header);
      confidence[key] = "guess"; scores[key] = null;
    }
  }
  // A refusal explains a gap, so it only stands while there is a gap to explain: the
  // field is still unmapped *and* so is the column it turned down. Checked after
  // inference rather than before it, or a field the guess pass went on to fill is
  // reported as refused and mapped at once, and a column that found the comment field
  // it belonged to is still described as one to go and map by hand.
  for (const k of Object.keys(refused)) {
    if (map[k] || usedHeader.has(refused[k].header)) delete refused[k];
  }
  return { map, confidence, scores, refused, shape: varying ? varying.shape : null };
}

// Case-level means: not a comment field, and not the case ID itself. The ID is the key
// the rows are grouped by, so it cannot be judged on whether it varies within a group.
const isCaseLevelField = (f, key) => key !== "case_id" && (f.level || "case") !== "comment";

// Which headers change between rows of the same case, and whether this export is one
// row per comment at all. Blanks are ignored: a repeated case field blanked on all but
// the first row is how plenty of exports look, and the collapser treats the first real
// value as the answer rather than as a disagreement.
function varyingWithinCase({ headers, records, rules, scope }) {
  // The case ID has to be found before anything can be grouped. Name match only, and
  // in this scope, which is the same way the main pass would find it.
  const idField = rules.fields.case_id;
  if (!idField || !inScope(idField, scope)) return null;
  const cands = ["case id", ...(idField.synonyms || [])].flatMap((c) => headerVariants(c));
  let idHeader = null, bestScore = 0;
  for (const h of headers) {
    for (const c of cands) for (const v of headerVariants(h)) {
      const sc = scorePair(c, v);
      if (sc > bestScore && sc >= NAME_FLOOR) { bestScore = sc; idHeader = h; }
    }
  }
  if (!idHeader) return null;

  const groups = new Map();
  for (const r of records) {
    const id = String(r[idHeader] ?? "").trim();
    if (!id) continue;                                      // nothing to group it by
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  const multi = [...groups.values()].filter((rows) => rows.length > 1);
  if (!multi.length) return null;                           // one row per case: nothing to judge

  // Identical copies are not a comment export. Judge only cases with distinct rows, or
  // a file that merely repeats a row would make every column look case-level anyway.
  const cols = headers;
  const distinctRows = (rows) => new Set(rows.map((r) => JSON.stringify(cols.map((h) => String(r[h] ?? ""))))).size;
  const spans = multi.filter((rows) => distinctRows(rows) > 1);
  if (!spans.length) return null;

  const out = new Set();
  out.shape = "one_row_per_comment";
  for (const h of headers) {
    if (h === idHeader) continue;
    for (const rows of spans) {
      const vals = new Set();
      for (const r of rows) { const v = String(r[h] ?? "").trim(); if (v) vals.add(v); }
      if (vals.size > 1) { out.add(h); break; }
    }
  }
  return out;
}

// When no name matches, the values sometimes give a field away: a column of parseable
// dates, of near-unique short tokens, of a dozen repeating labels, of long prose. A
// guess is only ever offered for a field whose `shape` it fits, it is always marked a
// guess, and an ambiguous column is left alone — a visible gap beats a quiet mistake.
const SAMPLE = 300;

// Inference runs before any column's date order is known, so it asks whether either
// order would read the value. parseDate no longer ends in Date.parse, so "CASE-42" and
// "ACC-0637" are rejected by the patterns themselves rather than by a second guard.
const isDateLike = (v) => looksLikeDate(v);

function profileColumn(records, header) {
  const vals = [];
  for (const r of records) {
    if (vals.length >= SAMPLE) break;
    const v = String(r[header] ?? "").trim();
    if (v) vals.push(v);
  }
  if (vals.length < 5) return null;                       // too thin to judge
  const distinct = new Set(vals).size;
  const dates = vals.filter(isDateLike).length / vals.length;
  const numeric = vals.filter((v) => v !== "" && Number.isFinite(Number(v))).length / vals.length;
  const avgLen = vals.reduce((a, v) => a + v.length, 0) / vals.length;
  const avgWords = vals.reduce((a, v) => a + v.split(/\s+/).length, 0) / vals.length;
  return { n: vals.length, distinct, unique: distinct / vals.length, dates, numeric, avgLen, avgWords,
    boolish: vals.every((v) => /^(y|n|yes|no|true|false|0|1|t|f)$/i.test(v)) };
}

function fitsShape(shape, p) {
  switch (shape) {
    case "date":     return p.dates >= 0.8;
    case "id":       return p.unique >= 0.95 && p.avgWords < 2 && p.avgLen <= 40 && p.dates < 0.5;
    case "flag":     return p.boolish;
    case "number":   return p.numeric >= 0.9 && p.dates < 0.5;
    case "category": return p.distinct <= 25 && p.unique <= 0.25 && p.avgWords <= 4 && p.dates < 0.5 && !p.boolish;
    case "text":     return p.avgWords >= 5 && p.unique > 0.25;
    default:         return false;
  }
}

// What a column's values rule *out*. Stated as a contradiction rather than as a
// required fit on purpose: a comment author column holding hundreds of agent IDs
// fails the `category` test without being the wrong column, and refusing it would
// lose a column we could have read. Only a positive clash counts.
function contradictsShape(shape, p) {
  if (!p) return false;                                   // too thin to profile: no evidence
  const prose = p.avgWords >= 5;
  switch (shape) {
    case "text":     return p.boolish || p.dates >= 0.8 || p.numeric >= 0.9;
    case "id":       return p.boolish || p.dates >= 0.8 || prose;
    case "date":     return p.boolish || prose;
    case "flag":     return p.dates >= 0.8 || prose;
    case "category": return p.dates >= 0.8 || prose;
    case "number":   return p.boolish || p.dates >= 0.8 || prose;
    default:         return false;
  }
}

// A field that declares `guess_requires_word` may only be *guessed* onto a column
// whose name carries one of those words. Shape cannot separate two flag fields of
// opposite polarity: both fit, so the winner was whichever was declared first, and
// reading `comment_private` where `comment_public` was meant inverts every "latest
// public comment" without saying anything. A name match needs no such guard, because
// the header has already said which one it is.
const guessWordOk = (f, header) => {
  if (!f.guess_requires_word) return true;
  const words = new Set(headerVariants(header).flatMap((v) => v.split(" ")));
  return f.guess_requires_word.some((w) => words.has(w));
};

function inferFromValues({ fields, headers, records, map, usedHeader, varying, rules, profiles }) {
  const open = headers.filter((h) => !usedHeader.has(h));
  if (!open.length) return {};
  const fit = new Map();
  for (const h of open) { const p = profiles.get(h); if (p) fit.set(h, p); }

  const guessed = {};
  const taken = new Set();
  for (const [key, f] of fields) {
    if (map[key] || !f.shape || f.name_only) continue;
    const fits = [...fit].filter(([h, p]) => {
      if (taken.has(h)) return false;
      // The same rule the name pass applies, applied here too. Without it a column
      // refused for a case-level field by name is handed straight back to it by
      // shape: a varying free-text column is refused for follow_up_of and then
      // guessed as the subject, which is how the comment body went unread.
      if (varying && varying.has(h) && isCaseLevelField(f, key)) return false;
      if (!guessWordOk(f, h)) return false;
      return fitsShape(f.shape, p);
    }).map(([h]) => h);
    // Exactly one candidate or none. Two columns that both look like dates give us no
    // way to tell created from closed, and picking one would be a coin toss.
    if (fits.length === 1) { guessed[key] = fits[0]; taken.add(fits[0]); }
  }
  return guessed;
}

// Backwards compatible: the plain {field: header} map the engine and the page use.
export function autoMap(headers, rules, scope = "case") {
  return mapColumns({ headers, rules, scope }).map;
}

// ---------- helpers ----------
// A calendar date, or nothing. Date.UTC rolls a bad field into the next year rather
// than refusing it -- Date.UTC(2026, 24, 3) is January 2028 -- so every field is
// checked against the real calendar first and an impossible date returns null.
const DAYS_IN = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
  31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
const utc = (y, mo, d, h = 0, mi = 0, se = 0) => {
  if (!(y >= 1000 && y <= 9999) || !(mo >= 1 && mo <= 12)) return null;
  if (!(d >= 1 && d <= DAYS_IN(y, mo))) return null;
  if (!(h <= 23 && mi <= 59 && se <= 59)) return null;
  return Date.UTC(y, mo - 1, d, h, mi, se);
};

// Three numbers and a separator, with no year to anchor them: 03/12/2026 is the third
// of December or the twelfth of March, and nothing in the value says which. The order
// is decided once per column by dateOrderOf() below and passed in here. Without one
// this returns null rather than guessing, because a default here is a guess with the
// authority of a parsed date -- which is how a US export was read with its days and
// months swapped and nothing reported it.
//
// One pattern for all three separators, with the pair required to match, so 12/03/2026,
// 12.03.2026 and 12-03-2026 are the same date read the same way. They were not: the
// slash form took a day-first branch, the dotted form fell through to Date.parse and
// came out month-first, and a dotted European date above the 12th parsed to null.
// The clock part, shared by both date patterns: hours, minutes, optional seconds, and
// an optional AM or PM. Without the meridiem "2:05 PM" was read as 02:05, and "12:05 AM"
// as 12:05 -- midnight reported as midday, twelve hours out, on every row.
//
// Then the zone. An export out of an API usually says which zone its clock is in --
// "Z", "+00:00", "-0500" -- and the offset was ignored, so 10:00+05:30 and 10:00Z read
// as the same moment. Against a file written in local time, every gap between the two
// was out by the difference, and a 60-minute window stops meaning anything. Fractions
// of a second are allowed and dropped. Five groups: hour, minute, second, AM/PM, zone.
const TIME = "(?:[ T,]\\s*(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*([AaPp][Mm])?\\s*(Z|UTC|GMT|[+-]\\d{2}(?::?\\d{2})?)?(?![\\d:]))?";
// A zone as milliseconds east of UTC, or null when the value names none. Null and
// zero are different answers: one is "written in UTC", the other "didn't say".
function zoneOffsetMs(z) {
  if (!z) return null;
  if (/^(z|utc|gmt)$/i.test(z)) return 0;
  const m = z.match(/^([+-])(\d{2}):?(\d{2})?$/);
  if (!m || +m[2] > 14 || +(m[3] || 0) > 59) return null;
  return (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) * MINUTE_MS;
}
const MINUTE_MS = 60000;
const shift = (t, z) => { if (t == null) return null; const off = zoneOffsetMs(z); return off == null ? t : t - off; };
const ISO_FORM = new RegExp("^(\\d{4})-(\\d{1,2})-(\\d{1,2})" + TIME);
// The year may be two digits: "25/03/26" is a real export's idea of a date. Which
// century it means is a convention, not a fact, so the convention is declared in
// rules.yaml and stated in what was read rather than assumed here.
const NUM_FORM = new RegExp("^(\\d{1,2})([\\/.\\-])(\\d{1,2})\\2(\\d{4}|\\d{2})(?!\\d)" + TIME);

// 12 AM is midnight and 12 PM is midday; every other hour takes 12 added or nothing.
// Returned as null when the pair is impossible, so "13 PM" is refused rather than
// quietly becoming 25:00.
function hour24(h, mer) {
  if (!mer) return h <= 23 ? h : null;
  if (!(h >= 1 && h <= 12)) return null;
  const pm = /p/i.test(mer);
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

// 00-69 are this century, 70-99 the last. A fixed pivot, not a window around today:
// a sliding rule would read the same file differently next year, and the built page is
// required to be a fixed point of its own build.
const DEFAULT_PIVOT = 70;
let yearPivot = DEFAULT_PIVOT;
export function setTwoDigitYearPivot(p) { yearPivot = Number.isInteger(p) ? p : DEFAULT_PIVOT; }
export function twoDigitYearPivot() { return yearPivot; }
const fullYear = (raw) => {
  const y = +raw;
  if (String(raw).length === 4) return y;
  return y < yearPivot ? 2000 + y : 1900 + y;
};
// Each takes the same clock part as the numeric forms. It took none, so "Mar 1, 2026
// 10:00 AM" was read as midnight and every duration lost its hours.
const NAMED_FORMS = [
  // 12 March 2026
  { re: new RegExp("^(\\d{1,2}) ([A-Za-z]{3,})\\.? (\\d{4})" + TIME), pick: (m) => [m[3], m[2], m[1]] },
  // March 12, 2026
  { re: new RegExp("^([A-Za-z]{3,})\\.? (\\d{1,2}),? (\\d{4})" + TIME), pick: (m) => [m[3], m[1], m[2]] },
];
// Seconds or milliseconds since 1970, which is how several APIs write a time. Only
// between 2000 and 2100: a ten-digit number outside that is an ID, not a moment. Read
// only from a column already mapped as a date -- looksLikeDate() below deliberately
// does not accept these, or a column of ten-digit ticket numbers would be guessed as one.
const EPOCH_MIN = Date.UTC(2000, 0, 1), EPOCH_MAX = Date.UTC(2100, 0, 1);
function epochMs(s) {
  if (!/^\d{10}(\d{3})?$/.test(s)) return null;
  const t = s.length === 10 ? +s * 1000 : +s;
  return t >= EPOCH_MIN && t < EPOCH_MAX ? t : null;
}
// Does this value say which zone its clock is in? Counted per column and reported, so
// a file that mixes zoned and unzoned times says so instead of quietly comparing them.
export function hasZone(v) {
  const s = String(v ?? "").trim();
  if (epochMs(s) != null) return true;                       // an epoch is UTC by definition
  let m = s.match(ISO_FORM);
  if (m) return zoneOffsetMs(m[8]) != null;
  for (const f of NAMED_FORMS) { m = s.match(f.re); if (m) return zoneOffsetMs(m[8]) != null; }
  m = s.match(NUM_FORM);
  return !!m && zoneOffsetMs(m[9]) != null;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthByName = (w) => MONTHS.indexOf(String(w).slice(0, 3).toLowerCase()) + 1;

export const DATE_ORDERS = ["day_first", "month_first"];

export function parseDate(v, order = null) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  const epoch = epochMs(s);
  if (epoch != null) return epoch;
  let m = s.match(ISO_FORM);
  if (m) {
    const h = hour24(+(m[4] || 0), m[7]);
    return h == null ? null : shift(utc(+m[1], +m[2], +m[3], h, +(m[5] || 0), +(m[6] || 0)), m[8]);
  }
  for (const f of NAMED_FORMS) {
    m = s.match(f.re);
    if (!m) continue;
    const [y, mon, d] = f.pick(m);
    const mo = monthByName(mon);
    const h = hour24(+(m[4] || 0), m[7]);
    return mo && h != null ? shift(utc(+y, mo, +d, h, +(m[5] || 0), +(m[6] || 0)), m[8]) : null;
  }
  m = s.match(NUM_FORM);
  if (m) {
    if (!DATE_ORDERS.includes(order)) return null;   // never guess
    const a = +m[1], b = +m[3];
    const [d, mo] = order === "day_first" ? [a, b] : [b, a];
    const h = hour24(+(m[5] || 0), m[8]);
    return h == null ? null : shift(utc(fullYear(m[4]), mo, d, h, +(m[6] || 0), +(m[7] || 0)), m[9]);
  }
  return null;
}

// Is this a date at all? Used by column inference, which runs before any order is
// known, so an ambiguous value counts if either order would read it.
export function looksLikeDate(v) {
  const s = String(v ?? "").trim();
  if (!s) return false;
  if (ISO_FORM.test(s) || NAMED_FORMS.some((f) => f.re.test(s))) return parseDate(s) != null;
  if (!NUM_FORM.test(s)) return false;
  return DATE_ORDERS.some((o) => parseDate(s, o) != null);
}

// The order for one column, from all of its values rather than any single one.
//   a value with a first number above 12   -> the first number is the day
//   a value with a second number above 12  -> the second number is the day
//   both                                   -> two formats in one column, or corrupt
//   neither, but ambiguous values present  -> nothing settles it; do not guess
//   no ambiguous values at all             -> null: ISO and named months say which is which
export function dateOrderOf(values) {
  let firstOver12 = 0, secondOver12 = 0, ambiguous = 0, examined = 0;
  for (const v of values) {
    const m = String(v ?? "").trim().match(NUM_FORM);
    if (!m) continue;
    examined++;
    const a = +m[1], b = +m[3];
    if (a > 12 && b > 12) continue;              // neither reading works; a bad value
    if (a > 12) firstOver12++;
    else if (b > 12) secondOver12++;
    else ambiguous++;
  }
  if (!examined) return { order: null, basis: "unambiguous", examined, settled_by: 0, ambiguous: 0 };
  if (firstOver12 && secondOver12)
    return { order: null, basis: "mixed", examined, settled_by: firstOver12 + secondOver12, ambiguous,
      day_first_values: firstOver12, month_first_values: secondOver12 };
  if (firstOver12) return { order: "day_first", basis: "settled", examined, settled_by: firstOver12, ambiguous };
  if (secondOver12) return { order: "month_first", basis: "settled", examined, settled_by: secondOver12, ambiguous };
  return { order: null, basis: "ambiguous", examined, settled_by: 0, ambiguous };
}
const DAY = 86400000;
const MINUTE = 60000;

// Reason and theme matching, shared by B3, which reports near-duplicate reason
// pairs, and the resolution audit, which has to fold those same pairs to one
// theme or miss real returns. One implementation so the two can't drift.
export const themeKey = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().replace(/s\b/g, "").replace(/ /g, "");
const acronym = (s) => String(s).toLowerCase().split(/[\s\-]+/).filter(Boolean).map((w) => w[0]).join("");
// "Login issue" / "Login Issues" by key; "SSO" / "Single sign-on" by initials.
// The key keeps only a-z and 0-9, so two reasons in Cyrillic or Japanese both came out
// empty and matched each other: an empty key says nothing about either name.
export function nearDuplicate(x, y) {
  return plainEqual(x, y) || (themeKey(x) !== "" && themeKey(x) === themeKey(y)) ||
    (x.length <= 5 && x.toLowerCase() === acronym(y)) ||
    (y.length <= 5 && y.toLowerCase() === acronym(x));
}
const plainEqual = (x, y) => String(x).trim().toLowerCase().replace(/\s+/g, " ") === String(y).trim().toLowerCase().replace(/\s+/g, " ");
const sameTheme = (a, b, normalise) => (normalise ? nearDuplicate(a, b) : plainEqual(a, b));

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quantile = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const pct = (x, d = 0) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
// A share too small to show at this precision, but not zero. Printing "0.0%" beside
// "2 of 5,083" invites the reader to believe one of the two numbers is wrong.
const pctFloor = (x, d = 1) => {
  if (x == null) return "n/a";
  const smallest = 1 / 10 ** d / 100;
  return x > 0 && x < smallest ? `under ${pct(smallest, d)}` : pct(x, d);
};
// "1 row" / "2 rows". Detail lines are read by people, and "1 rows" reads as a bug.
const plural = (k, one, many = `${one}s`) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
const truthy = (v) => /^(y|yes|true|1|t)$/i.test(String(v).trim());
// Whole words only. Matching the letters anywhere read "Unresolved", "Unsolved" and
// "Incomplete" as closed, so an open case with no close date was reported as a
// contradiction between its status and its dates.
//
// The words come from rules.status_words. They were English and lived here, so a
// German, French or Romanian export had no closed cases at all. The status is split
// on anything that is not a letter or a digit -- not on \b, which only knows ASCII and
// breaks "gelöst" in two -- and each word looked up.
//
// A negation directly before a closed word, or with one filler between ("not yet
// closed", "noch nicht gelöst"), cancels that word and nothing else: "Closed - not
// resolved" is a closed case with an unhappy ending, and "Closed - no response" has
// no closed word after its "no" at all.
const DEFAULT_STATUS_WORDS = { closed: ["solved", "closed", "resolved", "done", "complete", "completed"],
  negations: ["not", "never", "no"], fillers: ["yet", "longer"] };
let statusWords = null;
export function setStatusWords(sw) {
  const src = sw && Array.isArray(sw.closed) && sw.closed.length ? sw : DEFAULT_STATUS_WORDS;
  statusWords = { closed: new Set(src.closed), negations: new Set(src.negations || []), fillers: new Set(src.fillers || []) };
}
setStatusWords(null);
export const isClosedStatus = (s) => {
  const words = String(s ?? "").toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const W = statusWords;
  for (let i = 0; i < words.length; i++) {
    if (!W.closed.has(words[i])) continue;
    const negated = W.negations.has(words[i - 1]) || (W.fillers.has(words[i - 1]) && W.negations.has(words[i - 2]))
      // "nicht" follows its filler in German ("noch nicht"), precedes it in English ("not yet").
      || (W.negations.has(words[i - 1]) && W.fillers.has(words[i - 2]));
    if (!negated) return true;
  }
  return false;
};

export function evalThreshold(value, t) {
  if (value == null || Number.isNaN(value)) return "needs_human";
  if (t.dir === "higher") return value >= t.pass ? "pass" : value >= t.warn ? "warn" : "fail";
  return value <= t.pass ? "pass" : value <= t.warn ? "warn" : "fail";
}
export function describeThreshold(t, asPct = true) {
  if (!t) return null;
  const f = (x) => (asPct ? pct(x, x < 0.01 && x > 0 ? 1 : 0) : String(x));
  return t.dir === "higher"
    ? `Green at ${f(t.pass)} or more, amber at ${f(t.warn)} or more`
    : t.pass === 0 ? `Green at none, amber up to ${f(t.warn)}` : `Green at ${f(t.pass)} or less, amber up to ${f(t.warn)}`;
}

// ---------- the file's shape, and collapsing it to one row per case ----------
// A real export is often one row per case comment or email, with the case fields
// repeated on every row. That is a shape, not a fault, so it is named rather than
// failed, and the comment rows are read rather than thrown away.
//
// A repeated case ID has two possible causes and they are told apart by what varies:
//   rows identical in every column            -> a redundant copy. A true duplicate.
//   rows whose case-level columns agree        -> one row per comment. The file's shape.
//   rows whose case-level columns disagree     -> a conflict, named and counted.
// Collapsing happens before any check runs, so nothing downstream sees a raw row.

const isCommentField = (f) => (f.level || "case") === "comment";

// A field whose value belongs to the case, so it must agree across the case's rows.
// Only mapped fields are judged: an unmapped column that varies is what a comment
// export looks like, and guessing at its meaning would invent conflicts.
const caseLevelKeys = (rules, map) => Object.keys(rules.fields)
  .filter((k) => map[k] && !isCommentField(rules.fields[k]) && (rules.fields[k].file || "case") !== "bot");

// Repeated case fields are sometimes blanked on all but the first row of a case.
// Blanks are therefore not disagreement: the first real value wins, and only two
// different real values are a conflict worth a warning.
function agree(rows, read) {
  const vals = [];
  for (const r of rows) { const v = read(r); if (v !== undefined && v !== "") vals.push(v); }
  if (!vals.length) return { value: "", conflict: false };
  const distinct = new Set(vals);
  return { value: vals[0], conflict: distinct.size > 1, distinct: [...distinct] };
}

// The date fields the engine parses, so one list decides what gets an order. Driven by
// the declared shape rather than a hand-kept list, or a new date field would silently
// go back to being parsed without one.
export const dateFieldsOf = (rules, scope = "case") => Object.keys(rules.fields)
  .filter((k) => rules.fields[k].shape === "date"
    && ((rules.fields[k].file || "case") === scope || (rules.fields[k].file || "case") === "both"));

// One order per mapped date column, decided from that column's own values. A caller's
// choice wins: an ambiguous column is the user's to settle, and the mapping table asks.
export function dateOrders({ records, map, rules, scope = "case", chosen = {} }) {
  const D = rules.date_order || {};
  setTwoDigitYearPivot(D.two_digit_year_pivot);
  // Set here for the same reason: this runs before any case is derived, on every path.
  setStatusWords(rules.status_words);
  const minReadable = D.min_readable_share ?? 0;
  const fields = dateFieldsOf(rules, scope).filter((k) => map[k]);
  const out = {};

  // One: what each column settles on its own.
  for (const k of fields) out[k] = { field: k, ...dateOrderOf(records.map((r) => r[map[k]])) };

  // Two: pooling. A file is written by one system, so a column nothing settles is read
  // the way the file's settled columns are read, named so the reader can see where the
  // order came from and change it. Only where the settled columns agree: two columns
  // settling opposite ways is a fact about the file, not an order to lend out.
  const donors = fields.filter((k) => out[k].basis === "settled");
  const lent = new Set(donors.map((k) => out[k].order));
  if (donors.length && lent.size === 1) {
    for (const k of fields) {
      if (out[k].basis !== "ambiguous") continue;
      out[k] = { ...out[k], order: [...lent][0], basis: "inferred",
        inferred_from: donors.map((d) => rules.fields[d].label) };
    }
  }

  // Three: the reader's choice, which beats anything detected or inferred.
  for (const k of fields) {
    if (DATE_ORDERS.includes(chosen[k])) out[k] = { ...out[k], order: chosen[k], basis: "chosen" };
  }

  // Four: with an order in hand, can the values actually be read? Measured on non-blank
  // values only, so an empty column stays empty rather than becoming unreadable, and a
  // column of text that is not dates at all stops being reported as missing dates.
  // Skipped where no order is known: an ambiguous column parses nothing, and calling
  // that unreadable would name the wrong fault.
  for (const k of fields) {
    const o = out[k];
    if (o.basis === "ambiguous" || o.basis === "mixed") continue;
    const vals = records.map((r) => String(r[map[k]] ?? "").trim()).filter(Boolean);
    if (!vals.length) continue;
    const readable = vals.filter((v) => parseDate(v, o.order) != null).length;
    const share = readable / vals.length;
    const twoDigit = vals.filter((v) => { const m = v.match(NUM_FORM); return m && String(m[4]).length === 2; }).length;
    // How many say which zone they are in. Reported, because a column that does and a
    // column that doesn't can't be compared to the minute, and nothing else would say so.
    const zoned = vals.filter(hasZone).length;
    out[k] = { ...o, values: vals.length, readable, readable_share: share, with_zone: zoned,
      ...(twoDigit ? { two_digit_years: twoDigit } : {}) };
    if (share < minReadable) out[k] = { ...out[k], basis: "unreadable" };
  }
  return out;
}
// The order for one field, or null. Written so a missing entry reads the same as an
// unresolved one: both mean "do not guess".
const orderFor = (orders, k) => (orders && orders[k] && orders[k].order) || null;

export function collapseRows({ records, headers = null, map, rules, orders = {} }) {
  const ph = new Set(rules.placeholders.map((p) => p.toLowerCase()));
  const get = (r, k) => (map[k] ? String(r[map[k]] ?? "").trim() : undefined);
  const real = (v) => v !== undefined && !ph.has(String(v).trim().toLowerCase());
  const cols = headers && headers.length ? headers
    : [...new Set(records.flatMap((r) => Object.keys(r)))];
  const rowKey = (r) => JSON.stringify(cols.map((h) => String(r[h] ?? "")));

  const commentKeys = Object.keys(rules.fields).filter((k) => isCommentField(rules.fields[k]));
  const caseKeys = caseLevelKeys(rules, map);
  const hasId = !!map.case_id;

  // Group by case ID, first appearance first. A row with no case ID can't be
  // grouped with anything, so it stays its own case and is counted separately
  // rather than silently piled in with every other blank.
  const groups = new Map();
  let noIdRows = 0;
  records.forEach((r, i) => {
    const id = hasId ? get(r, "case_id") : "";
    const key = hasId && id !== "" ? `id:${id}` : (noIdRows++, `row:${i}`);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  });

  let duplicateRows = 0, commentRows = 0, multiRowCases = 0, conflictCases = 0;
  const conflictCount = new Map();
  const cases = [];

  for (const rows of groups.values()) {
    // Drop redundant copies first, so an identical row repeated inside a comment
    // export is a duplicate and not an extra comment.
    const seenRow = new Set();
    const kept = [];
    for (const r of rows) {
      const k = rowKey(r);
      if (seenRow.has(k)) { duplicateRows++; continue; }
      seenRow.add(k); kept.push(r);
    }
    if (kept.length > 1) { multiRowCases++; commentRows += kept.length; }

    const c = {};
    let conflicted = false;
    for (const k of Object.keys(rules.fields)) {
      if (isCommentField(rules.fields[k])) { c[k] = get(kept[0], k); continue; }
      if (!map[k]) { c[k] = undefined; continue; }
      const a = agree(kept, (r) => get(r, k));
      c[k] = a.value;
      if (a.conflict && kept.length > 1) { conflictCount.set(k, (conflictCount.get(k) || 0) + 1); conflicted = true; }
    }
    // Counted per case as well as per field: a case whose rows disagree about two
    // fields is one dirty collapse, and C4 measures cases, not field-disagreements.
    if (conflicted) conflictCases++;

    // Every row of the case is a comment when the export carries comment columns.
    c._comments = commentKeys.length ? kept.map((r) => {
      const at = get(r, "comment_at");
      const commentOrder = orderFor(orders, "comment_at");
      return {
        id: get(r, "comment_id") || "",
        at: at || "", _at: parseDate(at, commentOrder),
        body: get(r, "comment_body") || "",
        author: get(r, "comment_author") || "",
        author_type: get(r, "comment_author_type") || "",
        // One answer from two spellings of opposite polarity. Unknown stays null:
        // an export with neither column says nothing about who could see what.
        public: map.comment_public ? truthy(get(r, "comment_public"))
          : map.comment_private ? !truthy(get(r, "comment_private")) : null,
      };
    }).filter((cm) => cm.at || cm.body) : [];
    // Oldest first, by time where there is one and by file order where there isn't.
    if (c._comments.some((cm) => cm._at != null)) {
      c._comments.sort((a, b) => (a._at ?? Infinity) - (b._at ?? Infinity));
    }
    c._rows = kept.length;
    // Rows before identical copies were dropped. C4 needs this in a one-row-per-case
    // export, where a repeated case ID is the fault being measured.
    c._rawRows = rows.length;
    cases.push(c);
  }

  const shape = multiRowCases > 0 ? "one_row_per_comment" : "one_row_per_case";
  const conflicts = [...conflictCount].map(([field, n]) => ({
    field, label: rules.fields[field].label, cases: n,
  })).sort((a, b) => b.cases - a.cases || a.field.localeCompare(b.field));

  return { cases, real, ph, shape, date_order: orders, rows: records.length, duplicate_rows: duplicateRows,
    comment_rows: commentRows, multi_row_cases: multiRowCases, no_id_rows: noIdRows,
    conflicts, conflict_cases: conflictCases,
    case_level_fields: caseKeys, comment_fields: commentKeys.filter((k) => map[k]) };
}

// Per-case values the checks and signals read. Derived after collapsing, so a case
// built from twenty comment rows is indistinguishable here from one built from one.
function deriveCase(c, { map, real, orders = {} }) {
  c._created = parseDate(c.created_at, orderFor(orders, "created_at"));
  c._closed = parseDate(c.closed_at, orderFor(orders, "closed_at"));
  c._isClosed = c.status !== undefined ? isClosedStatus(c.status) : c._closed != null;
  c._days = c._created != null && c._closed != null ? (c._closed - c._created) / DAY : null;
  c._owners = c.owner_changes !== undefined && c.owner_changes !== "" ? Number(c.owner_changes) : null;

  // Comment text is customer and agent wording the case fields don't carry. One
  // accessor, so the text checks and the theme signals can't drift apart.
  c._commentText = c._comments.map((cm) => cm.body).filter(Boolean).join(" \n");
  c._text = [c.subject, c.description, c._commentText].filter((s) => real(s) && s).join(" \n");

  // The last update is the latest public comment. Derived only when no column was
  // mapped, and only from comments we can date; which pool it came from is reported,
  // because "latest comment of any kind" includes internal notes the customer never saw.
  c._lastUpdateFrom = null;
  if (!map.last_update_at && c._comments.length) {
    const dated = c._comments.filter((cm) => cm._at != null);
    const pub = dated.filter((cm) => cm.public === true);
    const pool = pub.length ? pub : dated;
    if (pool.length) {
      const latest = pool.reduce((a, b) => (b._at > a._at ? b : a));
      c.last_update_at = latest.at;
      c._lastUpdateFrom = pub.length ? "latest_public_comment" : "latest_comment";
    }
  }
  c._lastUpdate = parseDate(c.last_update_at, orderFor(orders, "last_update_at"));
  return c;
}

// ---------- what was read ----------
// Said plainly and before any verdict: how many rows arrived, how many cases they
// collapsed to, how many comments came with them, and anything dropped or derived.
//
// One function, used by the audit and by the page's before-you-run summary, because
// two of these drifting apart is how a page ends up reporting "NaN cases".
function summariseLoad(L, U, rules) {
  const perCase = U.map((c) => c._comments.length).filter((k) => k > 0);
  const derived = [];
  const lastFrom = U.filter((c) => c._lastUpdateFrom);
  if (lastFrom.length) {
    const fromPublic = lastFrom.filter((c) => c._lastUpdateFrom === "latest_public_comment").length;
    derived.push({ field: "last_update_at", label: rules.fields.last_update_at.label, cases: lastFrom.length,
      from: fromPublic === lastFrom.length ? "latest_public_comment"
        : fromPublic ? "latest_public_comment_where_known" : "latest_comment",
      detail: fromPublic === lastFrom.length
        ? `Not in the export, so taken from the latest public comment on each of ${lastFrom.length.toLocaleString()} cases.`
        : fromPublic
          ? `Not in the export. Taken from the latest public comment where the export says which comments were public (${fromPublic.toLocaleString()} cases) and from the latest comment of any kind otherwise (${(lastFrom.length - fromPublic).toLocaleString()}).`
          : `Not in the export, and no column says which comments were public, so taken from the latest comment of any kind on each of ${lastFrom.length.toLocaleString()} cases. Internal notes count towards it.` });
  }
  const dropped = [];
  if (L.duplicate_rows) {
    const c = (rules.cautions || {}).dropped_comment_rows;
    dropped.push({ reason: "Repeated an earlier row identically in every column", rows: L.duplicate_rows,
      // In a comment export the likely cause is worth saying, because it changes what
      // the comment counts mean. In a one-row-per-case export the rows are simply
      // redundant copies and C4 counts them, so there is nothing to explain away.
      ...(L.shape === "one_row_per_comment" && c ? { note: c.text.trim() } : {}) });
  }
  return {
    shape: L.shape,
    // The order each date column was read in, and how that was decided. A duration is
    // only as trustworthy as the reading of the dates behind it, so the reading is
    // reported next to the counts rather than left implicit.
    date_order: L.date_order || {},
    rows: L.rows, cases: U.length,
    duplicate_rows: L.duplicate_rows,
    comment_rows: L.comment_rows,
    multi_row_cases: L.multi_row_cases,
    no_id_rows: L.no_id_rows,
    comments: perCase.reduce((a, b) => a + b, 0),
    cases_with_comments: perCase.length,
    comments_per_case: perCase.length
      ? { min: minOf(perCase), median: median(perCase), max: maxOf(perCase) } : null,
    comment_fields: L.comment_fields,
    conflicts: L.conflicts,
    // Cases with at least one disagreeing field, which is what C4 measures in a
    // comment export; `conflicts` counts per field and a case can appear in two.
    conflict_cases: L.conflict_cases,
    dropped, derived,
  };
}

// The same summary, without running a single check. The page shows this beside the
// file picker so what was read is said before anything is judged.
export function readSummary({ records, headers = null, map, rules, date_order = {} }) {
  // The same orders runAudit decides, decided the same way, because this box is shown
  // before the checks run and has to say what the run will do rather than something
  // close to it. A test asserts the two summaries match field for field.
  const orders = dateOrders({ records, map, rules, scope: "case", chosen: date_order });
  const L = collapseRows({ records, headers, map, rules, orders });
  const U = L.cases.map((c) => deriveCase(c, { map, real: L.real, orders }));
  return summariseLoad(L, U, rules);
}

// The measure for a one-row-per-case export: rows that don't identify one case on
// their own. Every row of a repeated ID counts, because in that shape there is no
// reason for a second row to exist. Rows with no ID at all count too, for the same
// reason as ever: nothing tells them apart. They are reported separately, though,
// because "shares an ID" and "has no ID" are different things to go and fix.
function unidentifiedRows(cases, rows) {
  const counts = new Map();
  let blank = 0;
  for (const c of cases) {
    if (!c.case_id) { blank += c._rawRows; continue; }
    counts.set(c.case_id, (counts.get(c.case_id) || 0) + c._rawRows);
  }
  let repeated = 0;
  for (const k of counts.values()) if (k > 1) repeated += k;
  return { repeated, blank, share: rows ? (repeated + blank) / rows : 0 };
}

// ---------- cautions ----------
// A caution says a number was measured on data that arrived thinned. It is attached
// to whatever declared that it reads the thinned thing, and it never changes an
// outcome, a state or a lock: a caveat on a measurement is not a verdict on an export.
function activeCautions(rules, L) {
  const out = [];
  for (const [id, c] of Object.entries(rules.cautions || {})) {
    // Each condition sits with the caution that depends on it.
    if (id === "dropped_comment_rows" && !(L.shape === "one_row_per_comment" && L.duplicate_rows)) continue;
    if (id === "conflicting_case_field" && !L.conflicts.length) continue;
    out.push({ id, title: c.title, text: c.text.trim(), reads: c.applies_to_reads || [],
      ...(id === "dropped_comment_rows" ? { rows: L.duplicate_rows } : {}),
      ...(id === "conflicting_case_field" ? { fields: L.conflicts.map((x) => x.field),
        labels: L.conflicts.map((x) => x.label) } : {}) });
  }
  return out;
}
// What a check, signal or driver flag hears, given what it declared it reads.
const cautionsFor = (active, reads) =>
  (!reads || !reads.length) ? [] : active.filter((c) => c.reads.some((t) => reads.includes(t)));

// ---------- reasons that hold several problems ----------
// B12. A wide spread of resolve times inside one reason is the usual sign that the
// reason holds several problems. Each reason is compared with the typical reason in
// the same export, never an outside figure. The spread is the middle half of resolve
// times on a log scale, so a reason that runs 2 to 6 hours and one that runs 2 to 6
// days count as equally tight. Returns set() argument lists, like statusChecks.
const hoursText = (h) => (h < 1 ? "under an hour" : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);
function reasonSpreads({ U, real, P }) {
  const byReason = new Map();
  for (const c of U) {
    if (!real(c.reason) || c._days == null || !(c._days >= 0)) continue;
    if (!byReason.has(c.reason)) byReason.set(c.reason, []);
    byReason.get(c.reason).push(c._days * 24);
  }
  const judged = [...byReason].filter(([, h]) => h.length >= P.min_cases_per_reason).map(([reason, h]) => {
    const logs = h.map((x) => Math.log1p(x));
    return { reason, n: h.length, spread: quantile(logs, 0.75) - quantile(logs, 0.25),
      lo: quantile(h, 0.25), hi: quantile(h, 0.75) };
  });
  const typical = median(judged.map((j) => j.spread));
  const flagged = judged.length >= P.min_reasons && typical > 0
    ? judged.filter((j) => j.spread >= typical * P.spread_factor).sort((a, b) => b.n - a.n) : [];
  return { judged, typical, flagged };
}
export function overloadedReasons({ U, real, quotable, clip, def, pct, plural, maxExamples = 3 }) {
  const P = def.overload;
  const { judged, typical, flagged } = reasonSpreads({ U, real, P });
  if (judged.length < P.min_reasons)
    return [["B12", "too_few", null, plural(judged.length, "reason"),
      `Only ${plural(judged.length, "reason")} ${judged.length === 1 ? "has" : "have"} ${P.min_cases_per_reason} or more closed cases, and comparing reasons needs at least ${P.min_reasons}.`]];
  // Every reason resolving in the same narrow band leaves nothing to compare against.
  if (!(typical > 0))
    return [["B12", "needs_human", null, "No spread", "Resolve times barely vary within any reason, so there is no typical spread to compare against. Check the created and closed columns are the case's own times."]];
  const total = judged.reduce((p, j) => p + j.n, 0);
  const share = flagged.reduce((p, j) => p + j.n, 0) / total;
  const head = `${plural(judged.length, "reason")} have ${P.min_cases_per_reason}+ closed cases to compare.`;
  if (!flagged.length) return [["B12", "pass", 0, "None",
    `${head} None has a resolve-time spread more than ${P.spread_factor} times the typical reason's.`, { flagged: [] }]];
  const shown = quotable("reason") ? flagged.slice(0, maxExamples) : [];
  const names = shown.map((j) => `\u201c${clip(j.reason)}\u201d (middle half ${hoursText(j.lo)} to ${hoursText(j.hi)}, ${plural(j.n, "case")})`).join(", ");
  const more = flagged.length - shown.length;
  return [["B12", "warn", share, pct(share),
    `${head} ${plural(flagged.length, "reason")}, holding ${pct(share)} of those cases, ${flagged.length === 1 ? "spreads" : "spread"} more than ${P.spread_factor} times as wide as the typical reason${
      names ? `: ${names}${more > 0 ? `, and ${more} more` : ""}` : ""}. A spread this wide often means one reason holds several problems. Sample them before routing or training anything on these reasons.`,
    { flagged: shown.map((j) => clip(j.reason)), flagged_found: flagged.length }]];
}

// ---------- the ranked shortlist ----------
// The few reasons that make up most of the demand, most common first, each marked for an
// agent, for better knowledge or for a person. Case data can only suggest what to test,
// so a reason that is neither clearly quick nor clearly slow is "can't tell", not a guess.
export function agentShortlist({ U, real, quotable, clip, rules, def, hasDocs }) {
  const P = def.params, F = rules.agent_fit;
  const checkOf = (id) => rules.checks.find((c) => c.id === id);
  const documented = checkOf("AI4").threshold.pass;
  const isTeam = (v) => rules.team_words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(v));
  const byName = new Map();
  for (const c of U) {
    if (!real(c.reason) || isTeam(c.reason)) continue;
    if (!byName.has(c.reason)) byName.set(c.reason, []);
    byName.get(c.reason).push(c);
  }
  // "Login issue" and "Login Issues" are one line of demand. Ranked apart, a split reason
  // drops down the list, or off it, because of its spelling. The commoner name leads.
  const groups = [];
  for (const [name, cases] of [...byName].sort((a, b) => b[1].length - a[1].length)) {
    const g = groups.find((x) => nearDuplicate(x.names[0], name));
    if (g) { g.names.push(name); g.cases = g.cases.concat(cases); }
    else groups.push({ names: [name], cases });
  }
  groups.sort((a, b) => b.cases.length - a.cases.length);
  const total = groups.reduce((s, g) => s + g.cases.length, 0);
  if (!total) return null;
  let running = 0;
  const top = [];
  for (const g of groups) {
    if (running / total >= P.demand_share) break;
    running += g.cases.length;
    top.push(g);
  }
  const mixed = new Set(reasonSpreads({ U, real, P: checkOf("B12").overload }).flagged.map((j) => j.reason));
  const one = (x) => x.toFixed(1);
  const judge = (g) => {
    const closed = g.cases.filter((c) => c._days != null && c._days >= 0);
    if (closed.length < P.min_closed_per_reason)
      return ["cant_tell", `Only ${plural(closed.length, "closed case")} with usable dates, and ${P.min_closed_per_reason} are needed to judge a reason.`];
    const days = median(closed.map((c) => c._days));
    // An average over a handful of cases is not the reason's average.
    const known = closed.filter((c) => c._owners != null);
    const owners = known.length >= P.min_closed_per_reason ? known.reduce((s, c) => s + c._owners, 0) / known.length : null;
    const doc = hasDocs ? closed.filter((c) => real(c.resolution_note) || real(c.linked_article)).length / closed.length : null;
    const facts = `Typically ${days < 1 ? hoursText(days * 24) : `${one(days)} days`} to resolve${owners == null ? "" : `, ${one(owners)} owners on average`}.`;
    const slow = days > F.slow_days, passed = owners != null && owners >= F.passed_owners;
    if (slow || passed) return ["keep_person", `${facts} ${slow && passed ? "Slow and passed around" : slow ? "Slow" : "Passed around"}, which is where an agent is most likely to frustrate people.`];
    if (g.names.some((x) => mixed.has(x))) return ["cant_tell", `${facts} Resolve times vary so widely that this may be several problems under one name. Split it first.`];
    if (days > F.quick_days) return ["cant_tell", `${facts} Neither clearly quick nor clearly slow.`];
    if (owners != null && owners >= F.held_owners) return ["cant_tell", `${facts} Quick, but often handed on. Find out why first.`];
    if (doc == null) return ["cant_tell", `${facts} Quick, but no column records how cases were solved, so there is no telling whether the answer is written down.`];
    return doc >= documented
      ? ["try_agent", `${facts} ${pct(doc)} of closed cases record how they were solved.`]
      : ["fix_knowledge", `${facts} Only ${pct(doc)} of closed cases record how they were solved, so an agent has little to answer from.`];
  };
  const items = top.slice(0, P.max_reasons).map((g, i) => {
    const [mark, why] = judge(g);
    const canQuote = quotable("reason");
    return { rank: i + 1, reason: canQuote ? clip(g.names[0]) : `Reason ${i + 1}`,
      // Counted together, so said: the reader's own report still lists them apart.
      ...(canQuote && g.names.length > 1 ? { counted_with: g.names.slice(1, 1 + (rules.echo?.max_examples ?? 3)).map(clip) } : {}),
      cases: g.cases.length, share: g.cases.length / total, mark, mark_label: def.marks[mark], why };
  });
  return { items, reasons_needed: top.length, reasons: groups.length, share: running / total,
    counted: total, uncounted: U.length - total, owners_known: U.some((c) => c._owners != null) };
}

// ---------- change history ----------
// The engine reads a change record by six fixed keys. Real exports call them CaseId,
// ticket_id, field_name, OldValue, fromString and so on, and the upload passed them
// through as they came: the log had rows, so C2 passed, and every key the checks read
// was undefined, so nothing was counted. The columns are renamed here, by the same
// name matching the case file uses, and a required one that can't be found is
// reported rather than papered over. Only an exact or same-words match is taken: a
// loose overlap would file "created by" as the change time.
export function readHistory({ records, headers = null, rules }) {
  const cols = rules.history_columns || {};
  const hs = headers || (records && records.length ? Object.keys(records[0]) : []);
  const hv = new Map(hs.map((h) => [h, headerVariants(h)]));
  const pairs = [];
  for (const [key, def] of Object.entries(cols)) {
    const cands = [key.replace(/_/g, " "), ...(def.synonyms || [])].flatMap((c) => headerVariants(c));
    for (const h of hs) {
      let best = 0;
      for (const c of cands) for (const v of hv.get(h)) best = Math.max(best, scorePair(c, v));
      if (best >= TRUSTED_NAME) pairs.push({ key, header: h, score: best });
    }
  }
  const keys = Object.keys(cols);
  pairs.sort((a, b) => b.score - a.score || keys.indexOf(a.key) - keys.indexOf(b.key) || hs.indexOf(a.header) - hs.indexOf(b.header));
  const map = {}, used = new Set();
  for (const p of pairs) {
    if (map[p.key] || used.has(p.header)) continue;
    map[p.key] = p.header; used.add(p.header);
  }
  const missing = keys.filter((k) => cols[k].required && !map[k]);
  const out = (records || []).map((r) => Object.fromEntries(keys.filter((k) => map[k]).map((k) => [k, r[map[k]]])));
  return { records: out, map, missing };
}

const HISTORY_WORDS = { case_id: "the case ID", changed_at: "the time of the change", field: "the field that changed", new_value: "the new value" };

// The required keys no record carries a value for. Checked in the engine as well as at
// upload, so a caller that skips readHistory gets "needs a human", not a silent pass.
export function historyGaps(history, rules) {
  if (!history || !history.length) return [];
  const blank = (v) => v === undefined || v === null || String(v).trim() === "";
  return Object.entries(rules.history_columns || {}).filter(([, d]) => d.required)
    .map(([k]) => k).filter((k) => !history.some((h) => !blank(h[k])));
}

// ---------- the audit ----------
// ---------- time in each status ----------
// The change log the history upload already carries has status rows next to its
// owner and group rows. Every check before T1 read the owner and group rows and
// skipped these, so an export that could answer "how long in each status?" was
// never asked.
const STATUS_FIELD = /^\s*(status|state)\s*$/i;
const sameStatus = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

// One case's status changes, oldest first. Rows that share a timestamp keep their
// file order: two changes in the same minute are common (an automation and a person
// at once), and re-ordering them would invent a break in the trail. A row whose time
// can't be read sorts last rather than being dropped, so it still counts against T2.
export function statusTrails(history, order = null) {
  const trails = new Map();
  (history || []).forEach((h, i) => {
    if (!STATUS_FIELD.test(h.field ?? "")) return;
    if (!trails.has(h.case_id)) trails.set(h.case_id, []);
    trails.get(h.case_id).push({ from: h.old_value ?? "", to: h.new_value ?? "",
      at: parseDate(h.changed_at, order), by: h.changed_by ?? null, i });
  });
  for (const t of trails.values())
    t.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.i - b.i);
  return trails;
}

// Every status the trails mention, with how many cases mention it. Both sides of a
// change count, because the first status of a case often appears only as an old value.
export function statusLabels(trails) {
  const n = new Map();
  for (const t of trails.values()) {
    const seen = new Set();
    for (const c of t) for (const v of [c.from, c.to]) {
      const k = String(v ?? "").trim();
      if (k && !seen.has(k)) { seen.add(k); n.set(k, (n.get(k) || 0) + 1); }
    }
  }
  return [...n].map(([label, cases]) => ({ label, cases }))
    .sort((a, b) => b.cases - a.cases || a.label.localeCompare(b.label));
}

// The suggestion the page starts from, never a decision: whole-word match on the
// rules' word lists, longest phrase first so "on hold" beats "hold".
export function suggestStatusMeaning(label, rules) {
  const t = String(label ?? "").toLowerCase().replace(/[_\/]+/g, " ").replace(/\s+/g, " ").trim();
  const words = Object.entries(rules.status_meanings?.suggest || {})
    .flatMap(([g, ws]) => ws.map((w) => [g, w])).sort((a, b) => b[1].length - a[1].length);
  const hit = words.find(([, w]) => new RegExp(`(^|[^a-z])${w.replace(/[-]/g, "\\-")}($|[^a-z])`).test(t));
  return hit ? hit[0] : null;
}

// T1 to T4. Returns the arguments for runAudit's set(), one entry per check, so the
// four live together and runAudit only calls them.
function statusChecks({ history, trails, order, U, fill, status_meaning, quotable, clip, rules, checkDef, pct }) {
  const out = [];
  const hasLog = !!(history && history.length);
  const rows = [...trails.values()].reduce((a, t) => a + t.length, 0);
  const wait = fill("wait_time") > 0;
  const none = hasLog ? "The change log has no status rows." : "No change log to read status changes from.";

  // T1
  if (trails.size) out.push(["T1", "pass", 1, "Status changes",
    `${rows.toLocaleString()} status changes across ${trails.size.toLocaleString()} cases.`]);
  else if (wait) out.push(["T1", "warn", 0.5, "Wait total only",
    `${none} A customer-wait total is present, so time waiting can be added up per case, but not the order of statuses or how often a case went back to waiting.`]);
  else out.push(["T1", "not_in_export", 0, "Not recorded", `${none} Time in each status can't be measured.`]);

  if (!trails.size) {
    out.push(["T2", "not_in_export", null, "No trails", "No status changes to check."]);
    out.push(["T3", "not_in_export", null, "No statuses", "No status changes, so no statuses to give a meaning."]);
    out.push(["T4", "not_in_export", null, "No trails", "No status changes, so nothing to attribute."]);
    return out;
  }

  // T2. The change log has its own date column, and a trail can only be put in order
  // if its dates can be read one way.
  if (order && (order.basis === "ambiguous" || order.basis === "mixed") && order.examined) {
    out.push(["T2", "ambiguous_dates", null, "Date order unclear",
      "The change log's dates could be read day-first or month-first, so the status changes can't be put in order."]);
  } else {
    const byId = new Map(U.map((c) => [c.case_id, c]));
    let judged = 0, intact = 0, unknown = 0;
    for (const [id, t] of trails) {
      const c = byId.get(id);
      if (!c) { unknown++; continue; }
      judged++;
      const chained = t.every((x, k) => k === 0 || sameStatus(x.from, t[k - 1].to));
      const ends = c.status === undefined || sameStatus(t[t.length - 1].to, c.status);
      if (chained && ends) intact++;
    }
    if (!judged) out.push(["T2", "needs_human", null, "No matching cases",
      `None of the ${trails.size.toLocaleString()} cases in the change log is in the case export, so their trails can't be checked against it.`]);
    else {
      const v = intact / judged;
      out.push(["T2", evalThreshold(v, checkDef.T2.threshold), v, pct(v),
        `${intact.toLocaleString()} of ${judged.toLocaleString()} cases have an unbroken status trail. `
        + `${(judged - intact).toLocaleString()} have a change missing or end on a different status from the case export, so part of their time belongs to no status.`
        + (unknown ? ` ${unknown.toLocaleString()} cases in the change log aren't in the case export and weren't checked.` : "")]);
    }
  }

  // T3. The reader decides. Labels go through the same guard as every other quoted
  // value: the case export's status column decides whether status values may be quoted.
  const labels = statusLabels(trails);
  const groups = new Set((rules.status_meanings?.groups || []).map((g) => g.id));
  const decided = (l) => groups.has((status_meaning || {})[clip(l.label)]);
  const open = labels.filter((l) => !decided(l));
  const named = (ls) => (quotable("status") ? ls.slice(0, 3).map((l) => `“${clip(l.label)}”`).join(", ") : "");
  if (open.length) {
    const list = named(open);
    out.push(["T3", "needs_human", (labels.length - open.length) / labels.length,
      `${open.length} of ${labels.length} undecided`,
      `${open.length} of ${labels.length} statuses have no meaning yet${list ? `, including ${list}` : ""}. Whether a status counts as the team's time is a decision, so the reader has to make it.`]);
  } else {
    out.push(["T3", "pass", 1, `${labels.length} decided`,
      `All ${labels.length} statuses have a meaning. Every time-in-status figure depends on those choices.`]);
  }

  // T4
  const all = [...trails.values()].flat();
  const by = all.filter((x) => x.by != null && String(x.by).trim() !== "").length / all.length;
  if (by >= 0.95) out.push(["T4", "pass", by, "Changed by",
    `${pct(by)} of status changes say who or what made them.`]);
  else out.push(["T4", "warn", by, by ? pct(by) : "No changed by",
    by ? `Only ${pct(by)} of status changes say who or what made them. The rest can't be told apart from automations.`
      : "The change log doesn't say who made each change, so an automatic solve counts as the team's time."]);
  return out;
}

export function runAudit({ records, mapping, headers = null, history = null, bot = null, rules,
  source = "upload", date_order = {}, status_meaning = {} }) {
  const map = mapping;
  // Before anything is parsed: one date order per mapped date column, decided from that
  // column's values. 03/12/2026 is the third of December or the twelfth of March and the
  // value cannot say which, so the column says, or nobody does. `date_order` carries the
  // user's choice from the mapping table and wins over what was detected.
  const orders = dateOrders({ records, map, rules, scope: "case", chosen: date_order });
  // Collapse first. Every check below sees one row per case, whatever shape arrived.
  const L = collapseRows({ records, headers, map, rules, orders });
  const real = L.real;
  const U = L.cases.map((c) => deriveCase(c, { map, real, orders }));
  const n = L.rows;        // rows read from the file
  const u = U.length;      // distinct cases after collapsing

  // A field the comment rows supplied is as present as one a column supplied, so
  // `has` has to know about it: otherwise deriving the last update from comments
  // would fill the value and still leave every signal that needs it locked.
  const derivedFields = new Set();
  if (!map.last_update_at && U.some((c) => c._lastUpdateFrom)) derivedFields.add("last_update_at");
  const has = (k) => !!map[k] || derivedFields.has(k);
  // A column can be present and hold nothing. `has` answers whether the export
  // carries the field, which is not the same question as whether anything is in it,
  // and a check that reads the values to judge something else has no business
  // passing on none of them: "0 distinct reasons, 0 used fewer than 5 times" came
  // out green, and "Reasons describe customer needs" was printed about a column
  // with no reasons in it at all. A check that *measures* emptiness is different and
  // keeps its verdict: B2's whole job is the blank share, and B1's is the fill rate.
  const hasValues = (k) => has(k) && U.some((c) => real(c[k]));
  // Nearly empty is not fine either. A reason column filled on 2 of 5,083 cases is
  // enough for `hasValues`, and that was enough to print "Reasons describe customer
  // needs", to warn about sprawl across two values, and to report "100% of cases that
  // have one" from two of them. A check that judges what the values *say* needs a
  // floor; one that counts how many there are does not, which is why B1 and B2 don't
  // declare requires_values and keep their verdicts.
  const FLOOR = rules.evidence_floor || {};
  const evidence = (k) => {
    const n = has(k) ? U.filter((c) => real(c[k])).length : 0;
    return { n, share: u ? n / u : 0 };
  };
  const belowFloor = (k) => {
    const e = evidence(k);
    const minN = FLOOR.min_cases ?? 0, minS = FLOOR.min_share ?? 0;
    const shortCount = e.n < minN, shortShare = e.share < minS;
    return shortCount || shortShare ? { ...e, minN, minS, shortCount, shortShare } : null;
  };
  // Only the floor that failed. Both can, and often do, but naming both when one was
  // met tells the reader the wrong thing about their data.
  const floorWanted = (e) => (e.shortCount && e.shortShare ? `${e.minN} cases and ${pct(e.minS, 0)}`
    : e.shortCount ? `${e.minN} cases` : `${pct(e.minS, 0)} of cases`);
  // The free-text verdict, built from the rules' own template. Only counts and names
  // are substituted; nothing out of the export goes in, which is why this is safe to
  // print about a column it is refusing to quote.
  const freeTextWords = (key, e) => String(FT[key] || "")
    .replace("{field}", rules.fields[e.field].label)
    .replace("{column}", map[e.field] || "the comment rows")
    .replace("{distinct}", e.distinct.toLocaleString())
    .replace("{cases}", e.n.toLocaleString())
    .replace("{words}", e.avgWords.toFixed(1));
  // A declared date field whose column could be read either way. Only "ambiguous" and
  // "mixed" hold anything back: an ISO column has no order to settle, and a settled one
  // has been settled, so both read as resolved.
  const DO = rules.date_order || {};
  // The three a check cannot see past. "inferred" and "settled" are readable orders and
  // "unambiguous" needs none, so none of those holds anything back.
  const HELD_BACK_DATES = ["ambiguous", "mixed", "unreadable"];
  const unresolvedDate = (def) => {
    for (const k of def.requires_dates || []) {
      const o = orders[k];
      if (o && HELD_BACK_DATES.includes(o.basis)) return { field: k, ...o };
    }
    return null;
  };
  const dateWords = (key, e) => String(DO[key] || "")
    .replace("{field}", rules.fields[e.field].label)
    .replace("{column}", map[e.field] || "the comment rows")
    .replace("{examined}", e.examined.toLocaleString())
    .replace("{ambiguous}", e.ambiguous.toLocaleString())
    .replace("{values}", (e.values ?? 0).toLocaleString())
    .replace("{readable}", (e.readable ?? 0).toLocaleString())
    .replace("{from}", (e.inferred_from || []).join(" and ").toLowerCase());
  // One call per check, so the branch below reads the same at every site.
  const dateHold = (id) => {
    const e = unresolvedDate(checkDef[id]);
    if (!e) return null;
    const DISPLAY = { mixed: "Two formats", unreadable: "Unreadable", ambiguous: "Order unclear" };
    const TITLE = { mixed: "mixed_title", unreadable: "unreadable_title", ambiguous: "title" };
    return { e, outcome: "ambiguous_dates", display: DISPLAY[e.basis],
      detail: dateWords(e.basis, e),
      extra: { title_text: dateWords(TITLE[e.basis], e), ambiguous_date_field: e.field } };
  };
  // The first field a check or signal declares is a category but isn't.
  const notCategory = (def) => {
    for (const k of def.requires_category || []) { const e = freeText(k); if (e) return e; }
    return null;
  };
  // The first field a check or signal declares that doesn't clear the floor.
  const shortOn = (def) => {
    for (const k of def.requires_values || []) {
      const e = belowFloor(k);
      if (e) return { field: k, ...e };
    }
    return null;
  };
  // ---------- what a mapped column actually holds, and what may be quoted from it ----------
  // One profile per field, built from the collapsed cases. Two callers: the echo guard
  // below, which refuses to quote prose, and the free-text gate, which refuses to judge
  // prose as a category. Both ask the same question of the data, so they ask it once.
  const contentCache = new Map();
  const content = (k) => {
    if (contentCache.has(k)) return contentCache.get(k);
    const vals = [];
    for (const c of U) { const v = c[k]; if (real(v) && String(v).trim()) vals.push(String(v).trim()); }
    const n = vals.length;
    const prof = n ? {
      n, distinct: new Set(vals).size, unique: new Set(vals).size / n,
      avgWords: vals.reduce((a, v) => a + v.split(/\s+/).length, 0) / n,
      avgLen: vals.reduce((a, v) => a + v.length, 0) / n,
    } : { n: 0, distinct: 0, unique: 0, avgWords: 0, avgLen: 0 };
    contentCache.set(k, prof);
    return prof;
  };

  // A column mapped to a category field that is really free text. However it was
  // mapped -- by name, by guess or by hand -- 468 sentences are not a reason taxonomy.
  const FT = rules.category_free_text || {};
  const freeText = (k) => {
    if (!has(k) || (rules.fields[k].shape || "") !== "category") return null;
    const p = content(k);
    // Judging the shape of a column needs as many values as judging its content does,
    // and for the same reason, so it borrows the evidence floor's count rather than
    // inventing a second number. Two distinct values are 100% unique without being
    // free text, and B2 -- which has no content floor, because counting blanks is its
    // job -- reported "looks like free text" about two ordinary reason codes.
    if (p.n < (FLOOR.min_cases ?? 0)) return null;
    const wide = p.unique > (FT.max_unique_share ?? 1);
    const wordy = p.avgWords > (FT.max_avg_words ?? Infinity);
    return wide || wordy ? { field: k, ...p, wide, wordy } : null;
  };

  // ---------- the echo guard ----------
  // Nothing out of the export reaches the report except through here. The page keeps
  // its promise that the file never leaves the browser and then hands the reader a
  // report to paste elsewhere; with a prose column mapped to contact reason that
  // report carried hundreds of case summaries, names and email addresses included.
  const ECHO = rules.echo || {};
  const MAX_CHARS = ECHO.max_chars ?? 40;
  const MAX_EXAMPLES = ECHO.max_examples ?? 3;
  // May this field's values be quoted at all? Only a short repeated label may: text is
  // prose by definition, and a category column holding prose is refused outright
  // rather than clipped, because the first 40 characters of a case summary are still
  // a case summary.
  const quotable = (k) => {
    const shape = rules.fields[k]?.shape || "";
    if (shape === "text") return false;
    if (shape !== "category") return true;            // flags, numbers, dates, ids
    const p = content(k);
    return !(p.n && (p.avgWords > (FT.max_avg_words ?? Infinity) || p.avgLen > MAX_CHARS * 2));
  };
  // One value, clipped. Whitespace is collapsed first so a multi-line cell cannot
  // smuggle a paragraph past a character count.
  const clip = (v) => {
    const t = String(v ?? "").replace(/\s+/g, " ").trim();
    return t.length <= MAX_CHARS ? t : `${t.slice(0, MAX_CHARS - 1)}\u2026`;
  };
  // A quoted list: capped in length and in count, and empty when the column may not be
  // quoted. Callers must handle empty, which is the point -- there is no fallback that
  // quietly prints the values anyway.
  const examples = (k, vals) => (quotable(k) ? vals.slice(0, MAX_EXAMPLES).map(clip) : []);
  const quoted = (k, vals) => examples(k, vals).map((t) => `\u201c${t}\u201d`).join(", ");
  // Signal rows whose first cell is a value out of the export. A column the guard
  // refuses yields no rows at all: a table of clipped case summaries is the same
  // disclosure as a sentence of them, and a table of blanks is just confusing.
  const rowsOf = (k, items, build) => (quotable(k) ? items.map((x) => {
    const row = build(x);
    return [clip(row[0]), ...row.slice(1)];
  }) : []);

  // The same shortfall said as a reason rather than as a check detail, for a signal.
  const shortReason = (k, e) => {
    const label = rules.fields[k].label.toLowerCase();
    return e.n
      ? `The ${label} column has a real value on only ${e.n.toLocaleString()} of ${u.toLocaleString()} cases (${pctFloor(e.share)}), below the ${floorWanted(e)} needed to group by it.`
      : `The ${label} column is there but every value in it is blank, so there is nothing to group by.`;
  };
  // Named with its column and its counts, because the fix is to that column and the
  // reader needs to see how far short it fell rather than take "too few" on trust.
  const tooFewDetail = (e) => {
    const label = rules.fields[e.field].label;
    const where = map[e.field] ? `mapped to “${map[e.field]}”` : "derived from the comment rows";
    if (!e.n) return `${label} is ${where}, and every value is blank or a placeholder. There is nothing here to judge.`;
    return `${label} is ${where}, with a real value on ${e.n.toLocaleString()} of ${u.toLocaleString()} cases (${pctFloor(e.share)}). `
      + `Judging what the values say needs at least ${floorWanted(e)}, so there isn't enough here to judge.`;
  };

  const R = {};
  const cautions = activeCautions(rules, L);
  const checkDef = Object.fromEntries(rules.checks.map((c) => [c.id, c]));
  const set = (id, outcome, value, display, detail, extra = {}) => {
    const d = checkDef[id];
    // A check may carry its own amber title, for when "failed" would misdescribe
    // what the export holds (B11: the account and the timings are there).
    // A column with too few values gets its own title first. Neither of the others
    // can be used: both the pass title and the failure title are claims about the
    // values, and on two reasons "Reasons describe teams, not customers" is as
    // baseless as "Reasons describe customer needs".
    const title = extra.title_text ? extra.title_text
      : extra.title_from && d[extra.title_from] ? d[extra.title_from]
      : extra.too_few_field && d.too_few_title ? d.too_few_title
      : outcome === "pass" ? d.title
      : extra.conflict_cases && d.conflict_title ? d.conflict_title
      : outcome === "warn" && d.warn_title ? d.warn_title
      : d.failure_title || d.title;
    const heard = cautionsFor(cautions, d.reads);
    R[id] = { id, band: d.band, title, rule_title: d.title,
      outcome, value, display, detail, threshold: describeThreshold(d.threshold),
      ...(heard.length ? { cautions: heard } : {}), ...extra };
  };
  // Fill rates are per case, never per row: in a comment export a row count would
  // weight a case with forty comments forty times.
  const fill = (k) => (has(k) && u ? U.filter((c) => real(c[k])).length / u : null);
  const ufill = fill;

  // history: owners per case and earliest change. A log missing a key the checks read
  // is set aside here and named in C2, so nothing below counts from an empty column.
  const historyRows = history ? history.length : 0;
  const histGaps = historyGaps(history, rules);
  if (histGaps.length) history = null;
  let hist = null, histOrder = null, strangers = false;
  if (history && history.length) {
    const byCase = new Map();
    let earliest = Infinity;
    // The change log is a separate file with its own column, so it gets its own order.
    histOrder = dateOrderOf(history.map((h) => h.changed_at));
    for (const h of history) {
      const t = parseDate(h.changed_at, histOrder.order);
      if (t != null && t < earliest) earliest = t;
      if (!byCase.has(h.case_id)) byCase.set(h.case_id, []);
      byCase.get(h.case_id).push(h);
    }
    // A log that names no case in this export is another export's log, or one that
    // numbers cases differently. Counting from it reads as nothing ever moving, so it
    // is no history at all to the checks below, and C2 and C3 say why.
    if (U.some((c) => byCase.has(c.case_id))) hist = { byCase, earliest, order: histOrder };
    else strangers = true;
    if (hist) for (const c of U) {
      const ev = byCase.get(c.case_id) || [];
      const ownerMoves = ev.filter((e) => /owner|assignee/i.test(e.field)).length;
      if (c._owners == null && ev.length) c._owners = 1 + ownerMoves;
      c._toEng = ev.some((e) => /group|queue/i.test(e.field) && /engineer|tier 3|l3|escalat/i.test(e.new_value));
    }
  }

  // C1
  const core = Object.entries(rules.fields).filter(([, f]) => f.required).map(([k]) => k);
  const coreShare = core.filter(has).length / core.length;
  set("C1", evalThreshold(coreShare, checkDef.C1.threshold), coreShare, `${core.filter(has).length} of ${core.length}`,
    coreShare === 1 ? "All four core columns found." : `Missing: ${core.filter((k) => !has(k)).map((k) => rules.fields[k].label).join(", ")}.`);

  // C2
  const countCols = ["owner_changes", "group_changes", "reopen_count"].filter((k) => fill(k) > 0);
  if (histGaps.length) set("C2", "needs_human", null, "History unreadable",
    `${historyRows.toLocaleString()} change records loaded, but no column was recognised as ${histGaps.map((k) => HISTORY_WORDS[k] || k).join(", ")}. Rename those columns to case_id, changed_at, field and new_value, or the transfers can't be counted.`);
  else if (strangers) set("C2", "needs_human", null, "No matching cases",
    `${history.length.toLocaleString()} change records loaded, but none of the cases the log names is in the case export, so nothing can be counted from it. Check that both files cover the same period and use the same case ID: some systems have both a long internal ID and a short case number.`);
  else if (hist) set("C2", "pass", 1, "History file", `${history.length.toLocaleString()} change records loaded.`);
  else if (countCols.length) set("C2", "warn", 0.5, "Counts only", `Count columns present (${countCols.map((k) => rules.fields[k].label).join(", ")}) but no change log, so you know how many owners, not who or when.`);
  else set("C2", "not_in_export", 0, "Snapshot", "Each case appears only in its final state. Transfers, reopens and time spent with each team can't be seen.");

  // C3
  const c3Dates = dateHold("C3");
  if (c3Dates) set("C3", c3Dates.outcome, null, c3Dates.display, c3Dates.detail, c3Dates.extra);
  else if (strangers) set("C3", "needs_human", null, "No matching cases", "The change log names no case in this export, so it can't say what period it covers here.");
  else if (!hist) set("C3", "not_in_export", null, "No history", "No change log to measure.");
  // A change log whose dates can't be read one way has no earliest change. Formatting
  // that as a date threw, and the throw took the whole report down with it, not just C3.
  else if (!Number.isFinite(hist.earliest)) {
    const unclear = hist.order.basis === "ambiguous" || hist.order.basis === "mixed";
    set("C3", unclear ? "ambiguous_dates" : "needs_human", null, unclear ? "Date order unclear" : "Dates unreadable",
      unclear ? "The change log's dates could be read day-first or month-first, so when history starts can't be told."
        : "None of the change log's dates could be read, so when history starts can't be told.");
  } else {
    const covered = U.filter((c) => c._created != null && c._created >= hist.earliest).length / u;
    const start = new Date(hist.earliest).toISOString().slice(0, 10);
    set("C3", evalThreshold(covered, checkDef.C3.threshold), covered, pct(covered),
      `History starts ${start}. ${pct(1 - covered)} of cases were created before then and look as if they never moved.`);
  }

  // C4, at case level, which means a different measurement in each shape.
  //
  // One row per case: a repeated case ID is two rows for one case, the old measure.
  // One row per comment: the case fields repeat on every row by design, so case
  // uniqueness still holds once collapsed and resolution analysis is unaffected. What
  // can still go wrong is a dirty collapse, where a case's rows disagree about a case
  // field and one value has to be discarded. That is what is measured there.
  //
  // Rows identical in every column are dropped before either measurement. In a
  // one-row-per-case export they are also a repeated case ID, so they count. In a
  // comment export they do not: they are reported in what was read and raise a
  // caution on anything read from comment text or counts, and nothing more.
  const comments = L.shape === "one_row_per_comment";
  const conflictCases = L.conflict_cases;
  const ident = comments ? null : unidentifiedRows(L.cases, n);
  const c4Value = comments ? (u ? conflictCases / u : 0) : ident.share;
  // Identical rows are dropped in either shape, but they mean opposite things: in a
  // one-row-per-case export they are the repeated case ID being measured, and in a
  // comment export they are a thinned comment log and nothing to do with the cases.
  const dropNote = !L.duplicate_rows ? ""
    : comments
      ? ` ${plural(L.duplicate_rows, "row")} identical in every column ${L.duplicate_rows === 1 ? "was" : "were"} dropped before this was measured. They thin the comment log, not the cases, so they don't count here; what was read says how many.`
      : ` ${plural(L.duplicate_rows, "row")} identical in every column ${L.duplicate_rows === 1 ? "was" : "were"} dropped before this was measured.`;
  const c4Detail = comments
    ? `${L.multi_row_cases.toLocaleString()} cases span more than one row: this export is one row per comment, not per case, and was collapsed before these checks ran. ` +
      (L.conflicts.length
        ? `${plural(conflictCases, "case")} ${conflictCases === 1 ? "has" : "have"} rows that disagree about a case field (${L.conflicts.map((c) => `${c.label.toLowerCase()} on ${c.cases.toLocaleString()}`).join(", ")}), so the collapse kept one value and dropped the rest.`
        : "Every case's rows agree on every case-level field, so the collapse is clean and each case is counted once.") + dropNote
    : ([ident.repeated ? `${plural(ident.repeated, "row")} ${ident.repeated === 1 ? "shares" : "share"} a case ID with another row` : "",
        ident.blank ? `${plural(ident.blank, "row")} ${ident.blank === 1 ? "carries" : "carry"} no case ID, so nothing tells ${ident.blank === 1 ? "it apart from another" : "them apart"}` : "",
       ].filter(Boolean).join(", and ") || "No repeated case IDs") + "." + dropNote;
  set("C4", has("case_id") ? evalThreshold(c4Value, checkDef.C4.threshold) : "not_in_export", c4Value, pct(c4Value, 1), c4Detail,
    { shape: L.shape, duplicate_rows: L.duplicate_rows, conflict_cases: conflictCases, rows: n, cases: u,
      ...(L.conflicts.length ? { conflict_fields: L.conflicts.map((c) => c.field),
        conflict_labels: L.conflicts.map((c) => c.label), fix: checkDef.C4.conflict_fix } : {}) });

  // B1
  const routing = ["owner", "group", "reason"].filter(has);
  if (!routing.length) set("B1", "not_in_export", null, "Not found", "No owner, group or reason column.");
  else {
    const fills = routing.map((k) => [k, ufill(k)]);
    const worst = fills.reduce((a, b) => (b[1] < a[1] ? b : a));
    set("B1", evalThreshold(worst[1], checkDef.B1.threshold), worst[1], pct(worst[1]),
      fills.map(([k, v]) => `${rules.fields[k].label} ${pct(v)}`).join(" · ") + ` real values. Lowest: ${rules.fields[worst[0]].label.toLowerCase()}.`);
  }

  // reason profile
  const reasonCounts = new Map();
  if (has("reason")) for (const c of U) { const v = (c.reason || "").trim(); reasonCounts.set(v, (reasonCounts.get(v) || 0) + 1); }
  const realReasons = [...reasonCounts].filter(([v]) => real(v));

  // B2
  const b2Free = has("reason") ? notCategory(checkDef.B2) : null;
  if (!has("reason")) set("B2", "not_in_export", null, "No reason", "No contact reason column.");
  else if (b2Free) set("B2", "free_text", null, "Free text", freeTextWords("text", b2Free),
    { title_text: freeTextWords("title", b2Free), free_text_field: b2Free.field });
  else {
    const catchAll = U.filter((c) => !real(c.reason)).length / u;
    // The catch-all labels are placeholders by construction, so they are the one thing
    // here safe to name -- and they still go through the guard, because "safe by
    // construction" is how the other twelve sites were justified too.
    const top = [...reasonCounts].filter(([v]) => !real(v)).sort((a, b) => b[1] - a[1]);
    const named = examples("reason", top.map(([v]) => v || "(blank)"))
      .map((t, i) => `\u201c${t}\u201d ${pct(top[i][1] / u)}`).join(", ");
    set("B2", evalThreshold(catchAll, checkDef.B2.threshold), catchAll, pct(catchAll),
      `${pct(catchAll)} of cases sit in blank or catch-all reasons${named ? `: ${named}` : ""}.`);
  }

  // B3 near-duplicates
  const nearDups = [];
  const b3Short = has("reason") ? shortOn(checkDef.B3) : null;
  const b3Free = has("reason") && !b3Short ? notCategory(checkDef.B3) : null;
  if (b3Short) set("B3", "too_few", null, plural(b3Short.n, "reason"), tooFewDetail(b3Short), { too_few_field: b3Short.field });
  else if (b3Free) set("B3", "free_text", null, "Free text", freeTextWords("text", b3Free),
    { title_text: freeTextWords("title", b3Free), free_text_field: b3Free.field });
  else if (has("reason")) {
    const names = realReasons.map(([v]) => v);
    for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++)
      if (nearDuplicate(names[a], names[b])) nearDups.push([names[a], names[b]]);
    const rare = realReasons.filter(([, k]) => k < 5).length;
    const tail = realReasons.length ? rare / realReasons.length : 0;
    const shape = nearDups.length === 0 && tail < 0.2 ? "pass" : nearDups.length <= 3 ? "warn" : "fail";
    // The count is judged on its own and the worse of the two stands: an even spread
    // over hundreds of codes has neither duplicates nor a rare tail to catch it.
    const sprawl = evalThreshold(realReasons.length, checkDef.B3.sprawl);
    const RANK = { pass: 0, warn: 1, fail: 2 };
    const outcome = RANK[sprawl] > RANK[shape] ? sprawl : shape;
    // Both the sentence and the `pairs` extra are capped. The extra mattered most: it
    // was raw, uncapped, and invisible in the page, so it reached the clipboard
    // without ever being seen on screen.
    const shown = nearDups.slice(0, MAX_EXAMPLES)
      .map(([x, y]) => [clip(x), clip(y)]).filter(() => quotable("reason"));
    const pairText = shown.length
      ? `Near-duplicates: ${shown.map(([x, y]) => `\u201c${x}\u201d / \u201c${y}\u201d`).join(", ")}${nearDups.length > shown.length ? `, and ${nearDups.length - shown.length} more` : ""}. `
      : nearDups.length ? `${plural(nearDups.length, "near-duplicate pair")} found. ` : "";
    set("B3", outcome, nearDups.length, `${nearDups.length} pairs`,
      `${realReasons.length} distinct reasons${sprawl === "pass" ? "" : `, more than ${checkDef.B3.sprawl.pass} for an agent to choose between`}. ${pairText}${rare} used fewer than 5 times.`,
      { pairs: shown, pairs_found: nearDups.length });
  } else set("B3", "not_in_export", null, "No reason", "No contact reason column.");

  // B12, reasons that hold several problems. Gated like B3, then its own function.
  const b12Dates = dateHold("B12");
  const b12Short = has("reason") ? shortOn(checkDef.B12) : null;
  const b12Free = has("reason") && !b12Short ? notCategory(checkDef.B12) : null;
  if (!has("reason")) set("B12", "not_in_export", null, "No reason", "No contact reason column.");
  else if (b12Short) set("B12", "too_few", null, plural(b12Short.n, "reason"), tooFewDetail(b12Short), { too_few_field: b12Short.field });
  else if (b12Free) set("B12", "free_text", null, "Free text", freeTextWords("text", b12Free),
    { title_text: freeTextWords("title", b12Free), free_text_field: b12Free.field });
  else if (b12Dates) set("B12", b12Dates.outcome, null, b12Dates.display, b12Dates.detail, b12Dates.extra);
  else if (!has("closed_at")) set("B12", "not_in_export", null, "No close date", "No closed date, so resolve times can't be compared.");
  else for (const a of overloadedReasons({ U, real, quotable, clip, def: checkDef.B12, pct, plural, maxExamples: MAX_EXAMPLES })) set(...a);

  // B4. Held back on an unclear order rather than run: with the dates unread every
  // closed case looks as if it has no closing date, and B4 would report the whole
  // column as impossible when the fault is that nobody has said how to read it.
  const b4Dates = dateHold("B4");
  if (b4Dates) set("B4", b4Dates.outcome, null, b4Dates.display, b4Dates.detail, b4Dates.extra);
  else {
    const bad = U.filter((c) => (c._created != null && c._closed != null && c._closed < c._created) ||
      (has("status") && c._isClosed && c._closed == null) || (has("status") && !c._isClosed && c._closed != null)).length;
    const badShare = u ? bad / u : 0;
    set("B4", evalThreshold(badShare, checkDef.B4.threshold), badShare, pct(badShare, 1), `${bad} cases with impossible or contradictory dates.`);
  }

  // B5
  set("B5", fill("wait_time") > 0.5 ? "pass" : "needs_human", fill("wait_time"), fill("wait_time") > 0.5 ? "Wait field" : "No wait field",
    fill("wait_time") > 0.5 ? "Customer wait time is recorded, so resolution time can be split into waiting and working."
      : "Check how your helpdesk defines resolution time. If it includes time waiting on the customer, 'slow' may not mean slow.");

  // B6
  if (has("reopen_count") && has("follow_up_of")) set("B6", "pass", 1, "Linked", "Reopen counts and follow-up links present.");
  else if (has("reopen_count")) set("B6", "warn", 0.5, "Count only", "Reopen counts present, but follow-up cases aren't linked to their originals, so repeat contacts after closure are missed.");
  else set("B6", "not_in_export", null, "Not found", "No reopen information in this export.");

  // B7
  if (!has("escalated")) set("B7", "not_in_export", null, "No flag", "No escalation flag column.");
  else {
    const rate = U.filter((c) => truthy(c.escalated)).length / u;
    if (hist) {
      const moved = U.filter((c) => c._toEng).length / u;
      const ok = moved === 0 || rate >= moved / 4;
      set("B7", ok ? "pass" : "fail", rate, pct(rate, 1),
        `Flag set on ${pct(rate, 1)} of cases, but history shows ${pct(moved, 1)} moving to engineering. ${ok ? "" : "The flag misses most escalations."}`);
    } else set("B7", rate < 0.01 ? "needs_human" : "pass", rate, pct(rate, 1),
      rate < 0.01 ? `Flag set on only ${pct(rate, 1)} of cases. Without history it's impossible to tell whether escalations are rare or the flag is ignored.` : `Flag set on ${pct(rate, 1)} of cases.`);
  }

  // B8
  const closedU = U.filter((c) => c._isClosed);
  if (!has("csat_score")) set("B8", "not_in_export", null, "No survey", "No survey score column.");
  else {
    // A survey sent and not answered ("offered") is not a score, and was counted as one.
    const cov = closedU.length ? closedU.filter((c) => real(c.csat_score) && !csatUnanswered(c.csat_score, rules)).length / closedU.length : 0;
    set("B8", evalThreshold(cov, checkDef.B8.threshold), cov, pct(cov), `${pct(cov)} of closed cases carry a survey score. Satisfied customers respond more, so treat averages as flattering.`);
  }

  // B9
  const acc = ufill("account_id");
  set("B9", acc == null ? "not_in_export" : evalThreshold(acc, checkDef.B9.threshold), acc, pct(acc), acc == null ? "No account column." : `${pct(acc)} of cases link to an account.`);

  // B10
  const strat = Math.max(ufill("account_size") ?? 0, ufill("segment") ?? 0);
  const stratCols = ["account_size", "segment"].filter(has).map((k) => rules.fields[k].label.toLowerCase());
  set("B10", stratCols.length ? evalThreshold(strat, checkDef.B10.threshold) : "not_in_export", strat, stratCols.length ? pct(strat) : "None",
    stratCols.length ? `Can control for ${stratCols.join(" and ")}.` : "No account size or product field, so case-volume effects can't be separated from real drivers.");

  // AI1
  const junk = new Set(rules.junk_text);
  const usable = (s) => s && !junk.has(s.toLowerCase().trim()) && s.trim().split(/\s+/).length >= 5;
  // Comment bodies are customer wording too, and in a comment export they are
  // usually the only place the customer's own words survive.
  const hasText = has("subject") || has("description") || has("comment_body");
  if (!hasText) set("AI1", "not_in_export", null, "No text", "No subject, description or comment body column.");
  else {
    const viaComment = U.filter((c) => !usable(c.subject) && !usable(c.description) && usable(c._commentText)).length;
    const share = U.filter((c) => usable(c.subject) || usable(c.description) || usable(c._commentText)).length / u;
    set("AI1", evalThreshold(share, checkDef.AI1.threshold), share, pct(share),
      `${pct(share)} of cases have usable customer wording.` +
      (viaComment ? ` ${viaComment.toLocaleString()} of them only in the comment text, not in the subject or description.` : ""));
  }

  // AI2
  if (!has("reason")) set("AI2", "not_in_export", null, "No reason", "No contact reason column.");
  else if (shortOn(checkDef.AI2)) { const e = shortOn(checkDef.AI2);
    set("AI2", "too_few", null, plural(e.n, "reason"), tooFewDetail(e), { too_few_field: e.field }); }
  else if (notCategory(checkDef.AI2)) { const e = notCategory(checkDef.AI2);
    set("AI2", "free_text", null, "Free text", freeTextWords("text", e),
      { title_text: freeTextWords("title", e), free_text_field: e.field }); }
  else {
    const words = rules.team_words;
    const teamy = (v) => words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(v));
    const tv = realReasons.filter(([v]) => teamy(v));
    const share = tv.reduce((s, [, k]) => s + k, 0) / u;
    // This sentence quoted every team-type value it found, at whatever length they
    // came. A prose cell containing the word "team" was reproduced in full, and with
    // hundreds of them the detail string became the export.
    const named = quoted("reason", tv.map(([v]) => v));
    const more = tv.length > MAX_EXAMPLES ? `, and ${tv.length - MAX_EXAMPLES} more` : "";
    set("AI2", evalThreshold(share, checkDef.AI2.threshold), share, pct(share),
      !tv.length ? "Reasons describe customer needs."
        : named ? `${pct(share)} of cases use team-type reasons: ${named}${more}.`
        : `${pct(share)} of cases use team-type reasons, across ${plural(tv.length, "value")}.`);
  }

  // AI3. Telling someone to sample cases from similar-sounding reasons is useless
  // advice when the reason column is empty, so it says what to fix instead.
  const ai3Short = has("reason") ? shortOn(checkDef.AI3) : null;
  if (ai3Short) set("AI3", "too_few", null, plural(ai3Short.n, "reason"), tooFewDetail(ai3Short), { too_few_field: ai3Short.field });
  else if (has("reason") && notCategory(checkDef.AI3)) { const e = notCategory(checkDef.AI3);
    set("AI3", "free_text", null, "Free text", freeTextWords("text", e),
      { title_text: freeTextWords("title", e), free_text_field: e.field }); }
  else {
    const shown = quotable("reason")
      ? nearDups.slice(0, MAX_EXAMPLES).map(([x, y]) => `\u201c${clip(x)}\u201d / \u201c${clip(y)}\u201d`).join(", ")
      : "";
    set("AI3", has("reason") ? "needs_human" : "not_in_export", null, "Review",
      shown ? `Start with the near-duplicates found: ${shown}. Then sample cases from similar reasons.`
        : nearDups.length ? `Start with the ${plural(nearDups.length, "near-duplicate pair")} the report found, then sample cases from similar reasons.`
        : "Sample cases from similar-sounding reasons and check they really differ.");
  }

  // AI4
  if (!has("resolution_note") && !has("linked_article")) set("AI4", "not_in_export", null, "Not found", "No resolution note or article column.");
  else {
    const share = closedU.filter((c) => real(c.resolution_note) || real(c.linked_article)).length / Math.max(1, closedU.length);
    set("AI4", evalThreshold(share, checkDef.AI4.threshold), share, pct(share), `${pct(share)} of closed cases record how they were solved.`);
  }

  // AI5
  const teamyR = (v) => rules.team_words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(v));
  const needReasons = realReasons.filter(([v]) => !teamyR(v)).sort((a, b) => b[1] - a[1]);
  const needTotal = needReasons.reduce((s, [, k]) => s + k, 0);
  // An empty reason column and a column of nothing but team-type reasons both leave
  // nothing to measure, but they are different problems with different fixes.
  const ai5Short = has("reason") ? shortOn(checkDef.AI5) : null;
  const ai5Free = has("reason") && !ai5Short ? notCategory(checkDef.AI5) : null;
  if (ai5Short) set("AI5", "too_few", null, plural(ai5Short.n, "reason"), tooFewDetail(ai5Short), { too_few_field: ai5Short.field });
  else if (ai5Free) set("AI5", "free_text", null, "Free text", freeTextWords("text", ai5Free),
    { title_text: freeTextWords("title", ai5Free), free_text_field: ai5Free.field });
  else if (!needTotal) set("AI5", has("reason") ? "needs_human" : "not_in_export", null, "n/a", "No usable reasons to measure.");
  else {
    const top10 = needReasons.slice(0, 10).reduce((s, [, k]) => s + k, 0) / needTotal;
    set("AI5", evalThreshold(top10, checkDef.AI5.threshold), top10, pct(top10), `The ten most common customer-need reasons hold ${pct(top10)} of cases that have one.`);
  }

  // AI6
  const dates = U.map((c) => c._created).filter((x) => x != null);
  const months = dates.length ? Math.max(1, (maxOf(dates) - minOf(dates)) / (30.44 * DAY)) : 1;
  const ec = has("channel") ? U.filter((c) => /mail|chat/i.test(c.channel || "")).length : u;
  const perMonth = ec / months;
  const ai6Dates = dateHold("AI6");
  if (ai6Dates) set("AI6", ai6Dates.outcome, null, ai6Dates.display, ai6Dates.detail, ai6Dates.extra);
  else {
    // The minimums come from the rules, and the wording names no vendor: the source is
    // cited under the check, and "most vendors publish nothing" is the actual finding.
    const A6 = checkDef.AI6.params;
    set("AI6", u >= A6.min_history_cases && perMonth >= A6.min_monthly_email_chat ? "pass" : "warn", u, `${u.toLocaleString()} cases`,
      `${u.toLocaleString()} cases, about ${Math.round(perMonth).toLocaleString()} email or chat a month. The largest minimums a vendor has published are ${A6.min_history_cases.toLocaleString()}+ historical and ${A6.min_monthly_email_chat.toLocaleString()}+ a month; most vendors publish nothing, so ask.`);
  }

  // B11. Judges the bot conversations export, not the case export: can a claimed
  // resolution be reached from the conversation to the cases that followed it?
  // The wording of every outcome is the rules' own, reported verbatim.
  const botRows = bot && bot.records ? bot.records : [];
  const botHas = (k) => !!(bot && bot.mapping && bot.mapping[k] && botRows.length);
  const b11Words = (o) => (checkDef.B11.outcomes || {})[o] || "";
  // How many conversations this file marks as a resolution the bot claimed. Counted
  // here and not in the audit below, which is handed B11's verdict and so cannot
  // inform it. Without this, B11 passed on the case export loaded into the bot slot:
  // bot-scope matching had found a column for bot_linked_cases, which was all the
  // green path asked for, and nobody checked there was anything to audit.
  const botClaimed = bot && bot.mapping && bot.mapping.bot_claimed_resolved
    ? botRows.filter((r) => truthy(String(r[bot.mapping.bot_claimed_resolved] ?? ""))).length : 0;
  const botSameFile = looksLikeSameFile(records, headers, bot);
  // The basis the audit runs on. Named here rather than read back off B11's outcome,
  // because B11's amber now covers two different things and only one of them is a
  // conversation export that could be matched by account and timing.
  let b11Basis = "none";
  if (!botRows.length) set("B11", "not_in_export", null, "No bot export", b11Words("not_in_export"));
  else if (botSameFile) set("B11", "warn", 0, "Same file", b11Words("same_file"),
    { title_from: "same_file_title", bot_same_as_cases: true });
  else if (!botClaimed) set("B11", "too_few", 0, "0 claimed", b11Words("too_few"),
    { title_from: "too_few_title", bot_conversations: botRows.length, bot_claimed: 0 });
  else if (botHas("bot_linked_cases")) { b11Basis = "case_links"; set("B11", "pass", 1, "Case links", b11Words("pass")); }
  else if (botHas("account_id") && botHas("bot_started_at") && botHas("bot_ended_at")) {
    b11Basis = "account_and_timing";
    set("B11", "warn", 0.5, "Account and timings", b11Words("warn"));
  }
  else set("B11", "not_in_export", 0, "Not found", b11Words("not_in_export"));

  // Checks defined in the rules but not computed by this engine version. Without an
  // entry here the uses loop below dereferences undefined.
  // Time in each status, from the change log's status rows.
  const trails = statusTrails(history, histOrder ? histOrder.order : null);
  for (const a of statusChecks({ history, trails, order: histOrder, U, fill, status_meaning,
    quotable, clip, rules, checkDef, pct })) set(...a);
  // The picker's list: every status, clipped, with the suggestion it starts from.
  // Empty when the status column may not be quoted, so the page offers no picker
  // rather than printing values the guard refused.
  const status_labels = quotable("status") ? statusLabels(trails).slice(0, 40).map((l) => ({
    label: clip(l.label), cases: l.cases, suggested: suggestStatusMeaning(l.label, rules) })) : [];

  for (const c of rules.checks) if (!R[c.id]) set(c.id, "needs_human", null, "Not yet", "This engine version doesn't run this check yet.");

  // ---------- the resolution audit ----------
  const botOrders = botRows.length && bot.mapping
    ? dateOrders({ records: botRows, map: bot.mapping, rules, scope: "bot", chosen: date_order })
    : {};
  const resolution_audit = resolutionAudit({ bot, botRows, U, byIdKey: has("case_id"), rules, basis: b11Basis, real, orders: botOrders });
  // Do the two files' clocks agree on whether they name a zone? All, some or none of a
  // column's values: "some" is its own answer, because a half-zoned column is already
  // not comparable with itself.
  const zoneOf = (o) => (!o || !o.values ? null : o.with_zone === o.values ? "zoned" : o.with_zone ? "mixed" : "unzoned");
  if (resolution_audit.available) {
    const clock = { bot: zoneOf(botOrders.bot_ended_at), cases: zoneOf(orders.created_at) };
    clock.comparable = clock.bot == null || clock.cases == null ? null : clock.bot === clock.cases && clock.bot !== "mixed";
    resolution_audit.clock = clock;
    if (clock.comparable === false) resolution_audit.clock_caution = (rules.resolution_audit || {}).clock_caution || null;
  }

  // ---------- can it carry an audit? ----------
  const audit_readiness = auditReadiness({ bot, botRows, sameFile: botSameFile, botOrders, U, map, orders, rules, real });

  // ---------- uses ----------
  // A use may need a file beyond the case export. It still reports its verdict
  // when that file is absent, so the question stays visible, but it is left out of
  // the fix-first weighting below: a missing second file isn't a flaw in this one.
  const fileSupplied = (f) => (f === "bot" ? botRows.length > 0 : true);
  // too_few ranks with needs_human: it holds a use back from green without being a
  // verdict on the export, and it maps to "can't tell yet" below rather than to amber
  // "usable with care", which would be too generous about data nothing can be read from.
  const rank = { pass: 0, warn: 1, needs_human: 1, too_few: 1, free_text: 1, ambiguous_dates: 1, fail: 2, not_in_export: 2 };

  // A dirty collapse is a fault in named fields, so it holds back only the uses whose
  // numbers come from one of them. A conflict in follow_up_of says nothing about how
  // long cases took to resolve, and turning resolution time red for it sends people to
  // fix the wrong thing. The use's fields are the union of what its checks read, so
  // this follows the rules rather than a second list that could disagree with them.
  const conflictFields = new Set(L.conflicts.map((c) => c.field));
  const readsConflicted = (ids) => ids.some((id) =>
    (checkDef[id].reads_fields || []).some((f) => conflictFields.has(f)));
  // How far a conflict reaches into one use, in proportion to how the use uses the
  // field. Required check reads it: the use's own numbers are wrong, so C4 stands and
  // the use can go red. Only an optional check reads it: context is unreliable but the
  // headline isn't, so amber. Nothing reads it: C4 is set aside for this use entirely.
  // C4 itself is excluded from the test, because it reads the case ID and the case ID
  // is the key the rows were grouped by, so it cannot be one of the conflicts.
  const reach = (us) => {
    const all = [...us.required, ...us.optional];
    if (!conflictFields.size || !all.includes("C4")) return null;
    // A repeated or blank case ID is not field-scoped: that is the cases themselves,
    // and every use reads the cases. Only a dirty collapse is scoped.
    if (!R.C4.conflict_cases || rank[R.C4.outcome] === 0) return null;
    if (readsConflicted(us.required.filter((id) => id !== "C4"))) return null;
    return { setAside: true, soft: readsConflicted(us.optional.filter((id) => id !== "C4")) };
  };

  // What a use's own checks needed values in and didn't get enough of. A verdict
  // assembled from checks that each say "can't be judged" should say why on the use
  // itself: an AI readiness panel next to a full comment-text column gives no hint
  // that the reason column it groups by holds two values. Both halves are named,
  // because "no reason" alone reads as if nothing is in the export at all.
  //
  // Driven by the checks' own requires_values, not by every field they read: B8 reads
  // csat_score to measure how many cases carry a score, and a note saying that column
  // is thin would be repeating B8's answer back as a fault.
  const shortNote = (us) => {
    const ids = us.required.concat(us.optional || []);
    const declared = [...new Set(ids.flatMap((id) => checkDef[id].requires_values || []))];
    const short = declared.map((k) => [k, belowFloor(k)]).filter(([, e]) => e);
    if (!short.length) return {};
    const label = (k) => rules.fields[k].label.toLowerCase();
    const list = (a) => a.map(label).join(", ").replace(/, ([^,]*)$/, " and $1");
    const reads = [...new Set(ids.flatMap((id) => checkDef[id].reads_fields || []))];
    const held = reads.filter((k) => rules.fields[k].shape === "text" && hasValues(k));
    const lead = held.length ? `The ${list(held)} ${held.length > 1 ? "columns are" : "column is"} there, but ` : "";
    const keys = short.map(([k]) => k);
    const one = keys.length === 1;
    const body = one
      ? `${list(keys)} field has a real value on only ${short[0][1].n.toLocaleString()} of ${u.toLocaleString()} cases, too little to judge from`
      : `${list(keys)} fields hold too little to judge: ${short.map(([k, e]) => `${label(k)} on ${e.n.toLocaleString()}`).join(", ")} of ${u.toLocaleString()} cases`;
    return { too_few_fields: keys, too_few_note: `${lead}${lead ? "the" : "The"} ${body}.` };
  };
  const uses = rules.uses.map((us) => {
    const scoped = reach(us);
    const at = (id) => (scoped && scoped.setAside && id === "C4" ? { ...R[id], outcome: "pass" } : R[id]);
    const req = us.required.map(at);
    const worst = req.reduce((a, b) => (rank[b.outcome] > rank[a.outcome] ? b : a));
    let outcome = worst.outcome === "needs_human" ? "warn"
      : ["too_few", "free_text", "ambiguous_dates"].includes(worst.outcome) ? "needs_human" : worst.outcome;
    const optBad = us.optional.map(at).filter((c) => rank[c.outcome] >= 1);
    if (outcome === "pass" && optBad.length) outcome = "warn";
    // Matching returns by timing alone isn't implemented, so the audit returns
    // can't tell for every conversation. That is this tool's limit, not a flaw in
    // the export, so it reports "needs a human" rather than amber "usable with care".
    if (us.id === "resolution_audit" && resolution_audit.basis === "account_and_timing") outcome = "needs_human";
    // A file with no claimed resolutions, or the case export uploaded twice, is not a
    // judgement on the bot export: there isn't one yet. "Usable with care" would be
    // read as a verdict on data the audit never saw.
    if (us.id === "resolution_audit" && (R.B11.bot_same_as_cases || R.B11.outcome === "too_few")) outcome = "needs_human";
    // A conflict only an optional check reads costs the use its green, never its verdict.
    if (scoped && scoped.soft && outcome === "pass") outcome = "warn";
    const blockers = req.filter((c) => rank[c.outcome] >= 1).concat(outcome !== "fail" && outcome !== "not_in_export" ? optBad : []);
    if (scoped && scoped.soft && !blockers.includes(R.C4)) blockers.push(R.C4);
    return { id: us.id, title: us.title, outcome, blockers: blockers.map((c) => c.id),
      // Said plainly on the use, because "not held back by C4" is only trustworthy if
      // the reason it was set aside is visible next to the verdict.
      ...(scoped && scoped.setAside ? { conflicts_set_aside: [...conflictFields], conflicts_are_context_only: !!scoped.soft } : {}),
      ...shortNote(us),
      ...(us.needs_file ? { needs_file: us.needs_file, file_supplied: fileSupplied(us.needs_file) } : {}) };
  });
  const useById = Object.fromEntries(uses.map((x) => [x.id, x]));

  // ---------- signals ----------
  const signals = rules.signals.map((s) => computeSignal(s, { R, useById, has, hasValues, belowFloor, shortReason,
    freeText, freeTextWords, quotable, clip, rowsOf, orders, dateWords, U, real, rules, hist, cautions }));

  // ---------- fix first ----------
  const blockCount = {};
  for (const us of uses) {
    if (us.needs_file && !us.file_supplied) continue;
    for (const id of us.blockers) blockCount[id] = (blockCount[id] || 0) + (rank[R[id].outcome] === 2 ? 2 : 1);
  }
  const fixFirst = Object.entries(blockCount).filter(([id]) => R[id].outcome !== "needs_human" || blockCount[id] > 1)
    .sort((a, b) => b[1] - a[1] || rank[R[b[0]].outcome] - rank[R[a[0]].outcome]).slice(0, 3).map(([id]) => id);

  // ---------- drivers ----------
  const drivers = computeDrivers({ U, has, real, rules, cautions });

  const load = summariseLoad(L, U, rules);

  return {
    // build is the commit the page was deployed from, so a pasted report says which
    // build produced it. Read off the rules object like the rules version, which keeps
    // the engine a pure function of its inputs; the deploy workflow puts it there.
    meta: { version: String(rules.meta.version), rules_status: rules.meta.status,
      build: rules.meta.build || "unstamped", source,
      rows: n, cases: u, shape: L.shape, history_rows: historyRows, bot_rows: botRows.length,
      bot_claimed: botRows.length ? botClaimed : null, bot_same_as_cases: botSameFile,
      generated: new Date().toISOString() },
    load,
    checks: R, uses, signals, fixFirst, drivers, audit_readiness, resolution_audit, cautions, status_labels,
    vendor_questions: rules.vendor_questions,
  };
}

// ---------- the resolution audit ----------
// For conversations the bot claimed it resolved, what happened next? Three answers
// only: contradicted, not contradicted, and can't tell. "Not contradicted" is
// silence, never success; the disclaimer carried in the result says so.
//
// Every parameter comes from rules.resolution_audit.params. There is deliberately
// no parameter for where returns begin: they begin where the escalation window
// ends, so no same-theme case can land between the two and be banked as silence.
// Is the file in the bot slot the same file as the case export? Compared on structure
// and on the values of three rows rather than every cell: enough to catch the mistake
// that actually happens, which is uploading the case export into both slots. Bot-scope
// matching will happily find a column for every bot field in a case export, so without
// this the audit reports on cases as though they were conversations.
export function looksLikeSameFile(records, headers, bot) {
  if (!bot || !bot.records || !bot.records.length || !records || !records.length) return false;
  if (bot.records === records) return true;
  const ch = headers && headers.length ? headers : Object.keys(records[0]);
  const bh = bot.headers && bot.headers.length ? bot.headers : Object.keys(bot.records[0]);
  if (bh.length !== ch.length || bh.some((h, i) => h !== ch[i])) return false;
  if (bot.records.length !== records.length) return false;
  const row = (r) => ch.map((h) => String(r[h] ?? "")).join("\u0000");
  for (const i of [0, records.length >> 1, records.length - 1])
    if (row(records[i]) !== row(bot.records[i])) return false;
  return true;
}

// ---------- can this export carry an audit? ----------
// An audit of claimed resolutions looks for five things afterwards. A column that isn't
// there and a customer who never came back give the same zero, so each of the five gets
// its own verdict on whether this export could show it at all. Nothing here says what an
// audit would find, and nothing adds the five up.
//
// Each question gathers notes: what was found, how far it gets you, and what is missing.
// The verdict is the worst note, so a green one has nothing against it.
const NOTE_RANK = { pass: 0, warn: 1, too_few: 2, needs_human: 2, ambiguous_dates: 2, fail: 3, not_in_export: 4 };
// Does this value carry a time of day? A date on its own reads as midnight, which puts
// a handover five minutes later a day out.
const hasClock = (v) => /\d:\d\d/.test(String(v)) || epochMs(String(v).trim()) != null;

export function auditReadiness({ bot, botRows, sameFile = false, botOrders = {}, U, map, orders = {}, rules, real }) {
  const spec = rules.audit_readiness, P = spec.params, W = rules.resolution_audit.params;
  const minN = (rules.evidence_floor || {}).min_cases ?? 30;
  const days = [...W.return_windows_days].sort((a, b) => a - b);
  const longest = days[days.length - 1], minutes = W.escalation_within_minutes;
  const words = (t) => t.replace("{days}", longest).replace("{minutes}", minutes);
  const supplied = botRows.length > 0 && !sameFile;
  const n = (x) => x.toLocaleString();
  const finish = (def, notes) => {
    const outcome = notes.reduce((a, b) => (NOTE_RANK[b.outcome] > NOTE_RANK[a] ? b.outcome : a), "pass");
    return { id: def.id || "claim", title: def.title, ...(def.short ? { short: def.short } : {}), outcome,
      detail: notes.map((x) => x.text).join(" "), needs: outcome === "pass" ? null : words(def.needs) };
  };
  const note = (outcome, text) => ({ outcome, text });

  // What the case export brings, whatever the bot file turns out to hold.
  const idOf = (v) => String(v ?? "").trim().toLowerCase();
  const people = new Set(U.map((c) => c.contact_id).filter(real).map(idOf).filter(Boolean));
  const typed = U.filter((c) => c._comments.some((m) => m._at != null && real(m.author_type) && m.author_type));

  // No bot file: nothing to judge, but half the answer is already in the case export,
  // and knowing it before asking a vendor for the other half saves a round trip.
  if (!supplied) {
    const half = {
      returning: people.size ? "This case export has a contact ID, so the bot file needs the same one."
        : "This case export has no contact ID, so the bot file would have to carry the IDs of the cases that followed.",
      human_reply: typed.length ? "This case export has dated comments that say who wrote them."
        : "This case export has no dated comments saying who wrote them, so a reply can't be seen whatever the bot file holds.",
      reopened: "This comes from the bot file alone.", low_rating: "This comes from the bot file alone.",
      escalated: "A yes or no in the bot file is enough.",
    };
    return { supplied: false, same_file: sameFile, disclaimer: spec.disclaimer, claim: null,
      signals: spec.signals.map((s) => ({ id: s.id, title: s.title, short: s.short, outcome: "not_in_export",
        detail: half[s.id], needs: words(s.needs) })) };
  }

  const bm = bot.mapping || {};
  const val = (r, k) => (bm[k] ? String(r[bm[k]] ?? "").trim() : "");
  const isFlag = (v) => /^(y|yes|true|1|t|n|no|false|0|f)$/i.test(v);

  // ---------- the claim ----------
  const claims = botRows.map((r) => val(r, "bot_claimed_resolved")).filter(real).filter(Boolean);
  const claimed = botRows.filter((r) => truthy(val(r, "bot_claimed_resolved")));
  const claimNotes = [];
  if (!bm.bot_claimed_resolved) claimNotes.push(note("not_in_export", "No column says which conversations the bot counts as resolved, so there is nothing to audit."));
  else if (!claims.length) claimNotes.push(note("too_few", "The claimed-resolution column is there but every value is blank."));
  // Vendors export a state with several values, not a yes or no. That can carry an
  // audit; it can't be counted here until somebody says which states are the claim.
  else if (claims.filter(isFlag).length / claims.length < P.fill.warn) {
    const states = new Set(claims.map(idOf)).size;
    claimNotes.push(note("needs_human", `The claim column holds ${plural(states, "different value")} rather than yes or no. It can carry an audit once you decide which of them count as resolved. This tool reads only yes or no, so change the column to that before running the audit here.`));
  } else if (!claimed.length) claimNotes.push(note("too_few", "No conversation is marked as resolved by the bot."));
  else claimNotes.push(note(claimed.length < minN ? "too_few" : "pass", `${n(claimed.length)} of ${plural(botRows.length, "conversation")} ${claimed.length === 1 ? "is" : "are"} marked as resolved by the bot${claimed.length < minN ? `, below the ${minN} needed to judge anything from` : ""}.`));

  // Judged on the claimed conversations where those can be told apart, since they are
  // what an audit reads, and on all of them where they can't.
  const rows = claimed.length ? claimed : botRows;
  const which = claimed.length ? "claimed conversations" : "conversations";

  // ---------- from a conversation to a case ----------
  const caseIds = new Set(map.case_id ? U.map((c) => idOf(c.case_id)).filter(Boolean) : []);
  // One route, the best this export has. Account is last and never enough: it finds a
  // colleague's unrelated case as readily as the customer's own.
  const route = (() => {
    const linkOf = (r) => val(r, "bot_linked_cases").split(/[;,|]/).map(idOf).filter(Boolean);
    const links = botRows.flatMap(linkOf);
    if (links.length) {
      const share = links.filter((x) => caseIds.has(x)).length / links.length;
      const o = evalThreshold(share, P.fill);
      if (o !== "fail") return { by: "links", note: note(links.length < minN ? "too_few" : o,
        `The bot file names the cases that followed, and ${pct(share)} of the ${n(links.length)} named are in the case export.`) };
    }
    const bots = rows.map((r) => val(r, "contact_id")).filter(real).map(idOf).filter(Boolean);
    if (bots.length && people.size) {
      const met = bots.filter((x) => people.has(x)).length;
      const spaced = bots.filter((x) => /\s/.test(x)).length / bots.length;
      if (!met) return { by: null, note: note("fail", "Both files have a contact ID, but no ID appears in both. They probably come from two systems that number people differently.") };
      if (spaced > 0.5) return { by: "person", note: note("needs_human", "The contact column looks like names rather than IDs, and two people can share a name.") };
      const f = evalThreshold(bots.length / rows.length, P.fill);
      return { by: "person", note: note(met < minN ? "too_few" : f,
        `Both files have a contact ID: ${pct(bots.length / rows.length)} of ${which} carry one, and ${n(met)} of those people also appear in the case export.`) };
    }
    if (links.length) return { by: null, note: note("fail", "The bot file names cases that followed, but too few of them are in the case export to follow.") };
    const one = bots.length ? "Only the bot file has a contact ID" : people.size ? "Only the case export has a contact ID" : null;
    if (bm.account_id && map.account_id) return { by: null, note: note("fail",
      `${one ? `${one}. Both files have` : "The two files share only"} an account. An account holds many people, so a colleague's unrelated case would count against the bot.`) };
    return { by: null, note: note("not_in_export", one ? `${one}, so nothing joins the two files.` : "Nothing in these files joins a bot conversation to a later case.") };
  })();
  // The bot and the helpdesk can be one system, where the conversation is the case.
  const shared = botRows.filter((r) => caseIds.has(idOf(val(r, "bot_conversation_id")))).length;
  const sameRecord = shared >= minN && evalThreshold(shared / botRows.length, P.fill) !== "fail";
  const recordNote = note("pass", `${n(shared)} conversations have the same ID as a case, so the case is the same conversation.`);

  // ---------- times ----------
  const endKey = bm.bot_ended_at ? "bot_ended_at" : bm.bot_started_at ? "bot_started_at" : null;
  const HELD = ["ambiguous", "mixed", "unreadable"];
  const ends = endKey ? rows.map((r) => parseDate(val(r, endKey), orderFor(botOrders, endKey))).filter((t) => t != null) : [];
  const made = U.map((c) => c._created).filter((t) => t != null);
  const first = minOf(made), last = maxOf(made);
  // A day's grace at the start: the first case in a file is rarely the minute it begins.
  const covered = (ms) => ends.filter((t) => t >= first - DAY && t + ms <= last).length / ends.length;
  // Everything a comparison between the two files' times depends on. `exact` asks for
  // the minute as well as the day, which a handover needs and a return doesn't.
  const timeNotes = ({ exact, caseKey = "created_at", caseValues }) => {
    if (!endKey) return [note("not_in_export", "The bot file doesn't say when a conversation started or ended.")];
    if (!map[caseKey]) return [note("not_in_export", "The case export has no time to compare it with.")];
    for (const [o, name] of [[botOrders[endKey], "bot file"], [orders[caseKey], "case export"]])
      if (o && HELD.includes(o.basis)) return [note(o.basis === "unreadable" ? "fail" : "ambiguous_dates",
        `The dates in the ${name} ${o.basis === "unreadable" ? "can't be read" : "could be read day-first or month-first"}. Export them year-first.`)];
    if (!ends.length || !made.length) return [note("too_few", "One of the two files has no dates to compare.")];
    const out = [];
    if (endKey === "bot_started_at") out.push(exact
      ? note("fail", `The bot file says when a conversation started but not when it ended, so ${minutes} minutes after the end can't be placed.`)
      : note("warn", "The bot file gives a start time but no end time, so a return is counted from the start."));
    if (exact) {
      const timed = (vals) => vals.filter(hasClock).length >= vals.length / 2;
      const flat = [[rows.map((r) => val(r, endKey)).filter(Boolean), "bot file"], [caseValues, "case export"]].filter(([v]) => v.length && !timed(v)).map(([, x]) => x);
      if (flat.length) return [...out, note("fail", `The ${flat.join(" and the ")} ${flat.length > 1 ? "give" : "gives"} dates without a time of day, so what came first on the same day can't be told.`)];
      const zone = (o) => (!o || !o.values ? null : o.with_zone === o.values ? "all" : o.with_zone ? "some" : "none");
      const a = zone(botOrders[endKey]), b = zone(orders[caseKey]);
      if (a && b && (a !== b || a === "some")) out.push(note("warn", "Not all the times name a time zone, so the two files' clocks may be hours apart."));
    }
    // The case export has to run past the conversations, or a return after the last row
    // is counted as silence.
    const ms = exact ? minutes * MINUTE : longest * DAY;
    const share = covered(ms);
    let o = evalThreshold(share, P.coverage);
    if (o !== "pass") {
      const short = !exact && covered(days[0] * DAY);
      if (o === "fail" && !exact && evalThreshold(short, P.coverage) === "pass") o = "warn";
      out.push(note(o, `The case export covers the ${exact ? `${minutes} minutes` : `${longest} days`} after only ${pct(share)} of ${which}${
        !exact ? `, and the ${days[0]} days after ${pct(short)}` : ""}. A return it doesn't cover would look like silence.`));
    }
    return out;
  };

  const notes = {};

  // The same customer coming back. Knowing they came back is not knowing it was about
  // the same thing, so without a theme on both sides every return counts.
  notes.returning = [route.note];
  if (route.by) {
    notes.returning.push(...timeNotes({ exact: false }));
    if (route.by === "links") notes.returning[0] = { ...route.note, text: `${route.note.text} That takes the bot file's word that every later case is named.` };
    const intents = rows.filter((r) => real(val(r, "bot_intent")) && val(r, "bot_intent")).length / rows.length;
    const reasons = map.reason ? U.filter((c) => real(c.reason) && c.reason).length / Math.max(1, U.length) : 0;
    const thin = [[intents, "the bot file doesn't say what most conversations were about"], [reasons, "most cases have no contact reason"]]
      .filter(([x]) => x < P.fill.warn).map(([, t]) => t);
    if (thin.length) notes.returning.push(note("warn", `You could see that someone came back but not whether it was about the same thing: ${thin.join(", and ")}.`));
  }

  // A person replying. Needs to know who wrote what, and when, on the case.
  notes.human_reply = [];
  const dated = U.flatMap((c) => c._comments).filter((m) => m._at != null);
  if (!dated.length) notes.human_reply.push(note("not_in_export", "The case export has no dated comments. A case shows that a customer came back, not that anyone answered."));
  else {
    const kinds = new Set(dated.map((m) => m.author_type).filter((v) => real(v) && v).map(idOf));
    if (!kinds.size) notes.human_reply.push(note(map.comment_author ? "needs_human" : "not_in_export", map.comment_author
      ? "Comments name who wrote them but not whether that was an agent, the customer or the bot."
      : "Comments don't say who wrote them."));
    else if (kinds.size < 2) notes.human_reply.push(note("fail", "Every comment has the same author type, so an agent's reply can't be told from the customer's."));
    else notes.human_reply.push(note(typed.length < minN ? "too_few" : evalThreshold(typed.length / U.length, P.fill),
      `${pct(typed.length / U.length)} of cases have dated comments that say what kind of author wrote them.`));
    if (!map.comment_public && !map.comment_private) notes.human_reply.push(note("warn", "Nothing marks internal notes, so a note between agents would count as a reply."));
    if (sameRecord) notes.human_reply.push(recordNote, note("warn", "Check that the bot's own messages aren't labelled as an agent's."));
    else notes.human_reply.push(route.note);
    if (sameRecord || route.by) notes.human_reply.push(...timeNotes({ exact: true, caseKey: "comment_at", caseValues: dated.map((m) => m.at) }));
  }

  // Reopened. A reopened case is not a reopened bot conversation unless they are one record.
  const reopenNotes = (vals, total) => {
    const nums = vals.filter((v) => v !== "" && Number.isFinite(Number(v))).map(Number);
    const share = nums.length / Math.max(1, total);
    const o = nums.length < minN ? "too_few" : evalThreshold(share, P.fill);
    if (o === "too_few" || o === "fail") return [note(o, `Only ${plural(nums.length, "conversation")} ${nums.length === 1 ? "has" : "have"} a readable reopen count.`)];
    if (!nums.some((x) => x > 0)) return [note("needs_human", `The reopen count is zero on all ${n(nums.length)} conversations that have one. Either nothing reopened or nothing counts it. Ask the vendor which.`)];
    return [note(o, `${pct(share)} of ${which} have a reopen count.`)];
  };
  if (bm.bot_reopens) notes.reopened = reopenNotes(rows.map((r) => val(r, "bot_reopens")), rows.length);
  else if (sameRecord && map.reopen_count) {
    const byId = new Map(U.map((c) => [idOf(c.case_id), c]));
    notes.reopened = [recordNote, ...reopenNotes(rows.map((r) => (byId.get(idOf(val(r, "bot_conversation_id"))) || {}).reopen_count ?? ""), rows.length)];
  } else notes.reopened = [note("not_in_export", `The bot file has no reopen count.${map.reopen_count ? " The case export has one, but it counts reopened cases, not reopened bot conversations." : ""}`)];

  // A low rating. "Sent" is not a rating, and neither is a minus number: at least one
  // vendor's documentation gives -1 for a survey offered and not answered.
  if (!bm.bot_rating) notes.low_rating = [note("not_in_export", `The bot file has no rating.${map.csat_score ? " The case export has survey scores, but those rate the case, not the bot." : ""}`)];
  else {
    const given = rows.map((r) => val(r, "bot_rating")).filter((v) => v && real(v));
    const answers = given.filter((v) => !csatUnanswered(v, rules) && !(Number(v) < 0));
    const unread = answers.filter((v) => !Number.isFinite(Number(v)) && !csatValue(v, rules)).length;
    const share = answers.length / rows.length, sent = given.length - answers.length;
    if (answers.length && unread / answers.length > 0.5) notes.low_rating = [note("needs_human", "The ratings are words this tool doesn't recognise, so someone has to say which ones are low.")];
    else {
      const o = answers.length < minN ? "too_few" : evalThreshold(share, P.rated);
      notes.low_rating = [note(o, `${n(answers.length)} of ${n(rows.length)} ${which} were rated (${pctFloor(share)}).${
        sent ? ` Another ${n(sent)} were asked and didn't answer, so counting every filled cell would make the response look better than it is.` : ""}${
        o === "too_few" ? "" : " The rest say nothing either way."}`)];
    }
  }

  // A handover. The bot's own flag settles it; failing that, a case opened minutes later.
  const flags = botRows.map((r) => val(r, "bot_escalated")).filter((v) => v && real(v));
  if (flags.length) {
    const read = flags.filter(isFlag).length, on = flags.filter(truthy).length;
    const o = read < minN ? "too_few" : evalThreshold(read / botRows.length, P.fill);
    notes.escalated = [read / flags.length < P.fill.warn ? note("needs_human", "The handover column holds words rather than yes or no, so someone has to say which ones mean handed over.")
      : !on ? note("needs_human", `The handover column never says yes on ${plural(read, "conversation")}. Either the bot never hands over or nothing sets it.`)
      : note(o, `${pct(read / botRows.length)} of conversations say whether they were handed over.`)];
  } else {
    notes.escalated = [route.note];
    if (route.by) notes.escalated.push(note(route.by === "links" ? "pass" : "warn",
      `The bot file has no handover column, so a handover has to be read from a case opened within ${minutes} minutes.`),
      ...timeNotes({ exact: true, caseValues: U.map((c) => c.created_at).filter(Boolean) }));
  }

  return { supplied: true, disclaimer: spec.disclaimer, claim: finish(spec.claim, claimNotes),
    signals: spec.signals.map((s) => finish(s, notes[s.id])) };
}

function resolutionAudit({ bot, botRows, U, byIdKey, rules, basis, real, orders = {} }) {
  const spec = rules.resolution_audit || {};
  const P = spec.params;
  if (!P) return { available: false, reason: "The rules carry no resolution_audit parameters." };
  const windows = [...P.return_windows_days].sort((a, b) => a - b);
  const escMs = P.escalation_within_minutes * MINUTE;
  const maxMs = windows[windows.length - 1] * DAY;
  const normalise = !!P.normalise_reasons;
  const base = {
    available: true,
    basis,
    params: { return_windows_days: windows, escalation_within_minutes: P.escalation_within_minutes, normalise_reasons: normalise },
    disclaimer: spec.disclaimer,
  };
  if (!botRows.length) return { ...base, available: false, basis: "none", reason: "No bot conversations export." };
  if (!byIdKey) return { ...base, available: false, reason: "No case ID column, so linked cases can't be looked up." };

  const bg = (r, k) => (bot.mapping[k] ? String(r[bot.mapping[k]] ?? "").trim() : "");
  const byId = new Map();
  for (const c of U) byId.set(c.case_id, c);

  const buckets = { contradicted: 0, not_contradicted: 0, cant_tell: 0 };
  // Priority order, so these sum to the contradicted total rather than double-count
  // a conversation that was both reopened and escalated. Per-conversation `flags`
  // keep the overlap visible.
  const contradicted_by = { reopened: 0, escalated: 0, same_theme: 0 };
  const cumulative = windows.map((d) => ({ days: d, contradicted: 0 }));
  const by_conversation = [];
  let claimed = 0, out_of_scope = 0, unreadable_theme_cases = 0, unresolved_links = 0;

  for (const r of botRows) {
    if (!truthy(bg(r, "bot_claimed_resolved"))) { out_of_scope++; continue; }
    claimed++;
    if (basis !== "case_links") {
      // Amber B11 means the links would have to be inferred from account and
      // timing. That isn't implemented, and guessing would be worse than silence.
      buckets.cant_tell++;
      by_conversation.push({ n: by_conversation.length + 1, bucket: "cant_tell", why: null, matched: [] });
      continue;
    }
    const end = parseDate(bg(r, "bot_ended_at"), (orders.bot_ended_at || {}).order || null);
    const intent = bg(r, "bot_intent");
    const themeReadable = real(intent);
    const reopens = Number(bg(r, "bot_reopens"));
    const flags = { reopened: Number.isFinite(reopens) && reopens > 0, escalated: false, same_theme: false };
    const matched = [];
    for (const cid of bg(r, "bot_linked_cases").split(/[;,|]/).map((s) => s.trim()).filter(Boolean)) {
      const c = byId.get(cid);
      if (!c) { unresolved_links++; continue; }
      if (end == null || c._created == null) continue;
      const lag = c._created - end;
      if (lag <= 0 || lag > maxMs) continue;
      if (lag <= escMs) {
        // A human picking it up this soon is the bot handing over, not the
        // customer coming back. Theme isn't asked: the handover is the evidence.
        flags.escalated = true;
        matched.push({ lag_days: lag / DAY, as: "escalated" });
        continue;
      }
      if (!themeReadable) continue;
      if (!real(c.reason)) { unreadable_theme_cases++; continue; }
      if (sameTheme(c.reason, intent, normalise)) {
        flags.same_theme = true;
        matched.push({ lag_days: lag / DAY, as: "same_theme" });
      }
    }
    const why = flags.reopened ? "reopened" : flags.escalated ? "escalated" : flags.same_theme ? "same_theme" : null;
    // No contradiction and no readable theme means the return was never looked
    // for, which is not the same as not finding one.
    const bucket = why ? "contradicted" : themeReadable ? "not_contradicted" : "cant_tell";
    buckets[bucket]++;
    if (why) {
      contradicted_by[why]++;
      // Reopens and escalations happen at once, so they count in every window.
      const soonest = flags.reopened || flags.escalated
        ? 0 : minOf(matched.filter((m) => m.as === "same_theme").map((m) => m.lag_days));
      for (const w of cumulative) if (soonest <= w.days) w.contradicted++;
    }
    // No conversation id, no case ids, no reason text. The rule is that nothing out of
    // the export is echoed except a short category label, and an identifier is not one.
    // This array is never rendered, only serialised by the copy button, so what it
    // cost was traceability in a pasted report: `n` is a position within this report,
    // enough to reconcile against the bucket counts and useless anywhere else.
    by_conversation.push({ n: by_conversation.length + 1, bucket, why, flags, matched });
  }
  return { ...base, conversations: botRows.length, claimed, out_of_scope, buckets,
    contradicted_cumulative: cumulative, contradicted_by, unreadable_theme_cases, unresolved_links, by_conversation };
}

// ---------- signals ----------
function computeSignal(s, ctx) {
  const { R, useById, has, U, real, hist } = ctx;
  // Carried into every return below, locked ones included: a caution is a caveat on a
  // number, so it rides along with the signal rather than deciding whether it runs.
  // `reads` tags plus, for a conflict, the fields the signal says it requires: a signal
  // built on a field whose value had to be picked from disagreeing rows is worth a
  // caveat, and never worth a lock.
  const conflicted = (ctx.cautions || []).filter((c) =>
    c.id === "conflicting_case_field" && (s.requires_fields || []).some((f) => (c.fields || []).includes(f)));
  const heard = [...cautionsFor(ctx.cautions || [], s.reads), ...conflicted];
  const base = { id: s.id, title: s.title, shows: s.shows, disclaimer: s.disclaimer,
    ...(heard.length ? { cautions: heard } : {}) };
  for (const f of s.requires_fields || []) if (!has(f)) return { ...base, state: "locked", reason: `Needs a ${ctx.rules.fields[f].label.toLowerCase()} column.` };
  // A field this signal groups or counts by, which is present but holds too little to
  // group by. Left to run, theme movers reported "Stable" off two empty quarters and
  // self-help "0 candidate reasons", both of which read as findings rather than as the
  // absence of anything to find. Two reasons on 5,083 cases does the same thing.
  for (const f of s.requires_values || []) {
    if (!has(f)) return { ...base, state: "locked", reason: `Needs a ${ctx.rules.fields[f].label.toLowerCase()} column.` };
    const e = ctx.belowFloor(f);
    if (e) return { ...base, state: "too_few", reason: ctx.shortReason(f, e) };
  }
  // A duration or a quarter computed from dates nobody has said how to read is not a
  // weaker number, it is a different date. Checked before the content gates: there is
  // no point asking whether the reasons are thin if the timeline is unread.
  for (const f of s.requires_dates || []) {
    const o = (ctx.orders || {})[f];
    if (o && ["ambiguous", "mixed", "unreadable"].includes(o.basis)) {
      return { ...base, state: "ambiguous_dates", reason: ctx.dateWords(o.basis, { ...o, field: f }) };
    }
  }
  // Grouping prose produces one group per case. Checked after the floor, so two long
  // values still read "too few to judge" rather than a confident shape diagnosis.
  for (const f of s.requires_category || []) {
    const e = ctx.freeText(f);
    if (e) return { ...base, state: "free_text", reason: ctx.freeTextWords("text", e) };
  }
  if (s.unlocked_by_uses) {
    const blocked = s.unlocked_by_uses.map((id) => useById[id]).filter((x) => x.outcome === "fail" || x.outcome === "not_in_export");
    if (blocked.length) return { ...base, state: "locked", reason: `Locked until ${blocked.map((b) => b.title.toLowerCase()).join(" and ")} ${blocked.length > 1 ? "pass" : "passes"}.`, blockers: blocked.flatMap((b) => b.blockers) };
  }
  if (s.unlocked_by_any_check && !s.unlocked_by_any_check.some((id) => ["pass", "warn"].includes(R[id].outcome)))
    return { ...base, state: "locked", reason: `Locked until ${s.unlocked_by_any_check.join(" or ")} passes.` };
  const caution = (s.unlocked_by_uses || []).some((id) => useById[id].outcome === "warn");
  const out = { ...base, state: caution ? "caution" : "on" };
  const closed = U.filter((c) => c._days != null && c._days >= 0);
  const P = s.params || {};
  if (s.id === "agent_shortlist") {
    const list = agentShortlist({ U, real, quotable: ctx.quotable, clip: ctx.clip, rules: ctx.rules, def: s,
      hasDocs: has("resolution_note") || has("linked_article") });
    if (!list) return { ...base, state: "too_few", reason: "Every reason names a team rather than what the customer needed, so there is nothing to rank." };
    const ready = useById.ai.outcome;
    out.state = ready === "pass" ? "on" : "caution";
    out.headline = `${list.reasons_needed} of ${plural(list.reasons, "reason")} ${list.reasons_needed === 1 ? "makes" : "make"} up ${pct(list.share)} of these cases`;
    out.detail = [
      list.uncounted ? `${pct(list.uncounted / U.length)} of all cases are left out, because their reason is blank, a catch-all or a team name.` : "",
      list.reasons_needed > list.items.length ? `The ${list.items.length} most common are shown.` : "",
      list.owners_known ? "" : "This export doesn't count owners, so a reason that gets passed around won't show as one.",
      ready === "fail" ? "The AI self-help readiness verdict on this export is \u201cnot ready\u201d. Read this as where to look, not as a go-ahead." : "",
    ].filter(Boolean).join(" ");
    Object.assign(out, list);
  } else if (s.id === "slow_passed") {
    const withO = closed.filter((c) => c._owners != null);
    const hit = withO.filter((c) => c._days > P.slow_days && c._owners >= P.min_owners);
    const byGroup = groupShare(withO, (c) => c.group || "(none)", (c) => c._days > P.slow_days && c._owners >= P.min_owners);
    out.headline = `${pct(hit.length / Math.max(1, withO.length), 1)} of closed cases`;
    out.detail = `${hit.length} cases open more than ${P.slow_days} days with ${P.min_owners}+ owners.`;
    out.rows = ctx.rowsOf("group", byGroup.slice(0, 4), (g) => [g.key, pct(g.share, 1), plural(g.n, "case")]);
  } else if (s.id === "handoff") {
    const held = closed.filter((c) => c._owners === 1), handed = closed.filter((c) => c._owners > 1);
    // An average with no count beside it invites the reader to trust two decimals
    // that may rest on three surveys. The count is always shown, and below the
    // evidence floor the average is withheld rather than printed with a warning.
    const minN = (ctx.rules.evidence_floor || {}).min_cases ?? 30;
    const cs = (a) => csatSummary(a, ctx.rules, minN);
    out.headline = `${median(handed.map((c) => c._days))?.toFixed(1)} vs ${median(held.map((c) => c._days))?.toFixed(1)} days`;
    out.detail = "Median days to resolve, handed on versus held.";
    out.rows = [["Held by one owner", `${median(held.map((c) => c._days))?.toFixed(1)} days`, cs(held)], ["Handed on", `${median(handed.map((c) => c._days))?.toFixed(1)} days`, cs(handed)]];
  } else if (s.id === "theme_movers") {
    const t = U.map((c) => c._created).filter((x) => x != null);
    const recentDays = P.recent_days ?? 91;
    const end = maxOf(t), start = minOf(t), cut = end - recentDays * DAY;
    // How much export there is before the recent window. The wording used to say "the
    // nine months before" whatever the file covered. Too little before it and there is
    // nothing to compare the recent window with, which is not the same as no change.
    const priorDays = Math.max(0, Math.floor((cut - start) / DAY));
    if (priorDays < (P.min_prior_days ?? 28)) {
      const spanDays = Math.max(1, Math.round((end - start) / DAY) + 1);
      return { ...out, state: "too_few", headline: undefined,
        reason: `This export covers ${plural(spanDays, "day")}, so there is too little before the last ${recentDays} days to compare them with.` };
    }
    const priorWords = priorDays < 60 ? plural(priorDays, "day") : plural(Math.round(priorDays / 30.44), "month");
    const recent = U.filter((c) => c._created >= cut && real(c.reason)), prior = U.filter((c) => c._created < cut && real(c.reason));
    const share = (a) => { const m = new Map(); for (const c of a) m.set(c.reason, (m.get(c.reason) || 0) + 1); return m; };
    const r = share(recent), p = share(prior);
    const moves = [...new Set([...r.keys(), ...p.keys()])].map((k) => ({ k, d: (r.get(k) || 0) / Math.max(1, recent.length) - (p.get(k) || 0) / Math.max(1, prior.length), n: (r.get(k) || 0) + (p.get(k) || 0) }))
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    // A reason has to appear often enough for a move in its share to mean anything.
    const minPer = P.min_cases_per_reason;
    const big = moves.filter((x) => x.n >= minPer);
    if (!big.length) {
      // "Stable" asserts that nothing moved. Nothing was measurable, which is not the
      // same claim, and on a thinly filled reason column it is the wrong one.
      const best = moves.reduce((a, b) => (b.n > (a?.n ?? -1) ? b : a), null);
      return { ...out, state: "too_few",
        reason: `No reason appears on ${minPer} or more cases, so no change in share can be read. `
          + (best && ctx.quotable("reason") ? `The most common, \u201c${ctx.clip(best.k)}\u201d, has ${best.n}.`
            : best ? `The most common has ${best.n}.` : "There are no reasons to compare."),
        headline: undefined };
    }
    // The headline names a reason, so it is a quote like any other.
    out.headline = ctx.quotable("reason")
      ? `${ctx.clip(big[0].k)} ${big[0].d > 0 ? "up" : "down"}`
      : `${plural(big.length, "reason")} moved`;
    out.detail = `Change in share of cases, the last ${recentDays} days versus the ${priorWords} before.`;
    out.rows = ctx.rowsOf("reason", big.slice(0, 4), (m) => [m.k, `${m.d > 0 ? "+" : ""}${(m.d * 100).toFixed(1)} pts`, plural(m.n, "case")]);
  } else if (s.id === "open_risk") {
    const p70 = quantile(closed.map((c) => c._days), 0.7);
    const end = maxOf(U.map((c) => c._created).filter((x) => x != null));
    const open = U.filter((c) => !c._isClosed && c._created != null);
    const old = open.filter((c) => (end - c._created) / DAY > p70);
    out.headline = `${old.length} of ${open.length} open cases`;
    out.detail = `Open longer than ${p70?.toFixed(1)} days, the time 70% of closed cases took.`;
    out.rows = ctx.rowsOf("group", groupShare(old, (c) => c.group || "(none)", () => true).slice(0, 4), (g) => [g.key, plural(g.n, "case"), ""]);
  } else if (s.id === "exit_events") {
    const ev = U.filter((c) => real(c.exit_event));
    out.headline = `${new Set(ev.map((c) => c.account_id)).size} accounts`;
    out.detail = `${ev.length} cases record an exit event.`;
    out.rows = [];
  } else if (s.id === "self_help" || s.id === "keep_human") {
    const F = ctx.rules.agent_fit;
    const by = new Map();
    for (const c of closed) { if (!real(c.reason) || ctx.rules.team_words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(c.reason))) continue; if (!by.has(c.reason)) by.set(c.reason, []); by.get(c.reason).push(c); }
    const total = closed.length;
    const stats = [...by].map(([k, a]) => ({ k, n: a.length, med: median(a.map((c) => c._days)), owners: a.filter((c) => c._owners != null).length ? a.filter((c) => c._owners != null).reduce((p, c) => p + c._owners, 0) / a.filter((c) => c._owners != null).length : null, doc: a.filter((c) => real(c.resolution_note) || real(c.linked_article)).length / a.length }));
    if (s.id === "self_help") {
      const list = stats.filter((x) => x.n / total >= 0.02 && x.med <= F.quick_days && (x.owners == null || x.owners < F.held_owners)).sort((a, b) => b.n - a.n);
      out.headline = `${list.length} candidate reasons`;
      out.detail = `Frequent, resolved within ${F.quick_days} days, mostly by one owner.`;
      out.rows = ctx.rowsOf("reason", list.slice(0, 5), (x) => [x.k, plural(x.n, "case"), `${pct(x.doc)} documented`]);
    } else {
      const list = stats.filter((x) => x.n >= 30 && (x.med > F.slow_days || (x.owners != null && x.owners >= F.passed_owners))).sort((a, b) => b.med - a.med);
      out.headline = `${list.length} reasons`;
      out.detail = "Long to resolve or usually passed between owners.";
      out.rows = ctx.rowsOf("reason", list.slice(0, 5), (x) => [x.k, `${x.med.toFixed(1)} days`, x.owners != null ? `${x.owners.toFixed(1)} owners` : ""]);
    }
  }
  return out;
}
function groupShare(arr, keyFn, hitFn) {
  const m = new Map();
  for (const c of arr) { const k = keyFn(c); const g = m.get(k) || { key: k, n: 0, hit: 0 }; g.n++; if (hitFn(c)) g.hit++; m.set(k, g); }
  return [...m.values()].map((g) => ({ ...g, share: g.hit / g.n })).sort((a, b) => b.share - a.share);
}

// ---------- drivers: why most aren't ----------
export function computeDrivers({ U, has, real, rules = {}, cautions = [] }) {
  if (!has("account_id") || !has("churned")) return { available: false, reason: "Needs an account column and an account outcome (churned) column." };
  const stratKey = has("segment") ? "segment" : has("account_size") ? "account_size" : null;
  const acc = new Map();
  for (const c of U) {
    if (!real(c.account_id)) continue;
    const a = acc.get(c.account_id) || { cases: [], churned: truthy(c.churned), seg: stratKey ? c[stratKey] : "all" };
    a.cases.push(c); acc.set(c.account_id, a);
  }
  const A = [...acc.values()];
  const any = (fn) => (a) => a.cases.some(fn);
  const ownersKnown = U.some((c) => c._owners != null);
  const flags = [
    { id: "volume", label: "10 or more cases in this export", fn: (a) => a.cases.length >= 10, volume: true },
    { id: "priority", label: "Any high or urgent priority case", fn: any((c) => /high|urgent/i.test(c.priority || "")), need: "priority" },
    { id: "phone", label: "Any phone contact", fn: any((c) => /phone|call/i.test(c.channel || "")), need: "channel" },
    { id: "other", label: "Any case logged as Other or blank", fn: any((c) => !real(c.reason)), need: "reason" },
    // Reads the comment text as well, through the same accessor the text checks use.
    { id: "billing", label: "Any billing or invoice case", reads: ["comment_text"],
      fn: any((c) => /bill|invoice/i.test(`${c.reason} ${c.subject} ${c._commentText}`)) },
    { id: "lowcsat", label: "Any CSAT of 1 or 2, or rated bad", fn: any((c) => csatLow(c.csat_score, rules)), need: "csat_score" },
    { id: "reopen", label: "Any reopened case", fn: any((c) => Number(c.reopen_count) > 0), need: "reopen_count" },
    { id: "slow", label: "Any case open 30+ days", fn: any((c) => c._days != null && c._days > 30) },
    { id: "eng", label: "Any case routed to engineering", fn: any((c) => /engineer/i.test(c.group || "") || c._toEng), need: "group" },
    { id: "owners", label: "Any case with 3+ owners", fn: any((c) => c._owners >= 3), owners: true },
    { id: "slow_passed", label: "Any case slow (30+ days) and passed around (3+ owners)", fn: any((c) => c._days > 30 && c._owners >= 3), owners: true },
  ].filter((f) => (!f.need || has(f.need)) && (!f.owners || ownersKnown));
  const band = (a) => (a.cases.length <= 3 ? "1-3" : a.cases.length <= 9 ? "4-9" : "10+");
  const results = flags.map((f) => {
    const tab = (list) => { let a = 0, b = 0, c = 0, d = 0; for (const x of list) { const e = f.fn(x); if (e && x.churned) a++; else if (e) b++; else if (x.churned) c++; else d++; } return { a, b, c, d }; };
    const raw = tab(A);
    const rawOR = orWoolf(raw);
    const strata = new Map();
    for (const x of A) { const k = `${x.seg}|${f.volume ? "" : band(x)}`; if (!strata.has(k)) strata.set(k, []); strata.get(k).push(x); }
    const adj = mantelHaenszel([...strata.values()].map(tab));
    const prevalence = (raw.a + raw.b) / A.length;
    const holds = !!adj && adj.lo > 1;
    const verdict = !adj ? "too_few" : adj.lo > 1 ? "holds" : adj.hi < 1 ? "reverses" : "falls_away";
    const heard = cautionsFor(cautions, f.reads);
    return { id: f.id, label: f.label, prevalence, raw: rawOR, adj, holds, verdict,
      ...(heard.length ? { cautions: heard } : {}) };
  });
  const churnRate = A.filter((a) => a.churned).length / A.length;
  // What surviving the controls may be called, and the line that goes under the chart.
  // Both come from the rules, so the wording has one home; the count is filled in here
  // because only this function knows how many flags this export allowed it to test.
  const D = rules.drivers || {};
  return { available: true, accounts: A.length, churn_rate: churnRate, controls: [stratKey ? (stratKey === "segment" ? "product" : "account size") : null, "case volume band"].filter(Boolean), results,
    tested: results.length, survives_label: D.survives_label || "still associated",
    disclaimer: D.disclaimer ? D.disclaimer.replace("{tested}", String(results.length)) : null };
}
function orWoolf({ a, b, c, d }) {
  if ([a, b, c, d].some((x) => x === 0)) { a += 0.5; b += 0.5; c += 0.5; d += 0.5; }
  const or = (a * d) / (b * c), se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
  return { or, lo: Math.exp(Math.log(or) - 1.96 * se), hi: Math.exp(Math.log(or) + 1.96 * se) };
}
// Mantel-Haenszel odds ratio with Robins-Breslow-Greenland variance
function mantelHaenszel(tabs) {
  let R = 0, S = 0, PR = 0, PSQR = 0, QS = 0;
  for (const { a, b, c, d } of tabs) {
    const n = a + b + c + d; if (n < 2) continue;
    const r = (a * d) / n, s = (b * c) / n, P = (a + d) / n, Q = (b + c) / n;
    R += r; S += s; PR += P * r; PSQR += P * s + Q * r; QS += Q * s;
  }
  if (R === 0 || S === 0) return null;
  const or = R / S;
  const v = PR / (2 * R * R) + PSQR / (2 * R * S) + QS / (2 * S * S);
  const se = Math.sqrt(v);
  return { or, lo: Math.exp(Math.log(or) - 1.96 * se), hi: Math.exp(Math.log(or) + 1.96 * se) };
}
