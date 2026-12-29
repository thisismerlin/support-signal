// Every planted flaw in the demo data must produce the verdict it was planted for.
// Expected verdicts live in data/expected.json, which DATASHEET.md documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCSV, autoMap, mapColumns, headerVariants, runAudit, evalThreshold, nearDuplicate, collapseRows, readSummary, looksLikeSameFile, parseDate, dateOrderOf, looksLikeDate, twoDigitYearPivot, isClosedStatus, statusTrails, statusLabels, suggestStatusMeaning, hasZone, setStatusWords, parseTable, parseJSONTable, readHistory, historyGaps, sniffBytes, maxOf, minOf, csatValue, csatSummary, csatLow, csatUnanswered, overloadedReasons } from "../src/engine.js";

const rules = JSON.parse(readFileSync(new URL("../dist/rules.json", import.meta.url)));
const expected = JSON.parse(readFileSync(new URL("../data/expected.json", import.meta.url)));
const stats = JSON.parse(readFileSync(new URL("../data/generation_stats.json", import.meta.url)));
const load = (f) => parseCSV(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));

const FILES = { snapshot: "larkspur_snapshot.csv", history: "larkspur_with_history.csv",
  comments: "larkspur_comment_rows.csv", comment_dups: "larkspur_comment_rows_with_duplicates.csv" };

function audit(which, bot = null, withRules = rules) {
  const { headers, records } = load(FILES[which] || FILES.history);
  const history = which === "history" ? load("larkspur_history_log.csv").records : null;
  const mapping = autoMap(headers, withRules);
  return { report: runAudit({ records, mapping, headers, history, bot, rules: withRules }), headers, mapping };
}
// A bot conversations export is mapped in bot scope, never case scope.
function botFile(f) {
  const { headers, records } = load(f);
  return { records, mapping: autoMap(headers, rules, "bot"), headers };
}

for (const which of ["snapshot", "history"]) {
  const { report, headers, mapping } = audit(which);
  test(`${which}: every column maps`, () => {
    assert.deepEqual(headers.filter((h) => !Object.values(mapping).includes(h)), []);
  });
  for (const [id, want] of Object.entries(expected[which].checks)) {
    test(`${which}: ${id} is ${want}`, () => assert.equal(report.checks[id].outcome, want, report.checks[id].detail));
  }
  for (const [id, want] of Object.entries(expected[which].uses)) {
    test(`${which}: use ${id} is ${want}`, () => assert.equal(report.uses.find((u) => u.id === id).outcome, want));
  }
  for (const [id, want] of Object.entries(expected[which].signals)) {
    test(`${which}: signal ${id} is ${want}`, () => assert.equal(report.signals.find((s) => s.id === id).state, want));
  }
  test(`${which}: only the planted drivers hold`, () => {
    const holds = report.drivers.results.filter((r) => r.holds).map((r) => r.id).sort();
    assert.deepEqual(holds, [...expected[which].drivers_hold].sort());
  });
}

// The audit needs a file the case export can't supply. Absent, the use still
// reports, but flagged so the page can leave it off the verdict panel: a missing
// second file is not a verdict on this one.
test("resolution_audit is flagged unsupplied when no bot file is given", () => {
  const { report } = audit("snapshot");
  const u = report.uses.find((x) => x.id === "resolution_audit");
  assert.equal(u.needs_file, "bot");
  assert.equal(u.file_supplied, false);
  assert.equal(report.resolution_audit.available, false);
  assert.ok(!report.fixFirst.includes("B11"), "a missing bot file must not become a fix-first item");
});

test("a supplied bot file flags the use as supplied", () => {
  for (const f of Object.values(BOT_FILES)) {
    const u = audit("snapshot", botFile(f)).report.uses.find((x) => x.id === "resolution_audit");
    assert.equal(u.file_supplied, true, f);
  }
});

// Amber is this tool's limit, not a flaw in the export, so it must not surface as
// the amber "usable with care" verdict the other uses mean by it.
test("matching by account and timing reports needs_human, never warn", () => {
  const { report } = audit("snapshot", botFile(BOT_FILES.snapshot));
  assert.equal(report.resolution_audit.basis, "account_and_timing");
  assert.equal(report.checks.B11.outcome, "warn");
  assert.equal(report.uses.find((u) => u.id === "resolution_audit").outcome, "needs_human");
  assert.equal(report.resolution_audit.buckets.cant_tell, report.resolution_audit.claimed,
    "nothing may be judged when the basis is timing");
  assert.equal(report.resolution_audit.buckets.contradicted, 0);
  assert.equal(report.resolution_audit.buckets.not_contradicted, 0);
});

test("thresholds: higher and lower directions", () => {
  assert.equal(evalThreshold(0.95, { dir: "higher", pass: 0.9, warn: 0.6 }), "pass");
  assert.equal(evalThreshold(0.7, { dir: "higher", pass: 0.9, warn: 0.6 }), "warn");
  assert.equal(evalThreshold(0.5, { dir: "higher", pass: 0.9, warn: 0.6 }), "fail");
  assert.equal(evalThreshold(0.0, { dir: "lower", pass: 0, warn: 0.01 }), "pass");
  assert.equal(evalThreshold(0.02, { dir: "lower", pass: 0, warn: 0.01 }), "fail");
});

test("csv parser handles quotes, commas and newlines in fields", () => {
  const { records } = parseCSV('a,b\n"x, y","line1\nline2"\n"he said ""hi""",2\n');
  assert.equal(records[0].a, "x, y");
  assert.equal(records[0].b, "line1\nline2");
  assert.equal(records[1].a, 'he said "hi"');
});

// B3 reports near-duplicate reason pairs and the audit folds them to one theme.
// Both call this, so pin it directly as well as through them.
test("near-duplicate reasons: plural spellings and acronyms, but not cousins", () => {
  assert.ok(nearDuplicate("Login issue", "Login Issues"));
  assert.ok(nearDuplicate("SSO", "Single sign-on"));
  assert.ok(nearDuplicate("Single sign-on", "SSO"), "the test is symmetric");
  assert.ok(!nearDuplicate("Login issue", "Billing question"));
  assert.ok(!nearDuplicate("Add users", "Remove users"), "same shape, different need");
});

// ---------------------------------------------------------------- file scoping
// The two field sets share synonyms on purpose. Scoping is the only thing keeping
// them apart, so test both directions of every shared header.

const BOT_FILES = { snapshot: "larkspur_bot_snapshot.csv", with_history: "larkspur_bot_with_history.csv" };
const caseHeaders = load("larkspur_with_history.csv").headers;

for (const [which, f] of Object.entries(BOT_FILES)) {
  test(`bot ${which}: every column maps`, () => {
    const { headers, mapping } = botFile(f);
    assert.deepEqual(headers.filter((h) => !Object.values(mapping).includes(h)), []);
  });
}

test("reopens is reopen_count in a case file and bot_reopens in a bot file", () => {
  const asCase = autoMap(caseHeaders, rules);
  assert.equal(asCase.reopen_count, "reopens");
  assert.equal(asCase.bot_reopens, undefined);
  const asBot = botFile(BOT_FILES.with_history).mapping;
  assert.equal(asBot.bot_reopens, "reopens");
  assert.equal(asBot.reopen_count, undefined);
});

// Scoping decides what a header means per file, not which file it is. A bot export
// handed to the case slot is still read as cases, and its `reopens` is still
// reopen_count, because nothing in a column name says which file it came from.
// What scoping guarantees is that no bot field can reach into a case file.
test("no bot field is ever offered a case file's columns", () => {
  for (const f of [...Object.values(BOT_FILES), "larkspur_with_history.csv", "larkspur_snapshot.csv"])
    assert.deepEqual(Object.keys(autoMap(load(f).headers, rules)).filter((k) => k.startsWith("bot_")), [], f);
});

test("a case file whose only ID column is conversation_id maps to case_id", () => {
  const raw = readFileSync(new URL("../data/larkspur_snapshot.csv", import.meta.url), "utf8");
  const nl = raw.indexOf("\n");
  const { headers, records } = parseCSV(raw.slice(0, nl).replace(/^case_id,/, "conversation_id,") + raw.slice(nl));
  assert.ok(headers.includes("conversation_id") && !headers.includes("case_id"));
  const mapping = autoMap(headers, rules);
  assert.equal(mapping.case_id, "conversation_id");
  assert.equal(mapping.bot_conversation_id, undefined, "a bot field must not claim a case file's column");
  assert.deepEqual(headers.filter((h) => !Object.values(mapping).includes(h)), []);
  const report = runAudit({ records, mapping, rules });
  assert.equal(report.checks.C1.outcome, "pass");
  assert.equal(report.checks.C4.outcome, expected.snapshot.checks.C4, "the ID still drives duplicate detection");
});

// ----------------------------------------------------------- column name matching
const HEADERS = JSON.parse(readFileSync(new URL("./fixtures/headers.json", import.meta.url))).cases;

// A fixture carrying `rows` is matched with its values, because what it pins down
// cannot be decided from the column names alone.
const fixtureMap = (c, headers = c.headers) =>
  mapColumns({ headers, rules, records: c.rows ?? null });

for (const [name, c] of Object.entries(HEADERS)) {
  test(`headers ${name}: maps as expected`, () => {
    assert.deepEqual(fixtureMap(c).map, c.expect);
  });
}

// A header can mean one thing. Two fields sharing a column would double-count it.
test("no column is ever mapped to two fields", () => {
  for (const [name, c] of Object.entries(HEADERS)) {
    const used = Object.values(fixtureMap(c).map);
    assert.equal(new Set(used).size, used.length, name);
  }
});

// Scoring must not depend on the order headers happen to arrive in.
test("matching does not depend on header order", () => {
  for (const [name, c] of Object.entries(HEADERS)) {
    const forward = fixtureMap(c).map;
    const back = fixtureMap(c, [...c.headers].reverse()).map;
    assert.deepEqual(back, forward, name);
  }
});

test("header normalisation produces the forms we match on", () => {
  const has = (raw, want) => assert.ok(headerVariants(raw).includes(want), `${raw} -> ${want}, got ${JSON.stringify(headerVariants(raw))}`);
  has("CreatedDate", "created date");
  has("caseId", "case id");
  has("CSATScore", "csat score");
  has("Priority__c", "priority");
  has("Date/Time Opened", "opened");
  has("Date/Time Opened", "date time opened");
  has("Cust. Wait (mins)", "cust wait");
  has("ticket.status", "status");
});

// ----------------------------------------------------- inference from column values
// Opaque headers, recognisable contents. Only a column whose values fit exactly one
// field's shape is guessed, and a guess is always labelled as one.
const opaque = (n = 60) => Array.from({ length: n }, (_, i) => ({
  a: `REF-${10000 + i}`,
  b: `2026-0${(i % 9) + 1}-12 09:${String(i % 60).padStart(2, "0")}`,
  c: ["Billing", "Login issue", "Rota sync", "Payroll"][i % 4],
  d: `Customer ${i} reports the rota export failing every morning for their whole team`,
}));

test("values give away a column when its name doesn't", () => {
  const { map, confidence } = mapColumns({ headers: ["a", "b", "c", "d"], rules, records: opaque() });
  assert.equal(map.case_id, "a", "near-unique short tokens are an id");
  assert.equal(map.created_at, "b", "parseable dates are a date");
  assert.equal(map.subject, "d", "long varied prose is free text");
  for (const k of ["case_id", "created_at", "subject"]) assert.equal(confidence[k], "guess", k);
});

// parseDate ends in Date.parse, which reads "CASE-42" as the year 2042. Inference must
// not take that as evidence a column holds dates.
test("id-shaped values are not mistaken for dates", () => {
  const recs = Array.from({ length: 40 }, (_, i) => ({ a: `CASE-${i}`, b: `ACC-${1000 + i}` }));
  const { map } = mapColumns({ headers: ["a", "b"], rules, records: recs });
  assert.ok(!Object.keys(map).some((k) => rules.fields[k].shape === "date"), JSON.stringify(map));
});

// Two columns of the same shape carry no signal about which is which.
test("an ambiguous shape is left unmapped rather than guessed", () => {
  const recs = Array.from({ length: 40 }, (_, i) => ({
    a: `2026-01-${String((i % 27) + 1).padStart(2, "0")}`,
    b: `2026-05-${String((i % 27) + 1).padStart(2, "0")}`,
  }));
  assert.deepEqual(mapColumns({ headers: ["a", "b"], rules, records: recs }).map, {});
});

test("a guess never takes a column a name already claimed", () => {
  const headers = ["case_id", "a", "b", "c", "d"];
  const recs = opaque().map((r, i) => ({ ...r, case_id: `LS-${i}` }));
  const { map, confidence } = mapColumns({ headers, rules, records: recs });
  assert.equal(map.case_id, "case_id");
  assert.equal(confidence.case_id, "name");
  const used = Object.values(map);
  assert.equal(new Set(used).size, used.length);
});

test("autoMap never guesses, because it is given no values", () => {
  const { map } = mapColumns({ headers: ["a", "b", "c", "d"], rules });
  assert.deepEqual(map, {});
  assert.deepEqual(autoMap(["a", "b", "c", "d"], rules), {});
});

// ------------------------------------------------------- the demo mapping is pinned
// A better column matcher must not quietly remap the demo exports. If it does, every
// expected verdict in expected.json is measuring something other than it used to.
const PIN = JSON.parse(readFileSync(new URL("./fixtures/demo-mapping.json", import.meta.url))).demo;
const SNAPSHOT_DROP = ["reopens", "assignee_stations", "group_stations", "requester_wait_minutes"];

test("the demo exports map exactly as pinned", () => {
  const wh = load("larkspur_with_history.csv");
  const got = {
    "larkspur_snapshot (history cols dropped)": autoMap(wh.headers.filter((h) => !SNAPSHOT_DROP.includes(h)), rules),
    "larkspur_with_history": autoMap(wh.headers, rules),
    larkspur_bot_snapshot: autoMap(load("larkspur_bot_snapshot.csv").headers, rules, "bot"),
    larkspur_bot_with_history: autoMap(load("larkspur_bot_with_history.csv").headers, rules, "bot"),
  };
  for (const [file, want] of Object.entries(PIN)) assert.deepEqual(got[file], want, file);
});

// ----------------------------------------------------------- B11 and the audit

const truthByConversation = () => new Map(load("larkspur_bot_truth.csv").records.map((t) => [t.bot_conversation_id, t]));
// The report deliberately carries no conversation id: nothing out of the export is
// echoed, and an identifier is not a category label. `by_conversation[i].n` is a
// position among the claimed conversations in file order, so a test that supplied the
// file can recover which conversation each row describes. Identifiers stay on this
// side of the boundary, where they came from, instead of in the report.
const claimedIdsInOrder = (b) => {
  const claimedCol = b.mapping.bot_claimed_resolved;
  const idCol = b.mapping.bot_conversation_id;
  return b.records
    .filter((r) => /^(y|yes|true|1|t)$/i.test(String(r[claimedCol] ?? "").trim()))
    .map((r) => String(r[idCol] ?? ""));
};
// by_conversation keyed by the conversation id the test knows it fed in.
const auditById = (a, b) => {
  const ids = claimedIdsInOrder(b);
  assert.equal(ids.length, a.by_conversation.length, "position join needs the same count");
  return Object.fromEntries(a.by_conversation.map((c, i) => [ids[i], c]));
};
const B11 = rules.checks.find((c) => c.id === "B11");

for (const [which, f] of Object.entries(BOT_FILES)) {
  const bot = botFile(f);
  const { report } = audit("snapshot", bot);
  const want = expected.bot[which];
  const a = report.resolution_audit;

  test(`bot ${which}: B11 is ${want.B11}`, () => assert.equal(report.checks.B11.outcome, want.B11, report.checks.B11.detail));
  test(`bot ${which}: B11 reports the rules' own wording`, () => assert.equal(report.checks.B11.detail, B11.outcomes[want.B11]));
  test(`bot ${which}: use resolution_audit is ${want.use}`, () =>
    assert.equal(report.uses.find((u) => u.id === "resolution_audit").outcome, want.use));
  test(`bot ${which}: audit works from ${want.basis}`, () => assert.equal(a.basis, want.basis));

  // Amber must not read as "aren't linked": the account and the timings are there.
  test(`bot ${which}: B11 titles the ${want.B11} outcome from the rules`, () => {
    const want_title = want.B11 === "pass" ? B11.title : want.B11 === "warn" ? B11.warn_title : B11.failure_title;
    assert.ok(want_title, "the rules must carry a title for this outcome");
    assert.equal(report.checks.B11.title, want_title);
    assert.equal(report.checks.B11.rule_title, B11.title);
  });

  test(`bot ${which}: totals match generation_stats.json`, () => {
    const e = stats.bot.expected_audit[which];
    assert.deepEqual(a.buckets, { contradicted: e.contradicted, not_contradicted: e.not_contradicted, cant_tell: e.cant_tell });
    assert.equal(a.claimed, stats.bot.claimed_resolved);
    assert.equal(a.out_of_scope, stats.bot.not_claimed.handoff + stats.bot.not_claimed.abandoned);
    assert.equal(a.conversations, stats.bot.conversations);
  });

  // Joined by position, not by identifier. The report carries no conversation id by
  // design -- nothing out of the export is echoed, and an id is not a category label --
  // so `n` is a position among the claimed conversations in file order. The test knows
  // that order because it supplied the file, which keeps this assertion exactly as
  // strong as it was while the report itself stays free of identifiers.
  test(`bot ${which}: every conversation lands in its planted bucket`, () => {
    const T = truthByConversation();
    const key = which === "snapshot" ? "audit_snapshot" : "audit_with_history";
    const byId = auditById(a, bot);
    const wrong = Object.entries(byId)
      .filter(([id, c]) => T.get(id)[key] !== c.bucket)
      .map(([id, c]) => `#${c.n} (${T.get(id).planted}): want ${T.get(id)[key]}, got ${c.bucket}`);
    assert.deepEqual(wrong, []);
    assert.equal(a.by_conversation.length, stats.bot.claimed_resolved, "only claimed conversations are judged");
    // `n` is a plain 1-based position, which is what makes the join above valid.
    assert.deepEqual(a.by_conversation.map((c) => c.n), a.by_conversation.map((_, i) => i + 1));
  });

  // The whole point of removing the ids: a pasted report must not carry them.
  test(`bot ${which}: the audit carries no identifier out of the export`, () => {
    const ids = new Set(bot.records.map((r) => String(r[bot.mapping.bot_conversation_id] ?? "")).filter(Boolean));
    for (const c of a.by_conversation) {
      assert.equal(c.id, undefined, "a conversation id reached the report");
      for (const m of c.matched) assert.equal(m.case_id, undefined, "a case id reached the report");
      for (const m of c.matched) assert.equal(m.reason, undefined, "a reason value reached the report");
    }
    // And nowhere else in the audit either.
    const blob = JSON.stringify(a);
    const leaked = [...ids].filter((id) => id.length > 3 && blob.includes(id));
    assert.deepEqual(leaked, [], "conversation ids appear somewhere in the audit");
  });

  test(`bot ${which}: no link goes unresolved and no theme unread`, () => {
    assert.equal(a.unresolved_links, 0);
    assert.equal(a.unreadable_theme_cases, 0);
  });
}

// The link path, in detail. Only the with-history bot export has case links.
{
  const bot = botFile(BOT_FILES.with_history);
  const a = audit("snapshot", bot).report.resolution_audit;
  const p = stats.bot.planted, cum = stats.bot.same_theme_cumulative;
  const immediate = p.reopened + p.escalated; // both happen at once, so they fall in every window

  test("contradicted is reported cumulatively at 7, 14 and 30 days", () => {
    assert.deepEqual(a.contradicted_cumulative, [
      { days: 7, contradicted: immediate + cum.within_7 },
      { days: 14, contradicted: immediate + cum.within_14 },
      { days: 30, contradicted: immediate + cum.within_30 },
    ]);
    assert.equal(a.contradicted_cumulative.at(-1).contradicted, a.buckets.contradicted);
  });

  test("each contradiction is attributed to the planted reason", () => {
    assert.deepEqual(a.contradicted_by, { reopened: p.reopened, escalated: p.escalated, same_theme: cum.within_30 });
  });

  test(`the ${p.unrelated} unrelated repeat contacts are not contradicted`, () => {
    const T = truthByConversation();
    const byId = auditById(a, bot);
    const un = Object.entries(byId).filter(([id]) => T.get(id).planted === "unrelated").map(([, c]) => c);
    assert.equal(un.length, p.unrelated);
    assert.deepEqual([...new Set(un.map((c) => c.bucket))], ["not_contradicted"]);
  });

  test("every near-duplicate follow-up is matched, not missed", () => {
    const T = truthByConversation();
    const reason = new Map(load("larkspur_snapshot.csv").records.map((c) => [c.case_id, c.reason]));
    const intent = new Map(load(BOT_FILES.with_history).records.map((b) => [b.bot_conversation_id, b.intent]));
    const conv = new Map(Object.entries(auditById(a, bot)));
    // A planted follow-up whose reason isn't spelled the way the bot's intent is.
    const nd = [...T.values()].filter((t) => t.audit_with_history === "contradicted" && t.follow_up_case_id &&
      reason.get(t.follow_up_case_id) !== intent.get(t.bot_conversation_id));
    const E = expected.resolution_audit;
    assert.equal(nd.length, E.near_duplicate_follow_ups);
    assert.deepEqual([...new Set(nd.map((t) => conv.get(t.bot_conversation_id).bucket))], ["contradicted"]);
    const why = nd.map((t) => conv.get(t.bot_conversation_id).why);
    assert.equal(why.filter((w) => w === "same_theme").length, E.near_duplicate_follow_ups_matched_by_theme);
    assert.equal(why.filter((w) => w === "escalated").length, E.near_duplicate_follow_ups_matched_by_timing);
  });

  test("normalising reasons is what recovers the near-duplicate returns", () => {
    const plain = JSON.parse(JSON.stringify(rules));
    plain.resolution_audit.params.normalise_reasons = false;
    const got = audit("snapshot", bot, plain).report.resolution_audit.buckets.contradicted;
    const E = expected.resolution_audit;
    assert.equal(got, E.contradicted_without_normalising);
    assert.equal(a.buckets.contradicted - got, E.near_duplicate_follow_ups_matched_by_theme);
  });
}

// The escalation and return windows are adjacent. Planted lags sit well clear of
// the boundary, so this one is hand-built to land in it.
test("a same-theme case three hours after the bot ended is contradicted", () => {
  const cases = parseCSV([
    "case_id,created_at,closed_at,status,reason,account_id",
    "LS-1,2026-01-01 12:00,2026-01-02 12:00,Solved,Login Issues,ACC-1",   // same theme, near-duplicate spelling
    "LS-2,2026-01-01 12:00,2026-01-02 12:00,Solved,Billing question,ACC-2", // different theme
    "LS-3,2026-01-01 09:30,2026-01-02 09:30,Solved,Billing question,ACC-3", // 30 minutes: a handover
  ].join("\n"));
  const conversations = parseCSV([
    "bot_conversation_id,started_at,ended_at,account_id,intent,claimed_resolved,linked_case_ids",
    "BOT-1,2026-01-01 08:30,2026-01-01 09:00,ACC-1,Login issue,Yes,LS-1",
    "BOT-2,2026-01-01 08:30,2026-01-01 09:00,ACC-2,Login issue,Yes,LS-2",
    "BOT-3,2026-01-01 08:30,2026-01-01 09:00,ACC-3,Login issue,Yes,LS-3",
  ].join("\n"));
  const report = runAudit({
    records: cases.records, mapping: autoMap(cases.headers, rules), rules,
    bot: { records: conversations.records, mapping: autoMap(conversations.headers, rules, "bot") },
  });
  assert.equal(report.checks.B11.outcome, "pass");
  const c = auditById(report.resolution_audit,
    { records: conversations.records, mapping: autoMap(conversations.headers, rules, "bot") });
  assert.equal(c["BOT-1"].bucket, "contradicted", "three hours is past the escalation window, so it is a return");
  assert.equal(c["BOT-1"].why, "same_theme");
  assert.equal(c["BOT-2"].bucket, "not_contradicted", "a different theme at three hours is just another case");
  assert.equal(c["BOT-3"].why, "escalated", "inside the escalation window, theme isn't asked");
});

// ------------------------------------------------- one row per case comment
// A real export is often one row per comment, with the case fields repeated. That
// is a shape, not a fault: it must be named, collapsed, and then judged exactly as
// the ordinary export is. The generator writes the same Larkspur cases in that
// shape, so the two can be compared verdict for verdict.

const commentRows = () => {
  const { headers, records } = load(FILES.comments);
  const mapping = autoMap(headers, rules);
  return { headers, records, mapping, report: runAudit({ records, mapping, headers, rules }) };
};

test("the comment-rows export maps every column, comment fields included", () => {
  const { headers, mapping } = commentRows();
  assert.deepEqual(headers.filter((h) => !Object.values(mapping).includes(h)), []);
  for (const k of ["comment_id", "comment_body", "comment_at", "comment_author", "comment_author_type", "comment_public"])
    assert.ok(mapping[k], `${k} should map in a one-row-per-comment export`);
  // The case's own created_at must not be stolen by the comment timestamp, or every
  // duration in the report is measured from the wrong end.
  assert.equal(mapping.created_at, "created_at");
  assert.equal(mapping.comment_at, "comment_created_at");
});

test("the file's shape is reported as one row per comment, not as a failure", () => {
  const { report } = commentRows();
  const s = stats.comments;
  assert.equal(report.load.shape, "one_row_per_comment");
  assert.equal(report.meta.shape, "one_row_per_comment");
  assert.equal(report.load.rows, s.rows);
  assert.equal(report.load.cases, s.cases);
  assert.equal(report.load.multi_row_cases > 0, true);
  assert.deepEqual(report.load.comments_per_case, s.comments_per_case);
  assert.deepEqual(report.load.conflicts, [], "the case fields are repeated, so nothing conflicts");
  assert.equal(report.load.conflict_cases, 0);
  // C4 judges the cases, and they collapse cleanly, so the shape passes it. The
  // identical rows are still counted and still said, just not held against the cases.
  assert.equal(report.checks.C4.outcome, "pass");
  assert.equal(report.checks.C4.conflict_cases, 0);
  assert.equal(report.checks.C4.duplicate_rows, s.exact_duplicate_rows);
  assert.match(report.checks.C4.detail, /one row per comment/);
  assert.match(report.checks.C4.detail, /collapse is clean/);
  assert.match(report.checks.C4.detail, /don't count here/);
});

test("collapsing gives the same verdicts as the ordinary export", () => {
  const { report } = commentRows();
  const want = expected.comments;
  // Pinned against the snapshot's own expectations, so the two can never drift, bar
  // the exceptions named in expected.json. C4 is one: the snapshot's repeated case
  // rows are a duplicate there and the file's shape here, which is the whole point.
  const differ = expected.comments_differ_from_snapshot;
  assert.deepEqual({ ...want.checks, ...differ }, { ...expected.snapshot.checks, ...differ },
    "the comment file must expect the snapshot's verdicts apart from the named exceptions");
  for (const [id, outcome] of Object.entries(differ))
    assert.notEqual(outcome, expected.snapshot.checks[id], `${id} is listed as differing but matches the snapshot`);
  for (const [id, outcome] of Object.entries({ ...want.checks, ...differ }))
    assert.equal(report.checks[id].outcome, outcome, `${id}: ${report.checks[id].detail}`);
  for (const [id, outcome] of Object.entries(expected.snapshot.uses))
    assert.equal(report.uses.find((u) => u.id === id).outcome, outcome, `use ${id}`);
  for (const [id, state] of Object.entries(expected.snapshot.signals))
    assert.equal(report.signals.find((s) => s.id === id).state, state, `signal ${id}`);
  const holds = report.drivers.results.filter((r) => r.holds).map((r) => r.id).sort();
  assert.deepEqual(holds, [...expected.snapshot.drivers_hold].sort());
});

test("the collapsed case count equals the ordinary export's", () => {
  const { report } = commentRows();
  const plain = audit("snapshot").report;
  assert.equal(report.load.cases, plain.load.cases);
  assert.equal(report.meta.cases, plain.meta.cases);
  assert.ok(report.load.rows > plain.load.rows, "the comment file has more rows for the same cases");
});

// The point of reading the comment rows rather than discarding them.
test("last update is derived from the latest public comment when no column carries it", () => {
  const { headers, records, mapping, report } = commentRows();
  assert.equal(mapping.last_update_at, undefined, "the fixture drops the column on purpose");
  const d = report.load.derived.find((x) => x.field === "last_update_at");
  assert.ok(d, "the derivation must be reported, not silent");
  assert.equal(d.from, "latest_public_comment");
  assert.equal(d.cases, report.load.cases);

  // Re-derive it from the raw rows: the latest *public* comment, which for a case
  // that ends on an internal note is not the latest comment.
  // Read as UTC, the way the engine reads it. Date.parse would read these as local
  // time and drift by an hour over summer, which would be the test's bug, not the
  // engine's, and would hide a real one.
  const utc = (s) => Date.parse(`${s.replace(" ", "T")}Z`);
  const latest = new Map(), latestAny = new Map();
  for (const r of records) {
    const t = utc(r.comment_created_at);
    if (r.comment_public === "Yes") latest.set(r.case_id, Math.max(latest.get(r.case_id) ?? 0, t));
    latestAny.set(r.case_id, Math.max(latestAny.get(r.case_id) ?? 0, t));
  }
  const L = collapseRows({ records, headers, map: mapping, rules });
  let checked = 0, differ = 0;
  for (const c of L.cases) {
    const want = latest.get(c.case_id);
    const pub = c._comments.filter((cm) => cm.public === true);
    const got = Math.max(...pub.map((cm) => cm._at));
    assert.equal(got, want, c.case_id);
    checked++;
    if (want !== latestAny.get(c.case_id)) differ++;
  }
  assert.equal(checked, report.load.cases);
  assert.equal(differ, stats.comments.cases_ending_on_internal_note);
  assert.ok(differ > 0, "if no case ended on an internal note, public-only would prove nothing");
});

test("the text checks read comment bodies as well as subject and description", () => {
  const { report } = commentRows();
  // Every case here has at least one comment, so none is left without wording, and
  // the detail line says how many only have it in the comments.
  assert.equal(report.checks.AI1.outcome, expected.snapshot.checks.AI1);
  assert.ok(report.checks.AI1.value >= audit("snapshot").report.checks.AI1.value,
    "comment text can only add usable wording, never remove it");
  assert.match(report.checks.AI1.detail, /only in the comment text/);
});

test("a comment body with no subject or description still counts as usable wording", () => {
  const csv = parseCSV([
    "case_id,created_at,closed_at,status,subject,description,comment_created_at,comment_body,comment_public",
    "LS-1,2026-01-01 09:00,2026-01-02 09:00,Solved,Help,,2026-01-01 10:00,\"The payroll export failed this morning for our whole Leeds team\",Yes",
  ].join("\n"));
  const mapping = autoMap(csv.headers, rules);
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  // "Help" is junk and the description is empty, so only the comment can carry it.
  assert.equal(report.checks.AI1.value, 1);
  assert.match(report.checks.AI1.detail, /1 of them only in the comment text/);
});

// Duplicates inside a one-to-many export. They are dropped and said out loud, but
// they are a thinned comment log, not a case counted twice, so C4 is not where they
// land: 529 identical rows of 15,689 still collapse to the same 5,083 clean cases.
test("a repeated comment row is dropped and reported, and does not fail C4", () => {
  const { headers, records } = load(FILES.comment_dups);
  const mapping = autoMap(headers, rules);
  const report = runAudit({ records, mapping, headers, rules });
  const s = stats.comments;
  const want = expected.comment_duplicates;
  assert.equal(report.load.shape, "one_row_per_comment");
  assert.equal(report.load.rows, s.rows_with_duplicates);
  assert.equal(report.load.duplicate_rows, s.exact_duplicate_rows_with_duplicates);
  assert.equal(report.load.cases, s.cases, "duplicates must not invent cases");
  assert.equal(report.load.conflict_cases, 0, "the collapse is clean, which is why C4 passes");

  // 1. Case level only: the collapse is clean, so this passes.
  assert.equal(report.checks.C4.outcome, want.C4);

  // 2. Still dropped, still counted, and the likely cause named.
  assert.equal(report.load.dropped[0].rows, s.exact_duplicate_rows_with_duplicates);
  assert.match(report.load.dropped[0].note, /no comment ID or timestamp/);
  assert.match(report.load.dropped[0].note, /floor rather than a count/);

  // 3. A caution on whatever reads comment text or counts, and on nothing else.
  assert.deepEqual(report.cautions.map((c) => c.id), want.cautions);
  assert.equal(report.cautions[0].rows, s.exact_duplicate_rows_with_duplicates);
  const cautioned = Object.values(report.checks).filter((c) => c.cautions).map((c) => c.id);
  assert.deepEqual(cautioned, want.cautioned_checks);
  assert.deepEqual(report.drivers.results.filter((r) => r.cautions).map((r) => r.id), want.cautioned_drivers);

  // A caution is not a block: the cautioned check keeps the verdict it earned, and
  // nothing is locked by it.
  assert.equal(report.checks.AI1.outcome, expected.snapshot.checks.AI1);
  for (const [id, state] of Object.entries(expected.snapshot.signals))
    assert.equal(report.signals.find((x) => x.id === id).state, state, `signal ${id}`);
});

// Requirement 4, stated as its own test rather than left implicit in the snapshot's
// expectations: the new rule must not soften a plain export that repeats a case.
test("a one-row-per-case export with repeated rows still fails C4", () => {
  const row = "LS-1,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent A,Login issue";
  const csv = parseCSV(["case_id,created_at,closed_at,status,owner,reason", row, row,
    "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question"].join("\n"));
  const mapping = autoMap(csv.headers, rules);
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.equal(report.load.shape, "one_row_per_case", "no case spans two distinct rows");
  assert.equal(report.load.duplicate_rows, 1);
  // Two of three rows share a case ID, which is nowhere near the amber band.
  assert.equal(report.checks.C4.outcome, "fail");
  assert.equal(report.checks.C4.value, 2 / 3);
  assert.match(report.checks.C4.detail, /share a case ID/);
  // No comment columns, so nothing is cautioned and no drop note is invented.
  assert.deepEqual(report.cautions, []);
  assert.equal(report.load.dropped[0].note, undefined);
});

// Rows with no case ID at all counted towards C4 before this change and still do:
// nothing tells them apart, which is the same fault by a different route. They are
// named separately, because "shares an ID" and "has no ID" are different things to fix.
test("rows with no case ID still count towards C4, and are named as their own cause", () => {
  const head = "case_id,created_at,closed_at,status,owner,reason";
  const run = (rows) => {
    const csv = parseCSV([head, ...rows].join("\n"));
    return runAudit({ records: csv.records, mapping: autoMap(csv.headers, rules), headers: csv.headers, rules });
  };
  const a = "LS-1,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent A,Login issue";
  const blank = ",2026-01-03 09:00,2026-01-04 09:00,Solved,Agent B,Billing question";
  const c = "LS-2,2026-01-05 09:00,2026-01-06 09:00,Solved,Agent C,SSO";

  const blankOnly = run([a, blank, c]);
  assert.equal(blankOnly.load.no_id_rows, 1);
  assert.equal(blankOnly.checks.C4.value, 1 / 3);
  assert.match(blankOnly.checks.C4.detail, /carries no case ID/);
  assert.doesNotMatch(blankOnly.checks.C4.detail, /shares? a case ID/);

  // Both causes at once are added together and both said, in singular English.
  const both = run([a, a, blank, c]);
  assert.equal(both.checks.C4.value, 3 / 4);
  assert.match(both.checks.C4.detail, /2 rows share a case ID/);
  assert.match(both.checks.C4.detail, /1 row carries no case ID/);
  assert.doesNotMatch(both.checks.C4.detail, /1 rows|carry no case ID/, "no \"1 rows\"");

  // A clean file says so, and nothing is invented about drops that didn't happen.
  const clean = run([a, c]);
  assert.equal(clean.checks.C4.outcome, "pass");
  assert.equal(clean.checks.C4.detail, "No repeated case IDs.");
});

// And the same shape at the scale the demo plants it, against the expectation the
// ordinary exports already carry.
for (const which of ["snapshot", "history"]) {
  test(`${which}: repeated case rows still land on C4 as before`, () => {
    const { report } = audit(which);
    assert.equal(report.load.shape, "one_row_per_case");
    assert.equal(report.checks.C4.outcome, expected[which].checks.C4);
    assert.match(report.checks.C4.detail, /share a case ID/);
    assert.deepEqual(report.cautions, []);
  });
}

// Hand-built, so each of the three causes of a repeated case ID is present once and
// can be told apart by name.
test("true duplicates, comment rows and a case-level conflict are told apart", () => {
  const csv = parseCSV([
    "case_id,created_at,closed_at,status,owner,reason,comment_created_at,comment_body,comment_public",
    // LS-1: three comment rows, case fields agreeing. The file's shape.
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-01 10:00,First reply to the customer about this,Yes",
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-02 10:00,Customer came back with more detail here,Yes",
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-03 10:00,Internal note before closing this one,No",
    // LS-2: one row, then the very same row again. A redundant copy.
    "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,2026-01-01 11:00,Only comment on this case at all,Yes",
    "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,2026-01-01 11:00,Only comment on this case at all,Yes",
    // LS-3: two comment rows whose owner disagrees. A conflict, named and counted.
    "LS-3,2026-01-01 09:00,2026-01-05 09:00,Solved,Agent C,SSO,2026-01-01 12:00,Picked this up from the queue today,Yes",
    "LS-3,2026-01-01 09:00,2026-01-05 09:00,Solved,Agent D,SSO,2026-01-02 12:00,Taking this over from my colleague,Yes",
    // LS-4: case fields blanked on the second row, which is not disagreement.
    "LS-4,2026-01-01 09:00,2026-01-03 09:00,Solved,Agent E,Add users,2026-01-01 13:00,Answered the question for them,Yes",
    "LS-4,,,,,,2026-01-02 13:00,Confirmed they are happy with that,Yes",
  ].join("\n"));
  const mapping = autoMap(csv.headers, rules);
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  const L = report.load;

  assert.equal(L.rows, 9);
  assert.equal(L.cases, 4, "four case IDs, whatever the row count");
  assert.equal(L.shape, "one_row_per_comment");
  assert.equal(L.duplicate_rows, 1, "only LS-2's repeat is identical in every column");
  assert.deepEqual(L.comments_per_case, { min: 1, median: 2, max: 3 });

  // The conflict names the field and counts the cases, and only the real one.
  assert.deepEqual(L.conflicts, [{ field: "owner", label: "Owner", cases: 1 }]);

  // Blanked repeats take the first real value rather than becoming a conflict.
  const byId = new Map(collapseRows({ records: csv.records, headers: csv.headers, map: mapping, rules })
    .cases.map((c) => [c.case_id, c]));
  assert.equal(byId.get("LS-4").status, "Solved");
  assert.equal(byId.get("LS-4").reason, "Add users");
  assert.equal(byId.get("LS-4")._comments.length, 2);
  // First row in file order wins a genuine disagreement, and it is reported.
  assert.equal(byId.get("LS-3").owner, "Agent C");

  // C4 fails here, but on the conflict rather than the copy: one case of four
  // collapsed dirty, which is 25%. The redundant copy is still counted and reported,
  // and on its own it would not have failed anything.
  assert.equal(report.checks.C4.outcome, "fail");
  assert.equal(report.checks.C4.conflict_cases, 1);
  assert.equal(report.checks.C4.value, 1 / 4);
  assert.equal(report.checks.C4.duplicate_rows, 1);
  assert.match(report.checks.C4.detail, /disagree about a case field/);
  // Each case counted once: four cases, not nine.
  assert.equal(report.meta.cases, 4);
  assert.equal(report.meta.rows, 9);
});

// ------------------------------- a comment column mapped as a case field
// From a real comment-row export that needed one mapping corrected by hand. Three
// faults, one cause: `parent_case` holds a value per comment, so it was auto-mapped to
// the case field follow_up_of, the collapse then reported a conflict, and the conflict
// turned resolution time red and was described as cases appearing more than once.

const COMMENT_CONFLICT = [
  "case_id,created_at,closed_at,status,owner,reason,parent_case,comment_created_at,comment_body,comment_public",
  "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,LS-900,2026-01-01 10:00,First reply to the customer about this,Yes",
  "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,LS-901,2026-01-02 10:00,Customer came back with more detail here,Yes",
  // An identical repeated row as well, so the drop note fires on the same run.
  "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,LS-902,2026-01-01 11:00,Only comment on this case at all,Yes",
  "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,LS-902,2026-01-01 11:00,Only comment on this case at all,Yes",
].join("\n");

test("a column that changes between a case's comments is not mapped to a case field", () => {
  const csv = parseCSV(COMMENT_CONFLICT);
  const m = mapColumns({ headers: csv.headers, rules, records: csv.records });
  assert.equal(m.shape, "one_row_per_comment");
  assert.equal(m.map.follow_up_of, undefined, "parent_case varies within a case, so it is not follow_up_of");
  assert.ok(!Object.values(m.map).includes("parent_case"), "and no other case field takes it either");

  // The refusal is reported, with the column named, so the How column can explain it.
  assert.deepEqual(m.refused.follow_up_of, { header: "parent_case", reason: "varies_within_case" });

  // Columns that stay the same across a case's rows are mapped as before.
  for (const k of ["case_id", "created_at", "closed_at", "status", "owner", "reason"])
    assert.ok(m.map[k], `${k} should still map`);
  // And the comment columns still win their own headers.
  assert.equal(m.map.comment_body, "comment_body");
  assert.equal(m.map.comment_at, "comment_created_at");

  // With nothing mis-mapped there is no conflict left to report at all.
  const report = runAudit({ records: csv.records, mapping: m.map, headers: csv.headers, rules });
  assert.deepEqual(report.load.conflicts, []);
  assert.equal(report.checks.C4.outcome, "pass");
});

test("a one-row-per-case export is unaffected by the varying-column rule", () => {
  // Same rule, no grouping to judge: every case is one row, so nothing can vary.
  const csv = parseCSV(["case_id,created_at,closed_at,status,owner,reason,parent_case",
    "LS-1,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent A,Login issue,LS-900",
    "LS-2,2026-01-03 09:00,2026-01-04 09:00,Solved,Agent B,Billing question,LS-901"].join("\n"));
  const m = mapColumns({ headers: csv.headers, rules, records: csv.records });
  assert.equal(m.shape, null);
  assert.equal(m.map.follow_up_of, "parent_case", "a case export's parent_case is still follow_up_of");
  assert.deepEqual(m.refused, {});
});

for (const f of Object.values(FILES)) {
  test(`${f}: the varying-column rule changes no mapping in the demo exports`, () => {
    const { headers, records } = load(f);
    const m = mapColumns({ headers, rules, records });
    assert.deepEqual(m.refused, {}, "no demo column is offered a case field and refused");
    assert.deepEqual(m.map, autoMap(headers, rules), "and the map is what it always was");
  });
}

// A conflict is a fault in named fields, so it reaches only as far as those fields are
// read. These two cases are the same conflict machinery seen from both ends.
test("a conflict only holds back the uses that read the conflicting field", () => {
  const csv = parseCSV(COMMENT_CONFLICT);
  // Forced, as a person would after correcting the mapping by hand.
  const mapping = { ...mapColumns({ headers: csv.headers, rules, records: csv.records }).map, follow_up_of: "parent_case" };
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.deepEqual(report.load.conflicts.map((c) => c.field), ["follow_up_of"]);
  assert.equal(report.checks.C4.outcome, "fail", "the export does have a problem, and C4 still says so");

  // follow_up_of reaches resolution only through B6, which is optional there, so it
  // costs the use its green and nothing more. Red is what this test exists to prevent.
  const res = report.uses.find((u) => u.id === "resolution");
  assert.notEqual(res.outcome, "fail", "a follow-up-of conflict must not turn resolution time red");
  assert.equal(res.outcome, "warn");
  assert.deepEqual(res.conflicts_set_aside, ["follow_up_of"]);
  assert.equal(res.conflicts_are_context_only, true);

  // 3. Named as what it is, not as duplicate cases, on the check and in the blocker.
  assert.equal(report.checks.C4.title, "A column mapped as a case field changes between comments");
  assert.deepEqual(report.checks.C4.conflict_labels, ["Follow-up of"]);
  assert.match(report.checks.C4.fix, /Map that column to a comment field/);
  assert.doesNotMatch(report.checks.C4.title, /appear more than once/);
});

test("a conflict in a field the use does read still holds it back", () => {
  const csv = parseCSV(["case_id,created_at,closed_at,status,owner,reason,comment_created_at,comment_body,comment_public",
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-01 10:00,First reply to the customer about this,Yes",
    "LS-1,2026-01-01 09:00,2026-01-09 09:00,Solved,Agent A,Login issue,2026-01-02 10:00,Customer came back with more detail here,Yes",
    "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,2026-01-01 11:00,Only comment on this case at all,Yes",
  ].join("\n"));
  // Forced past the mapping rule, which would otherwise refuse a varying closed_at.
  const mapping = { ...mapColumns({ headers: csv.headers, rules, records: csv.records }).map, closed_at: "closed_at" };
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.deepEqual(report.load.conflicts.map((c) => c.field), ["closed_at"]);
  // Resolution time is built on closed_at, through C1 and B4, both required.
  const res = report.uses.find((u) => u.id === "resolution");
  assert.equal(res.outcome, "fail");
  assert.ok(res.blockers.includes("C4"));
  assert.equal(res.conflicts_set_aside, undefined, "not set aside: this use reads the field");
});

test("nothing on a run with a failing C4 claims that C4 passes", () => {
  const csv = parseCSV(COMMENT_CONFLICT);
  const mapping = { ...mapColumns({ headers: csv.headers, rules, records: csv.records }).map, follow_up_of: "parent_case" };
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.equal(report.checks.C4.outcome, "fail");
  assert.ok(report.load.duplicate_rows > 0, "and a row was dropped, which is what used to print the claim");

  // Everything the "What was read" box is built from, plus every caution it can show.
  const said = [JSON.stringify(report.load), JSON.stringify(report.cautions)].join(" ");
  assert.doesNotMatch(said, /C4 passes/i);
  // Nothing may assert any check's outcome: a summary of what was read cannot know one.
  assert.doesNotMatch(said, /\b(C\d+|B\d+|AI\d+)\b.{0,24}\b(passes|fails|is green|is red)\b/i);
});

test("a signal built on a conflicting field is cautioned, never locked", () => {
  // open_risk requires last_update_at, so a conflict there is its business.
  const csv = parseCSV(["case_id,created_at,closed_at,status,owner,reason,last_update_at,comment_created_at,comment_body,comment_public",
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-04 09:00,2026-01-01 10:00,First reply to the customer about this,Yes",
    "LS-1,2026-01-01 09:00,2026-01-04 09:00,Solved,Agent A,Login issue,2026-01-06 09:00,2026-01-02 10:00,Customer came back with more detail here,Yes",
    "LS-2,2026-01-01 09:00,2026-01-02 09:00,Solved,Agent B,Billing question,2026-01-02 09:00,2026-01-01 11:00,Only comment on this case at all,Yes",
  ].join("\n"));
  const mapping = { ...mapColumns({ headers: csv.headers, rules, records: csv.records }).map, last_update_at: "last_update_at" };
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.deepEqual(report.load.conflicts.map((c) => c.field), ["last_update_at"]);
  const sig = report.signals.find((x) => x.id === "open_risk");
  assert.ok(sig.cautions && sig.cautions.some((c) => c.id === "conflicting_case_field"));
  assert.notEqual(sig.state, "locked", "a caveat on a number is not a reason to withhold it");
});

// The page shows what was read twice: beside the file picker before a run, and
// under the verdicts after one. They must be the same summary, or the first one
// reports counts the second contradicts.
test("the before-run summary matches the report's own, field for field", () => {
  for (const f of Object.values(FILES)) {
    const { headers, records } = load(f);
    const mapping = autoMap(headers, rules);
    const before = readSummary({ records, headers, map: mapping, rules });
    const after = runAudit({ records, mapping, headers, rules }).load;
    assert.deepEqual(before, after, f);
    // Counts, not arrays: the page formats these with toLocaleString.
    assert.equal(typeof before.cases, "number", f);
    assert.equal(typeof before.rows, "number", f);
    assert.equal(typeof before.comments, "number", f);
    assert.ok(Array.isArray(before.comment_fields), f);
  }
});

test("a one-row-per-case export is still reported as one row per case", () => {
  for (const which of ["snapshot", "history"]) {
    const { report } = audit(which);
    assert.equal(report.load.shape, "one_row_per_case", which);
    assert.equal(report.load.multi_row_cases, 0, which);
    assert.deepEqual(report.load.conflicts, [], which);
    assert.equal(report.load.comments, 0, which);
    assert.deepEqual(report.load.derived, [], `${which}: nothing to derive without comments`);
  }
});

// The polarity trap: Freshdesk publishes `private`, Zendesk publishes `public`, and
// reading one as the other inverts every "latest public comment".
test("an internal-note column is read as the opposite of a public column", () => {
  const rows = (flagCol, a, b) => parseCSV([
    `case_id,created_at,closed_at,status,comment_created_at,comment_body,${flagCol}`,
    `LS-1,2026-01-01 09:00,2026-01-05 09:00,Solved,2026-01-02 09:00,The customer asked us about this one,${a}`,
    `LS-1,2026-01-01 09:00,2026-01-05 09:00,Solved,2026-01-03 09:00,Note to self before closing this off,${b}`,
  ].join("\n"));
  // public=Yes then public=No: the latest public comment is the earlier row.
  const asPublic = rows("comment_public", "Yes", "No");
  // private=No then private=Yes: the same two comments, spelled the other way.
  const asPrivate = rows("comment_private", "No", "Yes");
  const run = (csv) => {
    const mapping = autoMap(csv.headers, rules);
    return { mapping, report: runAudit({ records: csv.records, mapping, headers: csv.headers, rules }) };
  };
  const p = run(asPublic), q = run(asPrivate);
  assert.equal(p.mapping.comment_public, "comment_public");
  assert.equal(q.mapping.comment_private, "comment_private");
  for (const r of [p.report, q.report]) {
    assert.equal(r.load.derived[0].from, "latest_public_comment");
    assert.equal(r.load.derived[0].cases, 1);
  }
  const at = (m, csv) => collapseRows({ records: csv.records, headers: csv.headers, map: m.mapping, rules })
    .cases[0]._comments.filter((c) => c.public === true).map((c) => c.at);
  assert.deepEqual(at(p, asPublic), ["2026-01-02 09:00"]);
  assert.deepEqual(at(q, asPrivate), ["2026-01-02 09:00"], "private=Yes must not read as public");
});

test("with no public or internal column, the last update says it used every comment", () => {
  const csv = parseCSV([
    "case_id,created_at,closed_at,status,comment_created_at,comment_body",
    "LS-1,2026-01-01 09:00,2026-01-05 09:00,Solved,2026-01-02 09:00,The customer asked us about this one",
    "LS-1,2026-01-01 09:00,2026-01-05 09:00,Solved,2026-01-03 09:00,Note to self before closing this off",
  ].join("\n"));
  const mapping = autoMap(csv.headers, rules);
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  const d = report.load.derived[0];
  assert.equal(d.from, "latest_comment");
  assert.match(d.detail, /Internal notes count towards it/);
});

// A mapped column stays mapped: deriving must never quietly overrule the export.
test("a mapped last update column is used as given, not derived", () => {
  const csv = parseCSV([
    "case_id,created_at,closed_at,status,last_update_at,comment_created_at,comment_body,comment_public",
    "LS-1,2026-01-01 09:00,2026-01-05 09:00,Solved,2026-02-01 09:00,2026-01-02 09:00,The customer asked us about this one,Yes",
  ].join("\n"));
  const mapping = autoMap(csv.headers, rules);
  assert.equal(mapping.last_update_at, "last_update_at");
  const report = runAudit({ records: csv.records, mapping, headers: csv.headers, rules });
  assert.deepEqual(report.load.derived, []);
  const c = collapseRows({ records: csv.records, headers: csv.headers, map: mapping, rules }).cases[0];
  assert.equal(c.last_update_at, "2026-02-01 09:00");
});

// Comment columns are case-export columns. A bot file is one row per conversation
// and is never collapsed, so no comment field may reach into bot scope.
test("no comment field is offered a bot export's columns", () => {
  for (const f of Object.values(BOT_FILES))
    assert.deepEqual(Object.keys(autoMap(load(f).headers, rules, "bot")).filter((k) => k.startsWith("comment_")), [], f);
  for (const [k, f] of Object.entries(rules.fields))
    if (f.level === "comment") assert.equal(f.file ?? "case", "case", k);
});

// Every comment column name in the rules was read from a vendor's documentation.
test("every comment column source points at a real reference", () => {
  const sources = rules.comment_column_sources;
  assert.ok(sources && Object.keys(sources).length >= 5, "at least five vendors");
  for (const [vendor, ref] of Object.entries(sources))
    assert.ok(rules.refs[ref], `${vendor} -> ${ref}`);
  assert.ok(Object.values(rules.fields).some((f) => f.level === "comment"));
});

test("the engine reads no files, least of all the answer key", () => {
  const src = readFileSync(new URL("../src/engine.js", import.meta.url), "utf8");
  assert.match(src, /^\/\/ Support Signal engine/, "wrong file");
  for (const forbidden of [/larkspur_bot_truth/, /generation_stats/, /node:fs/, /readFileSync/, /\bfetch\s*\(/, /\brequire\s*\(/])
    assert.doesNotMatch(src, forbidden);
});

// --------------------------------------- a real Salesforce cases-with-comments export
// Four faults a real export hit. Of its column names only "Case Comments" is a real
// header; the rest are illustrative, and none came from Salesforce documentation. So
// nothing here leans on a vendor synonym list: every mapping below is reached from the
// column's shape and from whether it varies within a case.
const SF = HEADERS.salesforce_comment_rows;
const sfMap = () => mapColumns({ headers: SF.headers, rules, records: SF.rows });

// 1. The comment body. "Case Comments" is long free text that differs between the rows
// of one case, so it is not a case field whatever its name half-matches. It was refused
// for follow_up_of by name and then handed straight back to subject by shape, which is
// how the customer's own words went unread in an export full of them.
test("long free text varying within a case is the comment body, not the subject", () => {
  const { map, confidence } = sfMap();
  assert.equal(map.comment_body, "Case Comments");
  assert.equal(confidence.comment_body, "guess");
  assert.equal(map.subject, undefined, "subject must not take a per-comment column");
  assert.equal(map.description, undefined);
  assert.equal(map.resolution_note, undefined);
});

// The same rule on both paths. Before this, the guess pass ignored it: `escalated` was
// refused IsPublished by name and then guessed onto the very same column.
test("a column refused for a case field by name is not guessed back onto it", () => {
  const { map } = sfMap();
  for (const k of Object.keys(rules.fields)) {
    if (k === "case_id" || (rules.fields[k].level || "case") === "comment") continue;
    assert.notEqual(map[k], "Case Comments", `${k} took a per-comment column`);
    assert.notEqual(map[k], "IsPublished", `${k} took a per-comment column`);
    assert.notEqual(map[k], "CommentCreatedDate", `${k} took a per-comment column`);
  }
});

// A refusal and a mapping for one field contradict each other, and the mapping table
// prints both. Whichever is true, the pair cannot be.
test("no field is reported as refused and mapped at once", () => {
  const { map, refused } = sfMap();
  for (const k of Object.keys(refused)) assert.equal(map[k], undefined, `${k} is both`);
});

// And the other half: a refusal names a column, and the banner built from it tells the
// reader to go and map that column. Once something else has taken it, that is stale
// advice about a column already in use, so the refusal has to clear.
test("a refusal clears once its column is mapped elsewhere", () => {
  const { map, refused } = sfMap();
  const used = new Set(Object.values(map));
  for (const [k, r] of Object.entries(refused))
    assert.ok(!used.has(r.header), `${k} still refuses ${r.header}, which is mapped`);
  // IsPublished was turned down for the escalated flag and then read as comment_public.
  assert.equal(map.comment_public, "IsPublished");
  assert.equal(refused.escalated, undefined, "stale refusal for a mapped column");
});

// 2. Shape gates a loose name match. "CommentCreatedDate" overlaps comment_id's own
// name by a word, scoring a partial match, and a column of dates became the comment ID
// while the comment timestamp went unmapped.
test("a date column does not become the comment ID", () => {
  const { map } = sfMap();
  assert.equal(map.comment_at, "CommentCreatedDate", "the timestamp field gets it");
  assert.equal(map.comment_id, undefined, "the ID field does not");
});

// The refusal itself, where the column really is left with nowhere to go: comment_at
// is already taken by name, and every other date field is case-level, so nothing can
// pick this column up. A gap with a reason must not look like a plain gap.
test("a refused column is reported when nothing else can take it", () => {
  const headers = ["case_id", "comment_created_at", "Comment Identifier"];
  const rows = Array.from({ length: 12 }, (_, i) => ({
    case_id: `0000${1000 + (i % 4)}`,
    comment_created_at: `2026-03-1${i % 4} 1${i % 3}:00:00`,
    "Comment Identifier": `2026-04-0${(i % 3) + 1} 09:00:00`,
  }));
  const { map, refused } = mapColumns({ headers, rules, records: rows });
  assert.equal(map.comment_at, "comment_created_at");
  assert.equal(map.comment_id, undefined);
  assert.equal(refused.comment_id?.header, "Comment Identifier");
  assert.equal(refused.comment_id?.reason, "shape_mismatch");
});

test("a yes/no column does not become the comment body", () => {
  const headers = ["case_id", "comment_created_at", "Has Comment Body"];
  const rows = Array.from({ length: 12 }, (_, i) => ({
    case_id: `0000${1000 + (i % 4)}`,
    comment_created_at: `2026-03-1${i % 4} 1${i % 3}:00:00`,
    "Has Comment Body": i % 3 === 1 ? "false" : "true",
  }));
  assert.equal(mapColumns({ headers, rules, records: rows }).map.comment_body, undefined,
    "a yes/no column is not the comment body");
});

// The gate is for loose matches only. A column named exactly as the field is taken on
// its name: the owner of the export gets to say what their column is.
test("an exact name match is trusted even where the values look wrong", () => {
  const headers = ["case_id", "comment body"];
  const rows = Array.from({ length: 12 }, (_, i) => ({
    case_id: `0000${1000 + (i % 4)}`, "comment body": i % 3 === 1 ? "false" : "true",
  }));
  assert.equal(mapColumns({ headers, rules, records: rows }).map.comment_body, "comment body");
});

// --------------------------------------------------------------- 3. no empty passes
// A column that is present and holds nothing. Every check that read its values to
// judge something else passed on it: B3 was green off "0 distinct reasons", and AI2
// printed "Reasons describe customer needs" about a column with no reasons in it.
// Nearly empty is the case that actually turned up: reason filled on 2 cases out of
// 543. Zero is the easy end of the same problem, so both are asserted.
function thinReason(keepCases) {
  const { headers, records } = load("larkspur_snapshot.csv");
  const byCase = new Map();
  for (const r of records) if (!byCase.has(r.case_id)) byCase.set(r.case_id, r);
  const keep = new Set([...byCase.keys()].slice(0, keepCases));
  const thinned = records.map((r) => (keep.has(r.case_id) ? r : { ...r, reason: "" }));
  const mapping = autoMap(headers, rules);
  assert.equal(mapping.reason, "reason", "the column is still mapped");
  return runAudit({ records: thinned, mapping, headers, rules });
}

for (const id of ["B3", "AI2", "AI3", "AI5"]) {
  test(`${id} reports too few to judge when the reason column is nearly empty`, () => {
    const c = thinReason(2).checks[id];
    assert.equal(c.outcome, "too_few", c.detail);
    assert.equal(c.too_few_field, "reason");
    // The counts, so the reader can see how far short it fell.
    assert.match(c.detail, /on 2 of 5,083 cases/);
    assert.match(c.detail, /at least 30 cases and 5%/);
  });

  test(`${id} reports too few to judge when the reason column is empty`, () => {
    const c = thinReason(0).checks[id];
    assert.equal(c.outcome, "too_few", c.detail);
    assert.match(c.detail, /every value is blank/);
  });
}

// The floor is declared, not buried, and both halves of it bite.
test("the evidence floor is declared as a count and a share, and marked provisional", () => {
  const f = rules.evidence_floor;
  assert.ok(Number.isInteger(f.min_cases) && f.min_cases > 0, "min_cases");
  assert.ok(f.min_share > 0 && f.min_share < 1, "min_share");
  assert.equal(f.provisional, true, "a starting point, not evidence");
});

// Enough cases but too small a share, and enough share but too few cases, are each
// below the floor on their own. One floor doing the work of two would miss one.
test("each half of the floor is enough to hold a judgement back", () => {
  const { min_cases, min_share } = rules.evidence_floor;
  const build = (n, total) => {
    const { headers, records } = load("larkspur_snapshot.csv");
    const rows = records.slice(0, total).map((r, i) => ({ ...r, reason: i < n ? "Billing" : "" }));
    return runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  };
  // Comfortably over min_cases, far under min_share.
  const wideThin = build(min_cases * 2, Math.ceil((min_cases * 2) / (min_share / 4)));
  assert.equal(wideThin.checks.AI2.outcome, "too_few", "share floor did not bite");
  // 100% share, under min_cases.
  const narrowFull = build(min_cases - 1, min_cases - 1);
  assert.equal(narrowFull.checks.AI2.outcome, "too_few", "count floor did not bite");
});

// B2 and B1 count how many values there are, so they keep their verdicts whatever the
// floor says: 100% blank is B2's answer, not a reason it can't answer. Turning these
// into "can't tell" would hide the very fault the floor exists to stop being hidden.
test("the checks that count values still report their verdicts", () => {
  for (const keep of [0, 2]) {
    const r = thinReason(keep);
    assert.equal(r.checks.B2.outcome, "fail", `B2 at ${keep}`);
    assert.match(r.checks.B2.detail, /of cases sit in blank or catch-all reasons/);
    assert.equal(r.checks.B1.outcome, "fail", `B1 at ${keep}`);
  }
  // And they declare no requires_values, which is what keeps the floor off them.
  for (const id of ["B1", "B2"])
    assert.equal(rules.checks.find((c) => c.id === id).requires_values, undefined, id);
});

test("signals grouped by reason report too few rather than a finding", () => {
  const r = thinReason(2);
  for (const id of ["agent_shortlist", "theme_movers", "self_help", "keep_human"]) {
    const s = r.signals.find((x) => x.id === id);
    assert.equal(s.state, "too_few", id);
    assert.match(s.reason, /on only 2 of 5,083 cases/, id);
    assert.equal(s.headline, undefined, `${id} must not report a headline`);
  }
});

// "Stable" and "0 candidate reasons" both read as findings. They were the absence of
// anything to find, which is a different thing and has to say so.
test("theme movers does not call a nearly empty reason column stable", () => {
  for (const keep of [0, 2]) {
    const s = thinReason(keep).signals.find((x) => x.id === "theme_movers");
    assert.notEqual(s.headline, "Stable");
  }
});

// The other way to have nothing to compare: plenty of reasons, none of them common
// enough for a move in its share to mean anything. "Stable" is just as wrong here.
test("theme movers reports too few when no reason reaches its case minimum", () => {
  const { headers, records } = load("larkspur_snapshot.csv");
  const spread = records.map((r, i) => ({ ...r, reason: `Reason ${i % 400}` }));
  const r = runAudit({ records: spread, mapping: autoMap(headers, rules), headers, rules });
  const min = rules.signals.find((x) => x.id === "theme_movers").params.min_cases_per_reason;
  const s = r.signals.find((x) => x.id === "theme_movers");
  assert.equal(s.state, "too_few", s.headline ?? s.reason);
  assert.match(s.reason, new RegExp(`${min} or more cases`));
  assert.match(s.reason, /The most common, \u201cReason \d+\u201d, has \d+\./, "says how many it had");
  // The column itself is full, so this is the per-reason minimum biting, not the floor.
  assert.equal(r.checks.B1.outcome, "pass");
});

test("the AI readiness verdict says the text is there and the reason too thin", () => {
  const u = thinReason(2).uses.find((x) => x.id === "ai");
  assert.deepEqual(u.too_few_fields, ["reason"]);
  assert.match(u.too_few_note, /contact reason/, "names the thin field");
  assert.match(u.too_few_note, /only 2 of 5,083 cases/, "says how many");
  assert.match(u.too_few_note, /subject|description/, "says the wording is there");
  assert.notEqual(u.outcome, "pass");
});

// A use whose declared fields all clear the floor says nothing, or the note is wallpaper.
test("a use with nothing short carries no note", () => {
  const { report } = audit("history");
  for (const u of report.uses) assert.equal(u.too_few_note, undefined, u.id);
});

// A share that rounds to 0.0% next to a count of 2 invites the reader to disbelieve
// one of the two numbers.
test("a share too small to print is not shown as zero", () => {
  assert.match(thinReason(2).checks.AI2.detail, /under 0\.1%/);
});

// ------------------------------------------- 4. what an optional column is, and buys
// An optional field is a choice, and the label alone does not say enough to make it.
test("every optional field says what it is and what it unlocks", () => {
  const optional = Object.entries(rules.fields)
    .filter(([, f]) => !f.required && (f.file || "case") !== "bot");
  assert.ok(optional.length >= 25, `${optional.length} optional fields`);
  for (const [k, f] of optional) {
    assert.ok(f.means, `${k} has no means`);
    assert.ok(f.unlocks, `${k} has no unlocks`);
    // A sentence, not a word, and not an essay in a table cell.
    assert.ok(f.means.length >= 8 && f.means.length <= 80, `${k} means: ${f.means}`);
    assert.ok(f.unlocks.length >= 12 && f.unlocks.length <= 160, `${k} unlocks: ${f.unlocks}`);
    // Both render mid-sentence: `means` inside the label's brackets, `unlocks` after
    // "Unlocks". A trailing full stop would double up against the one the page adds.
    assert.ok(!/[.]$/.test(f.means), `${k} means ends in a full stop`);
    assert.ok(!/[.]$/.test(f.unlocks), `${k} unlocks ends in a full stop`);
  }
});

test("the follow-up field says it wants the ID of the original case", () => {
  assert.equal(rules.fields.follow_up_of.label, "Follow-up of");
  assert.equal(rules.fields.follow_up_of.means, "ID of the original case");
});

// The title shown next to an empty column, in the check list and in the blocker list
// on the use. Both the pass and the failure title are claims about the values, so on a
// column with none they are each false: the blocker line read "Reasons describe teams,
// not customers" about an export with no reasons in it at all.
test("a column too thin to judge is not titled with a claim about its values", () => {
  const r = thinReason(2);
  for (const id of ["B3", "AI2", "AI3", "AI5"]) {
    const def = rules.checks.find((c) => c.id === id);
    assert.ok(def.too_few_title, `${id} has no too_few_title`);
    assert.equal(r.checks[id].title, def.too_few_title, id);
    assert.notEqual(r.checks[id].title, def.title, `${id} claims the pass case`);
    assert.notEqual(r.checks[id].title, def.failure_title, `${id} claims the failure case`);
  }
});

// ------------------------------------------------- guessing a visibility polarity
// comment_public and comment_private are the same shape and opposite meanings, so a
// column of yes/no values fits both and the winner was whichever was declared first.
// Read the wrong way round it inverts every "latest public comment" in silence, which
// is the single mistake the pair of fields exists to prevent.
test("a polarity field is guessed only onto a header that carries the polarity", () => {
  const rows = (name) => Array.from({ length: 12 }, (_, i) => ({
    case_id: `0000${1000 + (i % 4)}`,
    comment_created_at: `2026-03-1${i % 4} 1${i % 3}:00:00`,
    [name]: i % 3 === 1 ? "false" : "true",
  }));
  const mapOf = (name) => mapColumns({ headers: ["case_id", "comment_created_at", name], rules, records: rows(name) }).map;

  // Says which polarity it is, so the guess is safe to make.
  assert.equal(mapOf("IsPublished").comment_public, "IsPublished");
  assert.equal(mapOf("Visible To Customer").comment_public, "Visible To Customer");
  assert.equal(mapOf("Internal Only").comment_private, "Internal Only");

  // Says nothing. A visible gap beats a coin toss that silently inverts the answer.
  for (const name of ["Flag 2", "Comment Attribute", "Custom Checkbox"]) {
    const m = mapOf(name);
    assert.equal(m.comment_public, undefined, `${name} guessed as public`);
    assert.equal(m.comment_private, undefined, `${name} guessed as private`);
  }
});

// The guard is on guessing only. A header that names the field is taken on its name.
test("a polarity field still matches a header that names it", () => {
  const headers = ["case_id", "comment_created_at", "comment public"];
  const rows = Array.from({ length: 12 }, (_, i) => ({
    case_id: `0000${1000 + (i % 4)}`,
    comment_created_at: `2026-03-1${i % 4} 1${i % 3}:00:00`,
    "comment public": i % 3 === 1 ? "false" : "true",
  }));
  const { map, confidence } = mapColumns({ headers, rules, records: rows });
  assert.equal(map.comment_public, "comment public");
  assert.equal(confidence.comment_public, "name");
});

// Only the two polarity fields carry the guard, or it becomes a general brake on
// inference: the demo's opaque-column test relies on a guess with no word to go on.
test("the polarity guard is declared, and only where polarity is the risk", () => {
  const guarded = Object.entries(rules.fields).filter(([, f]) => f.guess_requires_word).map(([k]) => k);
  assert.deepEqual(guarded.sort(), ["comment_private", "comment_public"]);
  for (const k of guarded)
    for (const w of rules.fields[k].guess_requires_word)
      assert.match(w, /^[a-z]+$/, `${k}: ${w} must be one lowercase word`);
});

// ------------------------------------------ the file in the bot slot is a bot export
// B11 passed on the case export loaded into the bot slot. Bot-scope matching finds a
// column for nearly every bot field in almost any export -- here bot_claimed_resolved
// landed on a prose resolution note and bot_reopens on a CSAT score -- and the green
// path asked only whether a linked-cases column existed. Nothing checked there was
// anything to audit: 5,108 conversations, 0 claimed resolutions, green.
const botSlot = (p) => ({ records: p.records, headers: p.headers,
  mapping: mapColumns({ headers: p.headers, rules, scope: "bot", records: p.records }).map });

function withBot(bot) {
  const { headers, records } = load("larkspur_snapshot.csv");
  return runAudit({ records, mapping: autoMap(headers, rules), headers, bot, rules });
}

test("the case export in the bot slot is recognised as the same file", () => {
  const cases = load("larkspur_snapshot.csv");
  const r = withBot(botSlot(cases));
  assert.equal(r.checks.B11.outcome, "warn");
  assert.equal(r.checks.B11.bot_same_as_cases, true);
  assert.equal(r.meta.bot_same_as_cases, true);
  assert.equal(r.checks.B11.title, rules.checks.find((c) => c.id === "B11").same_file_title);
  assert.match(r.checks.B11.detail, /same file as the case export/);
  // And it is not reported as a usable basis for the audit.
  assert.equal(r.resolution_audit.basis, "none");
  assert.equal(r.uses.find((u) => u.id === "resolution_audit").outcome, "needs_human");
});

test("a file with no claimed resolutions cannot pass B11", () => {
  const cases = load("larkspur_snapshot.csv");
  // A row short, so the same-file branch cannot be what catches it.
  const r = withBot(botSlot({ ...cases, records: cases.records.slice(0, -1) }));
  assert.equal(r.meta.bot_same_as_cases, false, "must be caught on its own merits");
  assert.equal(r.checks.B11.outcome, "too_few");
  assert.equal(r.meta.bot_claimed, 0);
  assert.match(r.checks.B11.detail, /nothing for the audit to check/);
  assert.match(r.checks.B11.detail, /probably not one/, "says it probably isn't a bot export");
  assert.equal(r.uses.find((u) => u.id === "resolution_audit").outcome, "needs_human");
});

// The guard must not cost a real bot export its verdict. Both demo bot files keep the
// outcome they had, and the audit still runs on the one that can be audited.
test("a genuine bot export still passes and is still audited", () => {
  const full = withBot(botSlot(load("larkspur_bot_with_history.csv")));
  assert.equal(full.checks.B11.outcome, "pass");
  assert.equal(full.resolution_audit.basis, "case_links");
  assert.ok(full.resolution_audit.claimed > 0, "claimed resolutions were counted");
  assert.equal(full.meta.bot_claimed, full.resolution_audit.claimed, "one count, two readers");
  assert.equal(full.uses.find((u) => u.id === "resolution_audit").outcome, "pass");

  const snap = withBot(botSlot(load("larkspur_bot_snapshot.csv")));
  assert.equal(snap.checks.B11.outcome, "warn");
  assert.equal(snap.resolution_audit.basis, "account_and_timing");
  assert.equal(snap.checks.B11.title, rules.checks.find((c) => c.id === "B11").warn_title,
    "the amber that means account-and-timing keeps its own title");
});

// Same-file detection compares structure and three rows, so a file that merely looks
// similar is judged on its own merits rather than dismissed.
test("a different bot file is not mistaken for the case file", () => {
  const cases = load("larkspur_snapshot.csv");
  for (const f of ["larkspur_bot_snapshot.csv", "larkspur_bot_with_history.csv"])
    assert.equal(looksLikeSameFile(cases.records, cases.headers, botSlot(load(f))), false, f);
  // Identical content in a new array is still the same file.
  const copy = { records: cases.records.map((r) => ({ ...r })), headers: [...cases.headers], mapping: {} };
  assert.equal(looksLikeSameFile(cases.records, cases.headers, copy), true, "a copy is the same file");
  // One changed cell in a checked row is not.
  const edited = { ...copy, records: copy.records.map((r, i) => (i === 0 ? { ...r, case_id: "CHANGED" } : r)) };
  assert.equal(looksLikeSameFile(cases.records, cases.headers, edited), false);
});

// ------------------------------------------------- which build produced this report
// There were three version numbers -- engine, package and rules -- bumped by hand and
// none agreeing. There is now one, kept in rules.yaml. The report carries it and the
// build id, and nothing else that looks like a version.
test("the report carries one version and the build that produced it", () => {
  const { report } = audit("history");
  assert.match(report.meta.version, /^\d+\.\d+\.\d+$/, "version");
  assert.equal(report.meta.version, String(rules.meta.version), "the report's version is the rules version");
  assert.ok(report.meta.build, "no build id in the report");
  assert.equal(report.meta.engine, undefined, "a second version number is back in the report");
  assert.equal(report.meta.rules, undefined, "a second version number is back in the report");
});

test("package.json carries the same version as the rules", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(pkg.version, String(rules.meta.version));
});

test("the engine declares no version of its own", () => {
  const src = readFileSync(new URL("../src/engine.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /ENGINE_VERSION/);
});

// The committed build id must be the placeholder. A real SHA here would mean dist no
// longer matches a fresh build, and the workflow's staleness gate would fail forever.
test("the committed build id is a placeholder, not a commit", () => {
  const compiled = JSON.parse(readFileSync(new URL("../dist/rules.json", import.meta.url)));
  assert.equal(compiled.meta.build, "unstamped");
  assert.equal(audit("history").report.meta.build, "unstamped");
});

// The stamp has to run after the staleness check and before the upload. Reordering
// these silently breaks either the gate or the traceability it exists to allow.
test("the deploy workflow stamps the build after checking dist is fresh", () => {
  const wf = readFileSync(new URL("../.github/workflows/pages.yml", import.meta.url), "utf8");
  const stale = wf.indexOf("Fail if dist is stale");
  const stamp = wf.indexOf("npm run stamp");
  const upload = wf.indexOf("upload-pages-artifact");
  assert.ok(stale > 0 && stamp > 0 && upload > 0, "a step is missing from the workflow");
  assert.ok(stale < stamp, "stamping before the staleness check would break the check");
  assert.ok(stamp < upload, "stamping after the upload would deploy an unstamped page");
});

// A signal state the panel doesn't know about renders as "On" with an empty headline,
// which is how too_few first reached the page looking like a reported finding with
// nothing in it. Both halves of that are asserted: the engine never reports a state
// without something to show, and the panel handles every state the engine emits.
test("a signal either reports a number or says why it cannot", () => {
  for (const r of [thinReason(2), thinReason(0), audit("history").report, audit("comments").report]) {
    for (const s of r.signals) {
      if (s.state === "on" || s.state === "caution") {
        assert.ok(s.headline, `${s.id} is ${s.state} with no headline`);
      } else {
        assert.ok(s.reason, `${s.id} is ${s.state} with no reason`);
        assert.equal(s.headline, undefined, `${s.id} is ${s.state} but reports a headline`);
      }
    }
  }
});

// This test existed and still missed ambiguous_dates reaching the page as "On" with an
// empty headline, because none of the reports it sampled produced that state. The
// sample is the weak part, so every report that can produce a distinct state belongs in
// it -- including the ones defined later in this file.
test("the page handles every signal state the engine can emit", () => {
  const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  const seen = new Set();
  const samples = [thinReason(2), audit("history").report, audit("comments").report,
    proseReason(), ambiguousDateExport(), ambiguousDateExport({ settle: "mixed" })];
  for (const r of samples) for (const s of r.signals) seen.add(s.state);
  // Every state the engine can reach: on, caution, locked, too_few, free_text,
  // ambiguous_dates. If a sample stops producing one, the count catches it.
  assert.ok(seen.size >= 5, `only saw ${[...seen].join(", ")}`);
  for (const state of seen)
    assert.ok(app.includes(state), `src/app.js never mentions the signal state "${state}"`);

  // And the panel must name it, not merely mention it somewhere: a state missing from
  // the lookup renders as "On" with nothing to show, which is what went wrong.
  const named = app.slice(app.indexOf("const STATE = {"), app.indexOf("const STATE = {") + 400);
  for (const state of seen)
    if (state !== "on" && state !== "caution")
      assert.ok(named.includes(state), `the signal panel's STATE lookup is missing "${state}"`);
});

// ============================================================ nothing echoes the export
// The page promises the export never leaves the browser. It kept that promise and then
// handed the reader a report to paste elsewhere: with a free-text column mapped to
// contact reason, AI2's detail and the copied JSON carried hundreds of complete case
// summaries, names and email addresses among them.
//
// The test maps one long free-text column to each field that echoes, in turn, and walks
// the whole report. Each cell carries a marker past the cap, so any value reproduced
// beyond it is caught wherever in the report it surfaced -- including places nothing
// renders, like the audit's by_conversation, which the copy button serialises anyway.
const CAP = rules.echo.max_chars;

// Every string in the report, with the path that reached it, so a failure names the site.
function walkStrings(node, path = "report", out = []) {
  if (typeof node === "string") out.push([path, node]);
  else if (Array.isArray(node)) node.forEach((v, i) => walkStrings(v, `${path}[${i}]`, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) walkStrings(v, `${path}.${k}`, out);
  return out;
}

// A prose cell: a short readable head, then a marker and a tail that must never appear.
// The marker sits beyond the cap, so a clipped value keeps the head and loses the rest.
const LEAK = "NEVER-ECHO-THIS";
const proseCell = (i) => `Customer ${i} reports the overnight export has failed again since Tuesday `
  + `${LEAK} and asks to be called back on 07700 900${String(i).padStart(3, "0")} or at person${i}@example.com`;

// The fields a value can reach the report through, from the echo inventory: the
// category and id fields quoted in a detail, a signal row, a headline or an extra.
const ECHOING_FIELDS = ["reason", "group", "owner", "account_id", "exit_event", "channel", "priority", "account_size", "segment"];

for (const field of ECHOING_FIELDS) {
  test(`no report string echoes a long ${field} value past the cap`, () => {
    const { headers, records } = load("larkspur_snapshot.csv");
    const col = headers.find((h) => h === field) ?? field;
    const rows = records.map((r, i) => ({ ...r, [col]: proseCell(i) }));
    const mapping = autoMap(headers, rules);
    // Mapped by hand, which is one of the three routes a column can arrive by and the
    // one no matcher gate can stop.
    mapping[field] = col;
    const report = runAudit({ records: rows, mapping, headers, rules });

    const strings = walkStrings(report);
    assert.ok(strings.length > 50, "the walk found almost nothing, so it proves nothing");

    // 1. The marker, and anything after it, must appear nowhere at all.
    const leaked = strings.filter(([, v]) => v.includes(LEAK) || v.includes("@example.com") || /07700 900\d{3}/.test(v));
    assert.deepEqual(leaked.map(([p]) => p), [], `a value leaked past the cap into: ${leaked.map(([p]) => p).join(", ")}`);

    // 2. And no run of any source value longer than the cap, marker or not. This is the
    //    general form: it catches a site that quotes the readable head at full length.
    const sources = [...new Set(rows.map((r) => r[col]))];
    const tooLong = [];
    for (const [path, v] of strings) {
      for (const src of sources) {
        for (let start = 0; start + CAP + 1 <= src.length; start += 8) {
          const run = src.slice(start, start + CAP + 1);
          if (v.includes(run)) { tooLong.push(`${path}: ${run.slice(0, 30)}...`); break; }
        }
        if (tooLong.length) break;
      }
      if (tooLong.length) break;
    }
    assert.deepEqual(tooLong, [], `a value exceeded ${CAP} characters at ${tooLong[0]}`);
  });
}

// The guard must not be satisfied by emitting nothing anywhere: a report that says
// nothing passes a leak test trivially. On a genuine short-label column the quotes
// still appear, so the cap is doing the work rather than a blanket silence.
test("a genuine category column is still quoted, so the guard is not blanket silence", () => {
  const { report } = audit("snapshot");
  const quotes = walkStrings(report).filter(([, v]) => /“[^”]+”/.test(v));
  assert.ok(quotes.length > 0, "no value is quoted anywhere, so the leak tests prove nothing");
  for (const [path, v] of quotes)
    for (const m of v.matchAll(/“([^”]*)”/g))
      assert.ok(m[1].length <= CAP, `${path} quotes ${m[1].length} characters: ${m[1].slice(0, 50)}`);
});

// The leak tests above are satisfied by refusal: a prose column is turned down
// outright, so they never exercise the character cap. This one does. The values are
// single-token labels, short enough on average for the column to count as a category
// and so to be quotable, but each one longer than the cap on its own.
test("a quotable value longer than the cap is clipped, not refused", () => {
  const { headers, records } = load("larkspur_snapshot.csv");
  const LABELS = [
    "Billing-and-invoicing-escalation-tier-two-queue-alpha",
    "Login-and-single-sign-on-failure-after-the-upgrade-bravo",
    "Payroll-run-blocked-by-a-stale-scheduled-credential-charlie",
  ];
  const rows = records.map((r, i) => ({ ...r, reason: LABELS[i % LABELS.length] }));
  const report = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });

  // Quotable: one word each, so this is a category as far as the guard is concerned.
  assert.notEqual(report.checks.B3.outcome, "free_text", "these are labels, not prose");

  const strings = walkStrings(report);
  const quotes = [];
  for (const [path, v] of strings)
    for (const m of v.matchAll(/“([^”]*)”/g)) quotes.push([path, m[1]]);
  assert.ok(quotes.length > 0, "nothing was quoted, so the clip is still untested");
  for (const [path, q] of quotes) assert.ok(q.length <= CAP, `${path} quotes ${q.length} chars`);

  // At least one quote is a clipped label rather than a short placeholder, or this
  // test would pass on a report that only ever quoted "(blank)".
  const clipped = quotes.filter(([, q]) => q.endsWith("…"));
  assert.ok(clipped.length > 0, `no quote was clipped; saw ${JSON.stringify(quotes.slice(0, 4))}`);
  // And the clip keeps the readable head, so it is still worth printing.
  for (const [, q] of clipped) assert.ok(LABELS.some((l) => l.startsWith(q.slice(0, -1))), q);

  // No full label survives anywhere, including the signal rows and the JSON-only extras.
  for (const [path, v] of strings)
    for (const l of LABELS) assert.ok(!v.includes(l), `${path} carries a whole label`);
});

// ---------------------------------------- a category field holding free text
// 468 distinct values over 543 cases, sentences long, was accepted as contact reason
// and judged as a reason taxonomy: near-duplicate pairs, team-type wording, demand
// concentration, all computed over prose. However the column arrived -- by name, by
// guess, or mapped by hand, which no matcher gate can stop -- it is not a category.
function proseReason() {
  const { headers, records } = load("larkspur_snapshot.csv");
  const rows = records.map((r, i) => ({
    ...r,
    reason: `Customer ${i} could not complete the overnight export and asked us to look at the scheduled job`,
  }));
  const mapping = autoMap(headers, rules);
  mapping.reason = "reason";
  return runAudit({ records: rows, mapping, headers, rules });
}

for (const id of ["B2", "B3", "AI2", "AI3", "AI5"]) {
  test(`${id} refuses to judge a free-text column as categories`, () => {
    const c = proseReason().checks[id];
    assert.equal(c.outcome, "free_text", c.detail);
    assert.equal(c.free_text_field, "reason");
    // What it found, and where the column probably belongs.
    assert.match(c.detail, /distinct values across/);
    assert.match(c.detail, /averaging \d+(\.\d+)? words/);
    assert.match(c.detail, /Resolution note/, "says where to put it instead");
    // And a title that does not assert the check's own ordinary conclusion.
    const def = rules.checks.find((x) => x.id === id);
    assert.notEqual(c.title, def.title, `${id} claims its pass case`);
    assert.notEqual(c.title, def.failure_title, `${id} claims its failure case`);
  });
}

test("signals grouped by reason refuse a free-text column too", () => {
  const r = proseReason();
  for (const id of ["agent_shortlist", "theme_movers", "self_help", "keep_human"]) {
    const s = r.signals.find((x) => x.id === id);
    assert.equal(s.state, "free_text", id);
    assert.match(s.reason, /Resolution note/, id);
    assert.equal(s.headline, undefined, `${id} must not report a headline`);
    assert.deepEqual(s.rows ?? [], [], `${id} must not table prose`);
  }
});

// The floor comes first. Two long values are too few to tell anything about, including
// whether they are free text, so a confident shape diagnosis would be the wrong answer.
test("too few to judge beats looks-like-free-text", () => {
  const { headers, records } = load("larkspur_snapshot.csv");
  const byCase = new Map();
  for (const r of records) if (!byCase.has(r.case_id)) byCase.set(r.case_id, r);
  const keep = new Set([...byCase.keys()].slice(0, 2));
  const rows = records.map((r) => (keep.has(r.case_id)
    ? { ...r, reason: "Customer could not complete the overnight export and asked us to look at the job" }
    : { ...r, reason: "" }));
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.checks.AI2.outcome, "too_few", r.checks.AI2.detail);
  assert.equal(r.checks.B3.outcome, "too_few");
});

// And a real taxonomy is untouched: the demo exports keep every verdict they had, which
// the pinned expectations already assert. This pins the gate's own silence on them.
test("a genuine category column is not called free text", () => {
  for (const which of ["snapshot", "history", "comments"]) {
    const { report } = audit(which);
    for (const id of ["B2", "B3", "AI2", "AI3", "AI5"])
      assert.notEqual(report.checks[id].outcome, "free_text", `${which} ${id}`);
    for (const s of report.signals) assert.notEqual(s.state, "free_text", `${which} ${s.id}`);
  }
});

// The thresholds are declared, provisional, and generous enough that the case which
// prompted them sits well clear of both.
test("the free-text thresholds are declared and marked provisional", () => {
  const ft = rules.category_free_text;
  assert.ok(ft.max_unique_share > 0 && ft.max_unique_share <= 1);
  assert.ok(ft.max_avg_words >= 1);
  assert.equal(ft.provisional, true);
  // 468 distinct over 543 cases is 0.86 unique: comfortably past the line, as it should be.
  assert.ok(468 / 543 > ft.max_unique_share, "the reported case must trip the share test");
});

// The page and the README both promise that the report quotes only short labels from
// the columns mapped as contact reason and group. That is a promise about this code,
// so it is held here: add a quote site for any other field and this fails, before the
// promise quietly becomes false.
test("only contact reason and group are ever quoted back", () => {
  const cases = load("larkspur_with_history.csv");
  const history = load("larkspur_history_log.csv").records;
  // Two fields are left alone because overwriting them breaks the run rather than
  // testing it: status decides whether a case reads as closed, and marking it locks
  // the group signals; case_id is the key the cases are grouped by, and marking it
  // collapses 5,083 cases into six. Either way nothing is quoted and the test passes
  // while proving nothing, which is the failure mode this assertion exists to avoid.
  const SKIP = new Set(["status", "case_id"]);
  const FIELDS = Object.entries(rules.fields)
    .filter(([k, f]) => (f.file || "case") !== "bot" && ["category", "id"].includes(f.shape) && !SKIP.has(k))
    .map(([k]) => k);
  const mark = (f, i) => `MK-${f.toUpperCase()}-${i % 6}`;
  const rows = cases.records.map((r, i) => {
    const o = { ...r };
    for (const f of FIELDS) if (f in o) o[f] = mark(f, i);
    return o;
  });
  const bot = load("larkspur_bot_with_history.csv");
  const report = runAudit({
    records: rows, mapping: autoMap(cases.headers, rules), headers: cases.headers, rules, history,
    bot: { records: bot.records, headers: bot.headers,
      mapping: mapColumns({ headers: bot.headers, rules, scope: "bot", records: bot.records }).map },
  });
  const blob = JSON.stringify(report);
  const quoted = FIELDS.filter((f) => blob.includes(`MK-${f.toUpperCase()}-`));
  assert.deepEqual(quoted.sort(), ["group", "reason"],
    "the promise in the page and the README names reason and group only");

  // And the promise is not vacuous: both really are quoted here, so a change that
  // stopped quoting them would show up as a wording problem rather than pass silently.
  const signals = report.signals.filter((s) => (s.rows || []).length);
  assert.ok(signals.length >= 2, "no signal tabled anything, so this proves nothing");
});

// =========================================================== ambiguous day/month dates
// 03/12/2026 is the third of December or the twelfth of March and the value cannot say
// which. It was read day-first, silently, so a US-ordered export came out with its days
// and months swapped and nothing reported it. Every row below is a row from issue #4.
const iso = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 10));

// Issue table 1: the slash form read both ways, and refused without an order.
for (const [value, dayFirst, monthFirst] of [
  ["12/03/2026", "2026-03-12", "2026-12-03"],
  ["03/12/2026", "2026-12-03", "2026-03-12"],
  ["01/02/2026", "2026-02-01", "2026-01-02"],
]) {
  test(`${value} reads both ways and neither by default`, () => {
    assert.equal(iso(parseDate(value, "day_first")), dayFirst);
    assert.equal(iso(parseDate(value, "month_first")), monthFirst);
    assert.equal(parseDate(value), null, "no order means no guess");
  });
}

// Issue fault 2: Date.UTC(2026, 24, 3) is January 2028. An impossible date must fail.
for (const [value, order] of [["03/25/2026", "day_first"], ["25/25/2026", "day_first"],
  ["25/25/2026", "month_first"], ["31/02/2026", "day_first"], ["02/31/2026", "month_first"],
  ["2026-02-30", null], ["2026-13-01", null], ["2025-02-29", null]]) {
  test(`${value} read ${order ?? "as ISO"} fails to parse rather than rolling over`, () => {
    assert.equal(parseDate(value, order), null);
  });
}

test("a leap day is a real date and still parses", () => {
  assert.equal(iso(parseDate("2024-02-29")), "2024-02-29");
  assert.equal(iso(parseDate("29/02/2024", "day_first")), "2024-02-29");
});

// Issue table 3: the three separators disagreed. The slash form took a day-first
// branch, the dotted form fell through to Date.parse and came out month-first, and a
// dotted European date above the 12th parsed to null.
test("slash, dot and dash give the same answer for the same date", () => {
  for (const order of ["day_first", "month_first"]) {
    const got = ["12/03/2026", "12.03.2026", "12-03-2026"].map((v) => iso(parseDate(v, order)));
    assert.equal(new Set(got).size, 1, `${order}: ${JSON.stringify(got)}`);
  }
  // The value that used to be unreadable in the dotted form.
  assert.equal(iso(parseDate("25.03.2026", "day_first")), "2026-03-25");
  // A mismatched pair of separators is not a date.
  assert.equal(parseDate("12/03.2026", "day_first"), null);
});

test("an unambiguous form needs no order at all", () => {
  for (const v of ["2026-03-12", "12 March 2026", "March 12, 2026", "2026-03-12 14:30"])
    assert.equal(iso(parseDate(v)), "2026-03-12", v);
});

// ---------------------------------------------------------- the order, per column
test("a value above 12 in the first position settles the column day-first", () => {
  const o = dateOrderOf(["12/03/2026", "25/03/2026", "01/02/2026"]);
  assert.equal(o.order, "day_first");
  assert.equal(o.basis, "settled");
  assert.equal(o.settled_by, 1, "one value is enough to settle the column");
  assert.equal(o.examined, 3);
});

test("a value above 12 in the second position settles the column month-first", () => {
  const o = dateOrderOf(["03/12/2026", "03/25/2026", "01/02/2026"]);
  assert.equal(o.order, "month_first");
  assert.equal(o.basis, "settled");
});

test("a column where nothing settles the order is ambiguous, not guessed", () => {
  const o = dateOrderOf(["01/02/2026", "12/03/2026", "05/06/2026"]);
  assert.equal(o.order, null, "no order was invented");
  assert.equal(o.basis, "ambiguous");
  assert.equal(o.ambiguous, 3);
});

test("a column with values above 12 in both positions is two formats, not an order", () => {
  const o = dateOrderOf(["25/03/2026", "03/25/2026", "01/02/2026"]);
  assert.equal(o.order, null);
  assert.equal(o.basis, "mixed");
  assert.equal(o.day_first_values, 1);
  assert.equal(o.month_first_values, 1);
});

test("a column of ISO dates has no order to settle", () => {
  const o = dateOrderOf(["2026-03-12", "2026-01-02", "12 March 2026"]);
  assert.equal(o.basis, "unambiguous");
  assert.equal(o.examined, 0);
});

// Inference runs before any order is known, so it asks whether either order would read
// the value. The old guard against Date.parse reading "CASE-42" as a year must hold.
test("column inference still tells dates from ID-shaped tokens", () => {
  for (const v of ["12/03/2026", "03/25/2026", "25.03.2026", "2026-03-12"])
    assert.equal(looksLikeDate(v), true, v);
  for (const v of ["CASE-42", "ACC-0637", "2026-02-30", "", "LS-14255"])
    assert.equal(looksLikeDate(v), false, v);
});

// ------------------------------------------- an export whose date order nothing settles
// Written so every date falls on the 12th or below, which is the case that cannot be
// settled from the values and so must not be guessed.
function ambiguousDateExport({ settle = null, chosen = {} } = {}) {
  const rows = [];
  for (let i = 1; i <= 60; i++) {
    const d = (i % 11) + 1, mo = (i % 9) + 1;
    rows.push({
      case_id: `LS-${i}`,
      created_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026 09:00`,
      closed_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026 17:00`,
      last_update_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026 18:00`,
      status: "Solved", reason: ["Billing", "Login issue", "Rota sync"][i % 3],
      owner: ["A. Patel", "J. Okafor"][i % 2], group: ["Tier 1", "Tier 2"][i % 2],
    });
  }
  // One value that can only be read one way, when the test wants a column settled.
  // `settle` settles every date column; `settleCreatedOnly` settles just the one, which
  // is how the per-column rule is tested.
  const only = (v) => { rows[0].created_at = v; };
  const all = (v) => { rows[0].created_at = v; rows[0].closed_at = v; rows[0].last_update_at = v; };
  if (settle === "day_first") all("25/03/2026 09:00");
  if (settle === "month_first") all("03/25/2026 09:00");
  if (settle === "created_only") only("25/03/2026 09:00");
  if (settle === "mixed") { rows[0].created_at = "25/03/2026 09:00"; rows[1].created_at = "03/25/2026 09:00"; }
  const headers = Object.keys(rows[0]);
  return runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules, date_order: chosen });
}

test("an export whose date order nothing settles is reported, not guessed", () => {
  const r = ambiguousDateExport();
  const o = r.load.date_order.created_at;
  assert.equal(o.basis, "ambiguous");
  assert.equal(o.order, null, "no order was invented");
});

for (const id of ["B4", "AI6"]) {
  test(`${id} is held back while the date order is unclear`, () => {
    const c = ambiguousDateExport().checks[id];
    assert.equal(c.outcome, "ambiguous_dates", c.detail);
    assert.equal(c.ambiguous_date_field, "created_at");
    assert.match(c.detail, /could be either day-first or month-first/);
    assert.match(c.detail, /Choose the order in the mapping table/);
    // And not titled with a claim about the dates themselves.
    const def = rules.checks.find((x) => x.id === id);
    assert.notEqual(c.title, def.title);
    assert.notEqual(c.title, def.failure_title);
  });
}

// B4 is the check that counts impossible dates, so holding it back matters most: with
// the dates unread every closed case looks as if it has no closing date, and B4 would
// have reported the whole column as impossible.
test("B4 does not report unread dates as impossible dates", () => {
  const c = ambiguousDateExport().checks.B4;
  assert.equal(c.outcome, "ambiguous_dates");
  assert.doesNotMatch(c.detail, /impossible or contradictory/);
});

test("signals built on durations are held back too", () => {
  const r = ambiguousDateExport();
  for (const id of ["slow_passed", "handoff", "theme_movers", "open_risk", "agent_shortlist", "self_help", "keep_human"]) {
    const s = r.signals.find((x) => x.id === id);
    assert.equal(s.state, "ambiguous_dates", `${id} ran on unread dates`);
    assert.equal(s.headline, undefined, `${id} reported a headline`);
  }
});

test("C1 still passes, because the columns are present whatever the order", () => {
  // A column nobody can read is still a column. C1 asks only whether it is there.
  assert.equal(ambiguousDateExport().checks.C1.outcome, "pass");
});

// One value above 12 settles the whole column, and everything runs.
for (const [settle, order] of [["day_first", "day_first"], ["month_first", "month_first"]]) {
  test(`one ${settle} value settles the columns and releases the checks`, () => {
    const r = ambiguousDateExport({ settle });
    assert.equal(r.load.date_order.created_at.order, order);
    assert.equal(r.load.date_order.created_at.basis, "settled");
    assert.equal(r.load.date_order.closed_at.order, order);
    assert.notEqual(r.checks.B4.outcome, "ambiguous_dates");
    assert.notEqual(r.checks.AI6.outcome, "ambiguous_dates");
  });
}

// Pooling. A file is written by one system, so a column nothing settles is read the way
// the file's settled columns are read. This replaces the earlier per-column-only rule,
// under which settling one column left its siblings ambiguous and held B4 back on a
// file that plainly said how its dates were written.
test("a column nothing settles borrows the order the file settles", () => {
  const r = ambiguousDateExport({ settle: "created_only" });
  assert.equal(r.load.date_order.created_at.basis, "settled");
  const borrowed = r.load.date_order.closed_at;
  assert.equal(borrowed.basis, "inferred");
  assert.equal(borrowed.order, "day_first", "the order the file settled");
  assert.deepEqual(borrowed.inferred_from, ["Created"], "names where the order came from");
  // And both checks now run, where B4 used to be held back.
  assert.notEqual(r.checks.AI6.outcome, "ambiguous_dates");
  assert.notEqual(r.checks.B4.outcome, "ambiguous_dates");
});

test("an inferred order can be overridden by hand", () => {
  const r = ambiguousDateExport({ settle: "created_only", chosen: { closed_at: "month_first" } });
  assert.equal(r.load.date_order.closed_at.basis, "chosen");
  assert.equal(r.load.date_order.closed_at.order, "month_first");
  // The column that settled itself is unaffected by the override on its sibling.
  assert.equal(r.load.date_order.created_at.basis, "settled");
});

// Two columns settling opposite ways is a fact about the file, not an order to lend.
test("columns that settle opposite ways lend nothing", () => {
  const rows = [];
  for (let i = 1; i <= 40; i++) {
    const d = (i % 11) + 1, mo = (i % 9) + 1;
    rows.push({ case_id: `LS-${i}`, status: "Solved",
      created_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026`,
      closed_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026`,
      last_update_at: `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/2026` });
  }
  rows[0].created_at = "25/03/2026";      // only valid day-first
  rows[0].closed_at = "03/25/2026";       // only valid month-first
  const headers = Object.keys(rows[0]);
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.load.date_order.created_at.order, "day_first", "each settled column keeps its own");
  assert.equal(r.load.date_order.closed_at.order, "month_first");
  assert.equal(r.load.date_order.last_update_at.basis, "ambiguous", "no single order to lend");
});

test("a mixed column says it holds two formats and stays held back", () => {
  const r = ambiguousDateExport({ settle: "mixed" });
  const o = r.load.date_order.created_at;
  assert.equal(o.basis, "mixed");
  assert.equal(r.checks.B4.outcome, "ambiguous_dates");
  assert.match(r.checks.B4.detail, /two date formats in one column/);
  assert.match(r.checks.B4.title, /holds two date formats/);
});

// The user's choice is the way out of an ambiguous column, and it must actually work.
test("choosing an order releases the checks and is recorded as a choice", () => {
  const r = ambiguousDateExport({ chosen: { created_at: "month_first", closed_at: "month_first" } });
  const o = r.load.date_order.created_at;
  assert.equal(o.order, "month_first");
  assert.equal(o.basis, "chosen");
  assert.notEqual(r.checks.B4.outcome, "ambiguous_dates");
  assert.notEqual(r.signals.find((s) => s.id === "handoff").state, "ambiguous_dates");
});

// The choice has to change the answer, or it is a control that does nothing.
test("the chosen order changes the dates that come out", () => {
  const day = ambiguousDateExport({ chosen: { created_at: "day_first", closed_at: "day_first" } });
  const month = ambiguousDateExport({ chosen: { created_at: "month_first", closed_at: "month_first" } });
  assert.notEqual(day.checks.AI6.detail, month.checks.AI6.detail,
    "the two readings span different numbers of months");
});

test("what was read says the order and how it was decided", () => {
  const amb = ambiguousDateExport().load.date_order.created_at;
  assert.equal(amb.basis, "ambiguous");
  assert.ok(amb.examined > 0, "says how many values it looked at");
  const settled = ambiguousDateExport({ settle: "day_first" }).load.date_order.created_at;
  assert.equal(settled.settled_by, 1, "says how many values settled it");
  const chosen = ambiguousDateExport({ chosen: { created_at: "day_first" } }).load.date_order.created_at;
  assert.equal(chosen.basis, "chosen");
});

// The demo exports are ISO throughout, so none of this should touch them.
test("an ISO export is unaffected by any of this", () => {
  for (const which of ["snapshot", "history", "comments"]) {
    const { report } = audit(which);
    for (const [field, o] of Object.entries(report.load.date_order))
      assert.equal(o.basis, "unambiguous", `${which} ${field}`);
    assert.notEqual(report.checks.B4.outcome, "ambiguous_dates", which);
    for (const s of report.signals) assert.notEqual(s.state, "ambiguous_dates", `${which} ${s.id}`);
  }
});

// ======================================================= formats real exports arrive in
// 1. TWELVE-HOUR CLOCKS. "2:05 PM" was read as 02:05 and "12:05 AM" as 12:05 --
// midnight reported as midday, twelve hours out on every row carrying one.
const at = (t) => (t == null ? null : new Date(t).toISOString().slice(11, 16));

for (const [value, want] of [
  ["3/25/2026 2:05 PM", "14:05"],
  ["3/25/2026 2:05 pm", "14:05"],
  ["3/25/2026 2:05 AM", "02:05"],
  ["3/25/2026 12:05 AM", "00:05"],   // midnight, not midday
  ["3/25/2026 12:05 PM", "12:05"],   // midday, not midnight plus twelve
  ["3/25/2026 11:59 PM", "23:59"],
  ["3/25/2026 12:00 AM", "00:00"],
  ["3/25/2026 14:30", "14:30"],      // a 24-hour clock still works
]) {
  test(`${value} reads as ${want}`, () => assert.equal(at(parseDate(value, "month_first")), want));
}

test("AM and PM work on ISO timestamps too", () => {
  assert.equal(at(parseDate("2026-03-25 2:05 PM")), "14:05");
  assert.equal(at(parseDate("2026-03-25 12:05 AM")), "00:05");
});

test("an hour that cannot carry a meridiem is refused, not wrapped", () => {
  for (const v of ["3/25/2026 13:05 PM", "3/25/2026 0:05 AM", "3/25/2026 25:00"])
    assert.equal(parseDate(v, "month_first"), null, v);
});

// 2. TWO-DIGIT YEARS. "25/03/26" returned null.
test("a two-digit year is read, under the same order rules", () => {
  assert.equal(parseDate("25/03/26", "day_first") != null, true);
  assert.equal(new Date(parseDate("25/03/26", "day_first")).toISOString().slice(0, 10), "2026-03-25");
  assert.equal(parseDate("25/03/26", "month_first"), null, "25 is not a month either way");
  assert.equal(new Date(parseDate("03/25/26", "month_first")).toISOString().slice(0, 10), "2026-03-25");
  // And with a clock attached.
  assert.equal(at(parseDate("25/03/26 2:05 PM", "day_first")), "14:05");
});

test("the century rule is a fixed pivot, declared, and applied both sides of it", () => {
  const pivot = rules.date_order.two_digit_year_pivot;
  assert.equal(twoDigitYearPivot(), pivot, "the engine uses the declared pivot");
  const y = (v, o) => new Date(parseDate(v, o)).toISOString().slice(0, 4);
  assert.equal(y("25/03/00", "day_first"), "2000");
  assert.equal(y("25/03/69", "day_first"), "2069");
  assert.equal(y("25/03/70", "day_first"), "1970");
  assert.equal(y("25/03/99", "day_first"), "1999");
  // Stated in the report, not left for the reader to work out.
  assert.match(rules.date_order.century_rule, /00-69/);
  assert.match(rules.date_order.century_rule, /70-99/);
});

test("a two-digit year does not swallow a four-digit one", () => {
  assert.equal(new Date(parseDate("25/03/2026", "day_first")).toISOString().slice(0, 4), "2026");
  // Five digits is not a year at all.
  assert.equal(parseDate("25/03/20265", "day_first"), null);
});

// A column of two-digit years is detected and the century rule reported.
test("a two-digit-year column is read and says which century it used", () => {
  const rows = [];
  for (let i = 1; i <= 40; i++) {
    const d = (i % 11) + 1, mo = (i % 9) + 1;
    const v = `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/26`;
    rows.push({ case_id: `LS-${i}`, created_at: v, closed_at: v, status: "Solved" });
  }
  rows[0].created_at = "25/03/26";   // settles the column day-first
  rows[0].closed_at = "25/03/26";
  const headers = Object.keys(rows[0]);
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  const o = r.load.date_order.created_at;
  assert.equal(o.order, "day_first");
  assert.ok(o.two_digit_years > 0, "says the column used two-digit years");
  assert.equal(o.readable, o.values, "every value was read");
  assert.notEqual(r.checks.B4.outcome, "ambiguous_dates");
});

// 3. UNREADABLE COLUMNS MUST BE LOUD. An unparsed value reached the checks as null,
// exactly like an absent one, so a column of text in the created-date slot was reported
// as cases with missing dates rather than as a column that could not be read.
function unreadableDateExport(values) {
  const rows = values.map((v, i) => ({
    case_id: `LS-${i + 1}`, created_at: v, closed_at: "2026-03-20", status: "Solved",
  }));
  const headers = Object.keys(rows[0]);
  return runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
}

test("a column whose values are not dates says so and holds the checks back", () => {
  const junk = Array.from({ length: 40 }, (_, i) => `Week ${i % 8} of the rollout`);
  const r = unreadableDateExport(junk);
  const o = r.load.date_order.created_at;
  assert.equal(o.basis, "unreadable");
  assert.equal(o.readable, 0);
  assert.equal(o.values, 40);
  const c = r.checks.B4;
  assert.equal(c.outcome, "ambiguous_dates", c.detail);
  assert.match(c.detail, /parse as a date, in any format this reads/);
  assert.match(c.title, /could not be read/);
  // The whole point: not reported as missing dates.
  assert.doesNotMatch(c.detail, /impossible or contradictory/);
});

test("blanks are not unreadable, and an empty column is not either", () => {
  // Mostly blank, the few values readable: a missing-date problem, not a reading one.
  const mostlyBlank = Array.from({ length: 40 }, (_, i) => (i < 3 ? "2026-03-12" : ""));
  const r = unreadableDateExport(mostlyBlank);
  assert.notEqual(r.load.date_order.created_at.basis, "unreadable",
    "blank values must not count against readability");
  // Entirely blank: nothing to read either way.
  const allBlank = unreadableDateExport(Array.from({ length: 40 }, () => ""));
  assert.notEqual(allBlank.load.date_order.created_at.basis, "unreadable");
});

test("a column mostly readable with some junk is still read", () => {
  const mixed = Array.from({ length: 40 }, (_, i) => (i < 6 ? "not a date" : "2026-03-12"));
  const r = unreadableDateExport(mixed);
  const o = r.load.date_order.created_at;
  assert.notEqual(o.basis, "unreadable", "34 of 40 readable is above the floor");
  assert.equal(o.readable, 34);
  assert.ok(o.readable_share > rules.date_order.min_readable_share);
});

test("the readable floor is declared and provisional", () => {
  const f = rules.date_order.min_readable_share;
  assert.ok(f > 0 && f <= 1, "a share between 0 and 1");
  assert.ok(rules.date_order.unreadable && rules.date_order.unreadable_title, "wording for it");
});

// A US export in the shape one actually arrives in: month-first, 12-hour clock.
test("a US export with a 12-hour clock reads end to end", () => {
  const rows = [];
  for (let i = 1; i <= 40; i++) {
    const d = (i % 20) + 1, mo = (i % 9) + 1;
    const stamp = `${mo}/${d}/2026`;
    rows.push({ case_id: `LS-${i}`, created_at: `${stamp} 9:15 AM`, closed_at: `${stamp} 4:45 PM`,
      status: "Solved", reason: ["Billing", "Login issue"][i % 2] });
  }
  const headers = Object.keys(rows[0]);
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  const o = r.load.date_order.created_at;
  assert.equal(o.order, "month_first", "a day above 12 in the second position settles it");
  assert.equal(o.basis, "settled");
  assert.equal(o.readable, o.values, "every value read, 12-hour clock and all");
  assert.notEqual(r.checks.B4.outcome, "ambiguous_dates");
  // Same day, 9:15 to 16:45, so nothing is closed before it was created.
  assert.equal(r.checks.B4.outcome, "pass", r.checks.B4.detail);
});

// ------------------------------------------------------- which statuses mean closed
// The pattern matched its letters anywhere in the word, so "Unresolved" and
// "Incomplete" read as closed. Forty open cases with no close date came back as forty
// contradictions between status and dates, and B4 went red on a clean file.
test("a status is closed on a whole word, never on a fragment of one", () => {
  for (const s of ["Closed", "Solved", "Resolved", "Done", "Complete", "Completed", "auto-closed", "Closed_Won", "Resolved - awaiting survey",
    // Closed with an unhappy ending is still closed.
    "Closed - not resolved", "Closed (Not Resolved)", "Closed as duplicate"])
    assert.equal(isClosedStatus(s), true, s);
  for (const s of ["Unresolved", "Unsolved", "Incomplete", "Not resolved", "Not yet closed", "not_done", "Open", "Pending", "On hold", "Reopened", ""])
    assert.equal(isClosedStatus(s), false, s);
});

test("open cases whose status contains the letters of a closed one are not contradictions", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push({ case_id: `U-${i}`, created_at: "2026-01-05", closed_at: "", status: i % 2 ? "Unresolved" : "Incomplete" });
  for (let i = 0; i < 40; i++) rows.push({ case_id: `R-${i}`, created_at: "2026-01-05", closed_at: "2026-01-07", status: "Resolved" });
  const headers = ["case_id", "created_at", "closed_at", "status"];
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.checks.B4.outcome, "pass", r.checks.B4.detail);
});

// ------------------------------------------------------------ no vendor in a verdict
// AI6 measured volume "against Forethought's published" minimums, in its metric and
// in the detail it printed. A tool that takes no side cannot have a check that reads
// as measuring you against one supplier. The source stays cited; the wording is neutral.
const VENDORS = /forethought|intercom|zendesk|\bada\b|decagon|salesforce|agentforce|freshdesk|hubspot/i;
test("AI6 names no vendor in what it reports", () => {
  for (const which of ["snapshot", "history"]) {
    const c = audit(which).report.checks.AI6;
    assert.doesNotMatch(String(c.detail), VENDORS, c.detail);
  }
  const def = rules.checks.find((c) => c.id === "AI6");
  for (const key of ["title", "failure_title", "metric"]) assert.doesNotMatch(String(def[key]), VENDORS, `${key}: ${def[key]}`);
});

test("AI6 reads its minimums from the rules", () => {
  const strict = structuredClone(rules);
  strict.checks.find((c) => c.id === "AI6").params.min_history_cases = 1;
  strict.checks.find((c) => c.id === "AI6").params.min_monthly_email_chat = 1;
  assert.equal(audit("history", null, strict).report.checks.AI6.outcome, "pass");
  assert.equal(audit("history").report.checks.AI6.outcome, expected.history.checks.AI6);
});

// ------------------------------------------------------ an average shows its count
// Handed off versus held printed "CSAT 4.20" against "CSAT 3.80" and never said how
// many surveys either rested on.
test("the handoff signal shows how many responses each CSAT average rests on", () => {
  const sig = audit("history").report.signals.find((x) => x.id === "handoff");
  assert.equal(sig.rows.length, 2);
  for (const row of sig.rows) assert.match(row[2], /^CSAT \d\.\d\d from [\d,]+ responses$/, row[2]);
});

test("a CSAT average below the evidence floor is withheld, with the count", () => {
  const { headers, records } = load(FILES.history);
  const mapping = autoMap(headers, rules);
  let kept = 0;
  const thin = records.map((r) => {
    if (!String(r[mapping.csat_score] ?? "").trim()) return r;
    return ++kept <= 12 ? r : { ...r, [mapping.csat_score]: "" };
  });
  const report = runAudit({ records: thin, mapping, headers, history: load("larkspur_history_log.csv").records, rules });
  const sig = report.signals.find((x) => x.id === "handoff");
  const cells = sig.rows.map((r) => r[2]);
  for (const c of cells) assert.match(c, /too few responses to average \(\d+\)|no responses/, c);
  for (const c of cells) assert.doesNotMatch(c, /\d\.\d\d/, `an average was printed: ${c}`);
});

// ------------------------------------------- what the churn chart may be read as saying
// A flag that survived the controls was tagged "holds" under a heading about churn
// drivers. The export has no date for when an account left, and a dozen flags are
// tested with no allowance for there being a dozen, so "still associated" is as far as
// it goes, and the report says why.
test("the driver test says it shows association, and how many flags it tested", () => {
  const d = audit("history").report.drivers;
  assert.equal(d.tested, d.results.length);
  assert.equal(d.survives_label, "still associated");
  assert.match(d.disclaimer, /associations, not causes/i);
  assert.match(d.disclaimer, new RegExp(`with ${d.results.length} flags`));
  assert.doesNotMatch(d.disclaimer, /\{tested\}/, "the placeholder was printed raw");
});

test("the page never tags a surviving flag as one that holds or causes", () => {
  const app = readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /holds: "holds"/);
  assert.doesNotMatch(app, /hold up<\/strong>/);
  assert.match(app, /still associated with churn/);
  assert.match(app, /d\.disclaimer/);
});

// ------------------------------------------------- wording follows the period covered
// Theme movers said "last quarter versus the nine months before" and the volume flag
// said "in the year", whatever the file covered. A four-month export was described as
// twelve.
const span = (records, mapping, days) => {
  const t = records.map((r) => parseDate(r[mapping.created_at])).filter((x) => x != null);
  const end = Math.max(...t);
  return records.filter((r) => { const c = parseDate(r[mapping.created_at]); return c != null && c > end - days * 86400000; });
};

test("theme movers describes the period the export actually covers", () => {
  const full = audit("history").report.signals.find((x) => x.id === "theme_movers");
  assert.match(full.detail, /the last 91 days versus the \d+ months before/, full.detail);
  assert.doesNotMatch(full.detail, /nine months/);

  const { headers, records } = load(FILES.history);
  const mapping = autoMap(headers, rules);
  const short = runAudit({ records: span(records, mapping, 150), mapping, headers, rules }).signals.find((x) => x.id === "theme_movers");
  assert.match(short.detail || short.reason, /versus the (\d+ days|[12] months?) before|too little before/, short.detail || short.reason);
});

test("theme movers will not compare a quarter with nothing before it", () => {
  const { headers, records } = load(FILES.history);
  const mapping = autoMap(headers, rules);
  const sig = runAudit({ records: span(records, mapping, 100), mapping, headers, rules }).signals.find((x) => x.id === "theme_movers");
  assert.equal(sig.state, "too_few", sig.detail);
  assert.match(sig.reason, /This export covers \d+ days/);
  assert.equal(sig.rows, undefined, "a comparison was still printed");
});

test("no wording assumes the export covers a year", () => {
  // Judged on what the report says, not on the source: the comments explaining the
  // fix quote the old wording.
  const { report } = audit("history");
  assert.doesNotMatch(JSON.stringify([report.signals, report.drivers, report.checks]), /in the year|nine months/);
  for (const sig of rules.signals) assert.doesNotMatch(String(sig.shows), /nine months|in the year/, sig.id);
  const vol = report.drivers.results.find((x) => x.id === "volume");
  assert.equal(vol.label, "10 or more cases in this export");
});

// ---------------------------------------------------------- semicolons and tabs
// Excel saves "CSV" with semicolons wherever the comma is the decimal mark. A
// comma-only reader took such a file as one column and blamed missing columns.
test("a semicolon or tab separated export reads the same as its comma twin", () => {
  const text = readFileSync(new URL(`../data/${FILES.snapshot}`, import.meta.url), "utf8");
  const comma = parseCSV(text);
  const want = runAudit({ records: comma.records, mapping: autoMap(comma.headers, rules), headers: comma.headers, rules });
  for (const d of [";", "\t"]) {
    // Rebuilt field by field, so a comma inside a quoted value survives the switch.
    const q = (v) => (/["\n\r;\t,]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const twin = [comma.headers.map(q).join(d), ...comma.records.map((r) => comma.headers.map((h) => q(r[h])).join(d))].join("\n");
    const got = parseCSV(twin);
    assert.equal(got.delimiter, d);
    assert.deepEqual(got.headers, comma.headers);
    assert.deepEqual(got.records, comma.records);
    const rep = runAudit({ records: got.records, mapping: autoMap(got.headers, rules), headers: got.headers, rules });
    for (const id of Object.keys(want.checks)) assert.equal(rep.checks[id].outcome, want.checks[id].outcome, `${id} with ${JSON.stringify(d)}`);
  }
});

test("the separator is read from the header line, outside quotes", () => {
  assert.equal(parseCSV("a,b,c\n1,2,3\n").delimiter, ",");
  assert.equal(parseCSV("a;b;c\n1;2;3\n").delimiter, ";");
  assert.equal(parseCSV("a\tb\tc\n1\t2\t3\n").delimiter, "\t");
  // A semicolon inside a quoted header is text, not a separator.
  assert.deepEqual(parseCSV('"Reason; detail",b\nx,y\n').headers, ["Reason; detail", "b"]);
  // A comma decimal in the data must not outvote the header.
  assert.deepEqual(parseCSV("id;score\n1;4,5\n").records, [{ id: "1", score: "4,5" }]);
  // One column and no separator at all is still a file.
  assert.deepEqual(parseCSV("id\n1\n2\n").headers, ["id"]);
  // A byte-order mark does not hide the first header.
  assert.deepEqual(parseCSV("\ufeffa;b\n1;2\n").headers, ["a", "b"]);
});

test("Excel's sep= line is honoured and is not read as a header", () => {
  // Both line endings: Excel on Windows writes CR LF, and that was the one missed.
  for (const nl of ["\n", "\r\n"]) {
    const got = parseCSV(["sep=;", "a;b", "1;2", ""].join(nl));
    assert.deepEqual(got.headers, ["a", "b"], JSON.stringify(nl));
    assert.deepEqual(got.records, [{ a: "1", b: "2" }], JSON.stringify(nl));
  }
  // The hint wins even where the header would have voted for a comma.
  assert.deepEqual(parseCSV("sep=;\r\n\"a,x\";b\r\n1;2\r\n").headers, ["a,x", "b"]);
});

// A change log with day/month-ambiguous dates used to throw inside C3 and blank the
// whole report. It must report C3 as unclear and carry on.
test("C3 reports a change log with ambiguous dates instead of throwing", () => {
  const headers = ["case_id", "created_at", "closed_at", "status"];
  const records = [{ case_id: "A", created_at: "2026-03-01 09:00", closed_at: "2026-03-03 09:00", status: "Solved" }];
  const history = [{ case_id: "A", changed_at: "03/04/2026 10:00", field: "owner", old_value: "a", new_value: "b" }];
  const r = runAudit({ records, mapping: autoMap(headers, rules), headers, history, rules });
  assert.equal(r.checks.C3.outcome, "ambiguous_dates");
});

// ---------- time in each status (T1 to T4) ----------
// The demo's fuller status trail, read as the change log of the history export.
// Expected verdicts and the planted flaws are in data/expected.json under
// history_status, and in DATASHEET.md.
{
  const { headers, records } = load("larkspur_with_history.csv");
  const log = load("larkspur_history_log_status.csv").records;
  const mapping = autoMap(headers, rules);
  const run = (status_meaning) => runAudit({ records, mapping, headers, history: log, rules, status_meaning });
  const undecided = run({});
  const want = expected.history_status;
  for (const [id, v] of Object.entries(want.undecided.checks))
    test(`history_status undecided: ${id} is ${v}`, () => assert.equal(undecided.checks[id].outcome, v, undecided.checks[id].detail));
  test("history_status undecided: use time_in_state", () =>
    assert.equal(undecided.uses.find((u) => u.id === "time_in_state").outcome, want.undecided.uses.time_in_state));
  test("history_status: T2's share is the planted 90%", () =>
    assert.equal(undecided.checks.T2.value.toFixed(3), (stats.status.intact_share).toFixed(3)));
  test("history_status: the picker lists every planted status, and suggests none for the custom one", () => {
    assert.deepEqual(undecided.status_labels.map((l) => l.label).sort(), [...stats.status.labels].sort());
    const none = undecided.status_labels.filter((l) => !l.suggested).map((l) => l.label);
    assert.deepEqual(none, want.undecided.unsuggested);
  });
  // What the picker does: take every suggestion, then decide the one it couldn't.
  const meaning = Object.fromEntries(undecided.status_labels.map((l) => [l.label, l.suggested || "waiting_other"]));
  const decided = run(meaning);
  for (const [id, v] of Object.entries(want.decided.checks))
    test(`history_status decided: ${id} is ${v}`, () => assert.equal(decided.checks[id].outcome, v, decided.checks[id].detail));
  test("history_status decided: use time_in_state", () =>
    assert.equal(decided.uses.find((u) => u.id === "time_in_state").outcome, want.decided.uses.time_in_state));
  test("history_status: every check outside T is unchanged from the original log", () => {
    const base = runAudit({ records, mapping, headers, history: load("larkspur_history_log.csv").records, rules });
    for (const id of Object.keys(base.checks).filter((k) => !k.startsWith("T")))
      assert.equal(decided.checks[id].outcome, base.checks[id].outcome, id);
  });
}

// Inline data from here: each test names the input a real export will bring.
const tisCases = (rows) => ({ headers: ["case_id", "created_at", "closed_at", "status"],
  records: rows.map(([case_id, status]) => ({ case_id, created_at: "2026-03-01 09:00", closed_at: status === "Solved" ? "2026-03-03 09:00" : "", status })) });
const tisRun = (cases, history, status_meaning = {}) => {
  const { headers, records } = tisCases(cases);
  return runAudit({ records, mapping: autoMap(headers, rules), headers, history, rules, status_meaning });
};
const ch = (case_id, changed_at, old_value, new_value, extra = {}) => ({ case_id, changed_at, field: "status", old_value, new_value, ...extra });

test("T1 is not_in_export with no change log, and with a change log holding no status rows", () => {
  assert.equal(tisRun([["A", "Solved"]], null).checks.T1.outcome, "not_in_export");
  const r = tisRun([["A", "Solved"]], [{ case_id: "A", changed_at: "2026-03-01 10:00", field: "owner", old_value: "x", new_value: "y" }]);
  assert.equal(r.checks.T1.outcome, "not_in_export");
  assert.match(r.checks.T1.detail, /no status rows/);
});

test("T1 warns when only a customer-wait total is present", () => {
  const headers = ["case_id", "created_at", "closed_at", "status", "requester_wait_minutes"];
  const records = [{ case_id: "A", created_at: "2026-03-01 09:00", closed_at: "2026-03-02 09:00", status: "Solved", requester_wait_minutes: "60" }];
  const r = runAudit({ records, mapping: autoMap(headers, rules), headers, history: null, rules });
  assert.equal(r.checks.T1.outcome, "warn");
});

test("T2 counts a change that doesn't start where the last one ended as a break", () => {
  const r = tisRun([["A", "Solved"], ["B", "Solved"], ["C", "Solved"]], [
    ch("A", "2026-03-01 10:00", "New", "Open"), ch("A", "2026-03-02 10:00", "Open", "Solved"),
    ch("B", "2026-03-01 10:00", "New", "Open"), ch("B", "2026-03-02 10:00", "Open", "Solved"),
    ch("C", "2026-03-01 10:00", "New", "Open"), ch("C", "2026-03-02 10:00", "Pending", "Solved"),
  ]);
  assert.equal(r.checks.T2.value.toFixed(3), "0.667");
  assert.equal(r.checks.T2.outcome, "fail");
});

test("T2 counts a trail that ends on a different status from the case export as a break", () => {
  const r = tisRun([["A", "Pending"]], [ch("A", "2026-03-01 10:00", "New", "Open")]);
  assert.equal(r.checks.T2.value, 0);
});

test("T2 reads status rows whatever the field is called: Status, state, padded", () => {
  const r = tisRun([["A", "Solved"]], [
    { ...ch("A", "2026-03-01 10:00", "New", "Open"), field: " Status " },
    { ...ch("A", "2026-03-02 10:00", "Open", "Solved"), field: "state" },
    { case_id: "A", changed_at: "2026-03-01 11:00", field: "ticket_status_reason", old_value: "x", new_value: "y" },
  ]);
  assert.equal(r.checks.T1.detail.startsWith("2 status changes"), true, r.checks.T1.detail);
  assert.equal(r.checks.T2.value, 1);
});

test("T2 keeps file order for changes made in the same minute", () => {
  const r = tisRun([["A", "Solved"]], [
    ch("A", "2026-03-01 10:00", "New", "Open"), ch("A", "2026-03-01 10:00", "Open", "Pending"),
    ch("A", "2026-03-02 10:00", "Pending", "Solved"),
  ]);
  assert.equal(r.checks.T2.value, 1);
});

test("T2 is ambiguous_dates when the change log's dates can be read either way", () => {
  const r = tisRun([["A", "Solved"]], [ch("A", "03/04/2026 10:00", "New", "Open"), ch("A", "05/06/2026 10:00", "Open", "Solved")]);
  assert.equal(r.checks.T2.outcome, "ambiguous_dates");
});

test("a change log that starts after the case was created still checks the trail it has", () => {
  // History switched on mid-case: the first status row starts from Open, not New.
  const r = tisRun([["A", "Solved"]], [ch("A", "2026-03-02 10:00", "Open", "Solved")]);
  assert.equal(r.checks.T2.outcome, "pass");
});

test("T3 needs a human until every status has a meaning, and a status left undecided keeps it there", () => {
  const h = [ch("A", "2026-03-01 10:00", "New", "Open"), ch("A", "2026-03-02 10:00", "Open", "Solved")];
  assert.equal(tisRun([["A", "Solved"]], h).checks.T3.outcome, "needs_human");
  assert.equal(tisRun([["A", "Solved"]], h, { New: "working", Open: "working" }).checks.T3.outcome, "needs_human");
  assert.equal(tisRun([["A", "Solved"]], h, { New: "working", Open: "working", Solved: "closed" }).checks.T3.outcome, "pass");
  assert.equal(tisRun([["A", "Solved"]], h, { New: "working", Open: "working", Solved: "nonsense" }).checks.T3.outcome, "needs_human");
});

test("T4 passes with changed_by on the status rows and warns without it", () => {
  const h = [ch("A", "2026-03-01 10:00", "New", "Open", { changed_by: "automation" }), ch("A", "2026-03-02 10:00", "Open", "Solved", { changed_by: "agent" })];
  assert.equal(tisRun([["A", "Solved"]], h).checks.T4.outcome, "pass");
  assert.equal(tisRun([["A", "Solved"]], h.map(({ changed_by, ...x }) => x)).checks.T4.outcome, "warn");
});

test("status suggestions match whole words, longest phrase first", () => {
  assert.equal(suggestStatusMeaning("On-hold", rules), "waiting_other");
  assert.equal(suggestStatusMeaning("Pending", rules), "waiting_customer");
  assert.equal(suggestStatusMeaning("Awaiting customer", rules), "waiting_customer");
  assert.equal(suggestStatusMeaning("Reopened", rules), null);   // "open" inside a word is not open
  assert.equal(suggestStatusMeaning("Awaiting Engineering", rules), null);
});

test("status labels are not listed when the status column holds prose", () => {
  const long = "The customer said they would get back to us after checking with their payroll team";
  const r = tisRun([["A", long], ["B", long + " again"]], [ch("A", "2026-03-01 10:00", "New", long)]);
  assert.deepEqual(r.status_labels, []);
  assert.doesNotMatch(JSON.stringify(r.checks.T3), /payroll/);
});

test("statusTrails and statusLabels: both sides of a change count, once per case", () => {
  const t = statusTrails([ch("A", "2026-03-01 10:00", "New", "Open"), ch("A", "2026-03-02 10:00", "Open", "Solved"), ch("B", "2026-03-01 10:00", "Open", "Solved")]);
  assert.deepEqual(statusLabels(t), [{ label: "Open", cases: 2 }, { label: "Solved", cases: 2 }, { label: "New", cases: 1 }]);
});

// ------------------------------------------------------------ zones, epochs, clocks
// An API export says which zone its clock is in, and the offset was ignored: 10:00Z
// and 10:00+05:30 read as the same moment.
const isoZ = (v, o) => { const t = parseDate(v, o); return t == null ? null : new Date(t).toISOString(); };
test("a time zone offset moves the moment, and no offset leaves it as written", () => {
  assert.equal(isoZ("2026-03-01T10:00:00Z"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("2026-03-01T10:00:00+05:30"), "2026-03-01T04:30:00.000Z");
  assert.equal(isoZ("2026-03-01 10:00:00 -0500"), "2026-03-01T15:00:00.000Z");
  assert.equal(isoZ("2026-03-01T10:00:00.123456+00:00"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("2026-03-01T10:00:00"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("01/03/2026 10:00 PM +01:00", "day_first"), "2026-03-01T21:00:00.000Z");
  // An offset no clock uses is not an offset.
  assert.equal(isoZ("2026-03-01T10:00:00+25:00"), "2026-03-01T10:00:00.000Z");
});

test("hasZone tells a value that names its zone from one that does not", () => {
  for (const v of ["2026-03-01T10:00:00Z", "2026-03-01T10:00:00+05:30", "2026-03-01 10:00 UTC", "1772359200"]) assert.equal(hasZone(v), true, v);
  for (const v of ["2026-03-01T10:00:00", "2026-03-01", "01/03/2026 10:00", "Mar 1, 2026 10:00 AM", ""]) assert.equal(hasZone(v), false, v);
});

test("seconds and milliseconds since 1970 are read, within this century only", () => {
  assert.equal(isoZ("1772359200"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("1772359200000"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("17723592"), null, "eight digits is not a moment");
  assert.equal(isoZ("0000000001"), null, "1970 is an ID, not a support case");
  assert.equal(isoZ("9999999999"), null, "the year 2286 is an ID too");
});

test("a column of ten-digit numbers is never guessed to be dates", () => {
  assert.equal(looksLikeDate("1772359200"), false);
  const headers = ["case_id", "created_at", "closed_at", "status", "ticket_number"];
  const records = Array.from({ length: 40 }, (_, i) => ({ case_id: `C${i}`, created_at: "2026-01-05", closed_at: "2026-01-06", status: "Closed", ticket_number: String(1772359200 + i) }));
  const { map } = mapColumns({ headers, rules, records });
  for (const [k, h] of Object.entries(map)) if (h === "ticket_number") assert.notEqual(rules.fields[k].shape, "date", `${k} took the ticket numbers`);
});

test("a time after a named month is kept, not dropped to midnight", () => {
  assert.equal(isoZ("Mar 1, 2026 10:00 AM"), "2026-03-01T10:00:00.000Z");
  assert.equal(isoZ("1 March 2026 14:30"), "2026-03-01T14:30:00.000Z");
  assert.equal(isoZ("March 1, 2026 11:15 PM"), "2026-03-01T23:15:00.000Z");
  assert.equal(isoZ("March 1, 2026"), "2026-03-01T00:00:00.000Z");
});

test("the report counts how many values in each date column name a zone", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ case_id: `Z${i}`, created_at: "2026-01-05T09:00:00Z", closed_at: "2026-01-06 09:00", status: "Closed" }));
  const headers = ["case_id", "created_at", "closed_at", "status"];
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.load.date_order.created_at.with_zone, 40);
  assert.equal(r.load.date_order.closed_at.with_zone, 0);
});

// The audit measures minutes between two files. One in UTC and one in local time and
// the escalation window is wrong on every row, with nothing on the page to say so.
test("the audit says when its two files' clocks cannot be compared", () => {
  const same = audit("history", botFile(BOT_FILES.with_history)).report.resolution_audit;
  assert.equal(same.clock.comparable, true);
  assert.equal(same.clock_caution, undefined);

  const b = botFile(BOT_FILES.with_history);
  const zoned = { ...b, records: b.records.map((r) => ({ ...r, [b.mapping.bot_started_at]: `${r[b.mapping.bot_started_at]} +00:00`, [b.mapping.bot_ended_at]: `${r[b.mapping.bot_ended_at]} +00:00` })) };
  const mixed = audit("history", zoned).report.resolution_audit;
  assert.deepEqual([mixed.clock.bot, mixed.clock.cases, mixed.clock.comparable], ["zoned", "unzoned", false]);
  assert.match(mixed.clock_caution, /time zone/);
  // +00:00 changes no moment, so the verdicts themselves must not move.
  assert.deepEqual(mixed.buckets, same.buckets);
});

// ------------------------------------------------------ closed, in other languages
// The closed words were English and lived in the engine. A German, French or Romanian
// export had no closed cases, and every one with a close date read as a contradiction.
test("a closed status is recognised in the languages the rules list", () => {
  setStatusWords(rules.status_words);
  for (const s of ["Gelöst", "Geschlossen", "Erledigt", "Fermé", "Résolu", "Clôturée", "Gesloten", "Opgelost", "Închis", "Rezolvat", "Cerrado", "Resuelto", "Chiuso", "Fechado",
    "Ticket fermé", "GELÖST", "Fermé - sans réponse"])
    assert.equal(isClosedStatus(s), true, s);
  for (const s of ["Nicht gelöst", "Noch nicht gelöst", "Ungelöst", "Non résolu", "Pas encore fermé", "Niet opgelost", "Nerezolvat", "No resuelto", "Não resolvido",
    "Offen", "En cours", "In behandeling", "Deschis", "Abierto"])
    assert.equal(isClosedStatus(s), false, s);
  // The English cases the first fix settled still hold.
  for (const s of ["Closed - not resolved", "Closed - no response", "auto-closed", "Closed_Won"]) assert.equal(isClosedStatus(s), true, s);
  for (const s of ["Unresolved", "Incomplete", "Not yet closed", "No longer resolved", "not_done"]) assert.equal(isClosedStatus(s), false, s);
});

test("a French export's closed cases are not reported as contradictions", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push({ case_id: `F-${i}`, created_at: "2026-01-05", closed_at: "2026-01-07", status: i % 2 ? "Fermé" : "Résolu" });
  for (let i = 0; i < 40; i++) rows.push({ case_id: `O-${i}`, created_at: "2026-01-05", closed_at: "", status: "En cours" });
  const headers = ["case_id", "created_at", "closed_at", "status"];
  const r = runAudit({ records: rows, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.checks.B4.outcome, "pass", r.checks.B4.detail);
});

test("without the rules' list the engine still reads English", () => {
  setStatusWords(null);
  assert.equal(isClosedStatus("Closed"), true);
  assert.equal(isClosedStatus("Gelöst"), false);
  setStatusWords(rules.status_words);
});

// ------------------------------------------------------------------ reading JSON
// Most AI agent vendors export conversations as JSON from an API. The page took CSV
// only, so those files could not be opened. Every value below is invented; the shapes
// follow what vendors document (nested objects, lists of objects, JSON inside a string).
test("a JSON export reads to the same verdicts as its CSV twin", () => {
  const csv = load(FILES.snapshot);
  const want = runAudit({ records: csv.records, mapping: autoMap(csv.headers, rules), headers: csv.headers, rules });
  for (const text of [JSON.stringify(csv.records), csv.records.map((r) => JSON.stringify(r)).join("\n"), JSON.stringify({ meta: { page: 1 }, data: csv.records })]) {
    const got = parseTable(text);
    assert.deepEqual(got.headers, csv.headers);
    assert.deepEqual(got.records, csv.records);
    const rep = runAudit({ records: got.records, mapping: autoMap(got.headers, rules), headers: got.headers, rules });
    for (const id of Object.keys(want.checks)) assert.equal(rep.checks[id].outcome, want.checks[id].outcome, id);
  }
});

test("the format and the list that was read are named", () => {
  assert.equal(parseTable("a,b\n1,2\n").format, "csv");
  assert.equal(parseTable('[{"a":1}]').format, "json");
  assert.equal(parseTable('{"a":1}\n{"a":2}\n').format, "jsonl");
  const wrapped = parseTable(JSON.stringify({ pages: { next: null }, conversations: [{ id: "c1" }, { id: "c2" }], teams: [{ id: "t1" }] }));
  assert.equal(wrapped.json_path, "conversations", "the longest list of records is the one read");
  assert.equal(wrapped.records.length, 2);
});

test("nested fields become columns named by their path", () => {
  const got = parseJSONTable(JSON.stringify([{
    id: "conv-1", created_at: 1772359200,
    ai_agent: { resolution_state: "assumed_resolution", rating: 4, rating_remark: null },
    contacts: { contacts: [{ id: "contact-9", external_id: "ext-9" }, { id: "contact-10" }] },
    labels: ["billing", "vip", null],
    session: JSON.stringify({ satisfactionScore: -1, email: null }),
    note: "{not json, just text}",
  }, { id: "conv-2", ai_agent: null }]));
  const r = got.records[0];
  assert.equal(r["ai_agent.resolution_state"], "assumed_resolution");
  assert.equal(r["ai_agent.rating"], "4");
  assert.equal(r["ai_agent.rating_remark"], "");
  assert.equal(r["contacts.contacts.count"], "2");
  assert.equal(r["contacts.contacts.0.id"], "contact-9");
  assert.equal(r.labels, "billing; vip");
  assert.equal(r["session.satisfactionScore"], "-1", "JSON carried inside a string is opened");
  assert.equal(r["session.email"], "");
  assert.equal(r.note, "{not json, just text}", "text that merely starts with a brace is left alone");
  // A record that lacks a field still has the column, empty.
  assert.equal(got.records[1]["ai_agent.resolution_state"], "");
  assert.deepEqual(Object.keys(got.records[1]), got.headers);
  assert.equal(parseDate(r.created_at), Date.UTC(2026, 2, 1, 10));
});

test("flattened names still map to the fields they describe", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ conversation: { id: `B${i}`, started_at: "2026-01-05T09:00:00Z", ended_at: "2026-01-05T09:05:00Z" }, intent: i % 2 ? "Login" : "Billing", account: { id: `A${i}` } }));
  const t = parseTable(JSON.stringify(rows));
  const { map } = mapColumns({ headers: t.headers, rules, scope: "bot", records: t.records });
  assert.equal(map.bot_conversation_id, "conversation.id");
  assert.equal(map.bot_started_at, "conversation.started_at");
  assert.equal(map.bot_ended_at, "conversation.ended_at");
  assert.equal(map.bot_intent, "intent");
  assert.equal(map.account_id, "account.id");
});

test("JSON that cannot be read says so and returns nothing to judge", () => {
  const bad = parseTable('[{"a": 1}, {"a": ');
  assert.match(bad.error, /could not be read/);
  assert.deepEqual([bad.headers, bad.records], [[], []]);
  // A lone object is one record, and an empty list is an empty table, not an error.
  assert.equal(parseTable('{"a": 1, "b": {"c": 2}}').records.length, 1);
  assert.deepEqual(parseTable("[]").records, []);
});

// ------------------------------------------------------------ history columns
// A real change log names its columns its own way. Passed through as it came, every
// key the engine reads was undefined and C2 still passed on "history present".
test("readHistory renames vendor change-log columns to the keys the checks read", () => {
  const sf = readHistory({ headers: ["CaseId", "Field", "OldValue", "NewValue", "CreatedDate", "CreatedById"],
    records: [{ CaseId: "A", Field: "Owner", OldValue: "x", NewValue: "y", CreatedDate: "2026-03-01 10:00", CreatedById: "u1" }], rules });
  assert.deepEqual(sf.missing, []);
  assert.deepEqual(sf.records[0], { case_id: "A", changed_at: "2026-03-01 10:00", field: "Owner", new_value: "y", old_value: "x", changed_by: "u1" });
  const zd = readHistory({ headers: ["ticket_id", "field_name", "previous_value", "value", "created_at", "author_id"],
    records: [{ ticket_id: "7", field_name: "status", previous_value: "open", value: "solved", created_at: "2026-03-01", author_id: "9" }], rules });
  assert.deepEqual(zd.missing, []);
  assert.equal(zd.records[0].new_value, "solved");
  assert.equal(zd.records[0].old_value, "open");
  assert.equal(zd.records[0].changed_by, "9");
  // The demo's own names are the keys, and must come through untouched.
  const own = readHistory({ headers: ["case_id", "changed_at", "field", "old_value", "new_value"],
    records: [{ case_id: "A", changed_at: "t", field: "f", old_value: "o", new_value: "n" }], rules });
  assert.deepEqual(own.records[0], { case_id: "A", changed_at: "t", field: "f", new_value: "n", old_value: "o" });
});

test("readHistory names the required columns it could not find, and a loose overlap is not a match", () => {
  const r = readHistory({ headers: ["Ticket", "Created by", "Thing", "Stuff"], records: [{ Ticket: "A", "Created by": "u", Thing: 1, Stuff: 2 }], rules });
  assert.deepEqual(r.missing, ["changed_at", "field", "new_value"]);
  assert.equal(r.map.changed_by, "Created by");
});

test("C2 needs a human, not a pass, when the change log's columns weren't recognised", () => {
  const cases = tisCases([["A", "Solved"], ["B", "Solved"]]);
  const raw = [{ CaseRef: "A", When: "2026-03-01 10:00", What: "Owner", Was: "x", Now: "y" }];
  const r = runAudit({ records: cases.records, mapping: autoMap(cases.headers, rules), headers: cases.headers, history: raw, rules });
  assert.equal(r.checks.C2.outcome, "needs_human");
  assert.match(r.checks.C2.detail, /1 change records loaded, but no column was recognised as the case ID/);
  // Set aside, not counted: C3 measures no log rather than an empty one.
  assert.equal(r.checks.C3.outcome, "not_in_export");
  assert.equal(r.meta.history_rows, 1);
  assert.deepEqual(historyGaps(raw, rules), ["case_id", "changed_at", "field", "new_value"]);
  // The same log, renamed, passes.
  const ok = readHistory({ records: [{ CaseId: "A", CreatedDate: "2026-03-01 10:00", Field: "Owner", OldValue: "x", NewValue: "y" }], rules });
  const r2 = runAudit({ records: cases.records, mapping: autoMap(cases.headers, rules), headers: cases.headers, history: ok.records, rules });
  assert.equal(r2.checks.C2.outcome, "pass");
});

// ------------------------------------------------------------ what a file is
// A workbook picked by mistake was decoded as UTF-8 and offered as a row of garbage
// headers to map. It is now named from its first bytes, before any decoding.
test("sniffBytes names workbooks, PDFs and binary files, and passes text through", () => {
  const u8 = (...a) => new Uint8Array(a);
  assert.equal(sniffBytes(u8(0x50, 0x4b, 0x03, 0x04, 0x14)).kind, "xlsx");
  assert.match(sniffBytes(u8(0x50, 0x4b, 0x03, 0x04)).error, /Excel workbook \(\.xlsx\).*Save it .* as CSV/);
  assert.equal(sniffBytes(u8(0xd0, 0xcf, 0x11, 0xe0, 0xa1)).kind, "xls");
  assert.equal(sniffBytes(u8(0x25, 0x50, 0x44, 0x46, 0x2d)).kind, "pdf");
  assert.equal(sniffBytes(u8(0x61, 0x00, 0x62)).kind, "binary");
  // Excel's "Unicode text" is UTF-16 with a byte-order mark, and its NULs are not binary.
  assert.deepEqual(sniffBytes(u8(0xff, 0xfe, 0x61, 0x00)), { kind: "text", encoding: "utf-16le" });
  assert.deepEqual(sniffBytes(u8(0xfe, 0xff, 0x00, 0x61)), { kind: "text", encoding: "utf-16be" });
  const csv = new TextEncoder().encode("case_id,status\nA,Open\n");
  assert.deepEqual(sniffBytes(csv), { kind: "text", encoding: "utf-8" });
  assert.deepEqual(sniffBytes(new Uint8Array(0)), { kind: "text", encoding: "utf-8" });
  // A file named .csv that starts "PK" as text is still a CSV: only the full ZIP mark counts.
  assert.equal(sniffBytes(new TextEncoder().encode("PK,status\n1,Open")).kind, "text");
});

// ------------------------------------------------------------ large files
// Math.max(...dates) threw RangeError somewhere past 100,000 values, so a year of
// comment-level rows took the whole report down.
test("maxOf and minOf take any length, and match the spread on short lists", () => {
  const big = Array.from({ length: 300000 }, (_, i) => i);
  assert.equal(maxOf(big), 299999);
  assert.equal(minOf(big), 0);
  assert.deepEqual([maxOf([3, 1, 2]), minOf([3, 1, 2])], [Math.max(3, 1, 2), Math.min(3, 1, 2)]);
  assert.deepEqual([maxOf([]), minOf([])], [-Infinity, Infinity]);
});

// The spreads were over cases, not rows, so it is the case count that matters: a
// comment export collapses first. 130,000 cases is past where V8 throws.
test("a 130,000-case export runs to a report", () => {
  const headers = ["case_id", "created_at", "closed_at", "status"];
  const records = [];
  for (let c = 0; c < 130000; c++) {
    const day = `2026-${String(1 + (c % 12)).padStart(2, "0")}-${String(1 + (c % 28)).padStart(2, "0")}`;
    records.push({ case_id: `C${c}`, created_at: `${day} 09:00`, closed_at: `${day} 17:00`, status: "Solved" });
  }
  const r = runAudit({ records, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.meta.cases, 130000);
  assert.ok(r.checks.C1);
});

// ------------------------------------------------------------ word CSAT scales
// "Good" and "Bad" read with Number() were NaN, so the handoff rows said "no
// responses" and the low-CSAT flag never fired on a column full of answers.
test("csatValue reads numbers and words, and never turns a word into a number", () => {
  assert.deepEqual(csatValue("4", rules), { num: 4 });
  assert.deepEqual(csatValue("Good", rules), { text: "good" });
  assert.deepEqual(csatValue("Bad, I'm unsatisfied", rules), { text: "bad" });
  assert.deepEqual(csatValue("  GOOD ", rules), { text: "good" });
  for (const v of ["", null, undefined, "offered", "Unoffered", "0", "meh"]) assert.equal(csatValue(v, rules), null, String(v));
  assert.equal(csatLow("bad", rules), true);
  assert.equal(csatLow("2", rules), true);
  assert.equal(csatLow("good", rules), false);
  assert.equal(csatLow("offered", rules), false);
  assert.equal(csatUnanswered("Offered", rules), true);
  assert.equal(csatUnanswered("meh", rules), false);
});

test("csatSummary gives a share rated good for words, an average for numbers, and refuses a mix", () => {
  const cs = (vals) => vals.map((v) => ({ csat_score: v }));
  assert.equal(csatSummary(cs(["good", "good", "bad", "offered"]), rules, 3), "66.7% rated good from 3 responses");
  assert.equal(csatSummary(cs(["4", "5"]), rules, 2), "CSAT 4.50 from 2 responses");
  assert.equal(csatSummary(cs(["good"]), rules, 30), "CSAT: too few responses to judge (1)");
  assert.equal(csatSummary(cs(["offered", ""]), rules, 1), "CSAT: no responses");
  assert.match(csatSummary(cs(["good", "4"]), rules, 1), /mix numbers and words, so they aren't combined/);
});

test("B8 counts word ratings as scores and a survey sent unanswered as none", () => {
  const headers = ["case_id", "created_at", "closed_at", "status", "csat_score"];
  const records = ["Good", "Bad", "offered", "offered"].map((v, i) => ({ case_id: `C${i}`, created_at: "2026-03-01 09:00", closed_at: "2026-03-02 09:00", status: "Solved", csat_score: v }));
  const r = runAudit({ records, mapping: autoMap(headers, rules), headers, rules });
  assert.equal(r.checks.B8.value, 0.5);
});

// ------------------------------------------------------------ reason sprawl (issue #1)
// 400 codes used evenly had no rare tail and no near-duplicate names, so B3 passed
// green while printing "400 distinct reasons".
test("B3 judges how many distinct reasons there are, not only duplicates and the rare tail", () => {
  const { headers, records } = load(FILES.snapshot);
  const run = (n) => runAudit({ records: records.map((r, i) => ({ ...r, reason: `Reason ${i % n}` })), mapping: autoMap(headers, rules), headers, rules }).checks.B3;
  const wide = run(400);
  assert.equal(wide.outcome, "fail");
  assert.match(wide.detail, /400 distinct reasons, more than 60 for an agent to choose between/);
  assert.equal(run(100).outcome, "warn");
  // A small, evenly used set is still green, and says nothing about sprawl.
  const tidy = run(20);
  assert.equal(tidy.outcome, "pass");
  assert.doesNotMatch(tidy.detail, /choose between/);
});

// ------------------------------------------------------------ reasons holding several problems
// B12 compares each reason's spread of resolve times with the typical reason's in the
// same export. Built from inline cases: n per reason, each with given resolve hours.
const b12Run = (spec) => {
  const headers = ["case_id", "created_at", "closed_at", "status", "reason"];
  const records = []; let i = 0;
  const base = Date.parse("2026-03-01T09:00:00Z");
  for (const [reason, hours] of spec) for (const h of hours) {
    const iso = (t) => new Date(t).toISOString().slice(0, 16).replace("T", " ");
    records.push({ case_id: `C${i++}`, created_at: iso(base), closed_at: iso(base + h * 36e5), status: "Solved", reason });
  }
  return runAudit({ records, mapping: autoMap(headers, rules), headers, rules }).checks.B12;
};
const tight = (centre, n = 40) => Array.from({ length: n }, (_, k) => centre * (0.7 + 0.6 * (k / n)));
const mixed = (n = 40) => Array.from({ length: n }, (_, k) => (k % 2 ? 0.2 : 200) * (0.8 + 0.4 * (k / n)));

test("B12 flags a reason whose resolve times mix quick and slow problems, and names it", () => {
  const r = b12Run([["Password", tight(1)], ["Invoices", tight(5)], ["Exports", tight(48)], ["Account changes", mixed()]]);
  assert.equal(r.outcome, "warn");
  assert.match(r.detail, /1 reason, holding 25% of those cases, spreads more than 1.5 times/);
  assert.match(r.detail, /“Account changes” \(middle half/);
  assert.doesNotMatch(r.detail, /Password|Invoices|Exports/);
});

test("B12 passes reasons that are each tight, however different their typical times", () => {
  // A fast reason and a slow one are different, not overloaded: the log scale sees to it.
  const r = b12Run([["Password", tight(1)], ["Invoices", tight(24)], ["Exports", tight(300)]]);
  assert.equal(r.outcome, "pass");
});

test("B12 needs enough cases per reason and enough reasons before it compares", () => {
  const r = b12Run([["Password", tight(1)], ["Invoices", tight(5)], ["Rare", mixed(10)]]);
  assert.equal(r.outcome, "too_few");
  assert.match(r.detail, /Only 2 reasons have 30 or more closed cases/);
});

test("B12 is not in the export without a reason or a closed date", () => {
  const headers = ["case_id", "created_at", "status"];
  const records = [{ case_id: "A", created_at: "2026-03-01 09:00", status: "Open" }];
  assert.equal(runAudit({ records, mapping: autoMap(headers, rules), headers, rules }).checks.B12.outcome, "not_in_export");
});

test("B12 never quotes a reason the echo guard refuses", () => {
  const def = rules.checks.find((c) => c.id === "B12");
  const U = [["A", 1], ["B", 5], ["C", 48]].flatMap(([r, h]) => tight(h).map((x) => ({ reason: r, _days: x / 24 })))
    .concat(mixed().map((x) => ({ reason: "Secret reason", _days: x / 24 })));
  const [[, outcome, , , detail, extra]] = overloadedReasons({ U, real: (v) => !!v, quotable: () => false, clip: (v) => v,
    def, pct: (x) => `${Math.round(x * 100)}%`, plural: (k, one) => `${k} ${k === 1 ? one : one + "s"}` });
  assert.equal(outcome, "warn");
  assert.doesNotMatch(detail, /Secret/);
  assert.deepEqual(extra.flagged, []);
});

// ------------------------------------------------------ can it carry an audit?
// One verdict per question, against the demo files and then small hand-built ones.
for (const [pair, want] of Object.entries(expected.audit_readiness)) {
  const [caseFile, bf] = pair.split(" + ");
  const { headers, records } = load(caseFile);
  const a = runAudit({ records, headers, mapping: autoMap(headers, rules), rules, bot: botFile(bf) }).audit_readiness;
  for (const s of [a.claim, ...a.signals])
    test(`audit verdicts, ${pair}: ${s.id} is ${want[s.id]}`, () => assert.equal(s.outcome, want[s.id], s.detail));
}

// 60 people, one case each on 1 March, one bot conversation each half an hour before,
// and one late case so the export runs well past every window.
const pad = (x) => String(x).padStart(2, "0");
const auditCases = (f = () => ({})) => [...Array.from({ length: 60 }, (_, i) => ({ case_id: `K${i}`, created_at: `2026-03-01 10:${pad(i)}`,
  closed_at: "2026-03-02 10:00", status: "Closed", contact_id: `P${i}`, account_id: `A${i % 5}`, reason: "Login issue", ...f(i) })),
{ case_id: "LATE", created_at: "2026-06-01 10:00", closed_at: "2026-06-02 10:00", status: "Closed", contact_id: "P999", account_id: "A1", reason: "Login issue", ...f(60) }];
const auditBots = (f = () => ({})) => Array.from({ length: 60 }, (_, i) => ({ bot_conversation_id: `B${i}`, started_at: `2026-03-01 09:${pad(i)}`,
  ended_at: `2026-03-01 09:${pad(i)}`, claimed_resolved: "Yes", contact_id: `P${i}`, account_id: `A${i % 5}`, intent: "Login issue", ...f(i) }));
const drop = (rows, ...ks) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !ks.includes(k))));
const readiness = (cases, bots) => {
  const headers = Object.keys(cases[0]);
  const bh = bots && Object.keys(bots[0]);
  const report = runAudit({ records: cases, headers, mapping: autoMap(headers, rules), rules,
    bot: bots && { records: bots, headers: bh, mapping: autoMap(bh, rules, "bot") } });
  return Object.assign((id) => (id === "claim" ? report.audit_readiness.claim : report.audit_readiness.signals.find((s) => s.id === id)), { report });
};

test("audit verdicts: a contact ID in both files shows a return, with no case links", () => {
  const r = readiness(auditCases(), auditBots());
  assert.equal(r("returning").outcome, "pass", r("returning").detail);
  assert.equal(r("returning").needs, null, "nothing to ask for when nothing is missing");
  assert.equal(r("escalated").outcome, "warn", "a handover read from timing is an inference");
});

test("audit verdicts: an account alone never shows a return", () => {
  for (const [c, b] of [[drop(auditCases(), "contact_id"), drop(auditBots(), "contact_id")],
    [auditCases(), drop(auditBots(), "contact_id")], [drop(auditCases(), "contact_id"), auditBots()]]) {
    const r = readiness(c, b);
    assert.equal(r("returning").outcome, "fail");
    assert.match(r("returning").detail, /colleague/);
  }
});

test("audit verdicts: contact IDs from two systems that never meet are red, not green", () => {
  const r = readiness(auditCases(), auditBots((i) => ({ contact_id: `chat-${i}` })));
  assert.equal(r("returning").outcome, "fail");
  assert.match(r("returning").detail, /no ID appears in both/);
});

test("audit verdicts: names in the contact column are not taken for IDs", () => {
  const r = readiness(auditCases((i) => ({ contact_id: `Pat Smith${i}` })), auditBots((i) => ({ contact_id: `Pat Smith${i}` })));
  assert.equal(r("returning").outcome, "needs_human");
});

test("audit verdicts: links that reach no case fall back, and say so", () => {
  const dead = auditBots((i) => ({ linked_case_ids: `GONE-${i}` }));
  assert.equal(readiness(auditCases(), dead)("returning").outcome, "pass", "the contact ID still joins them");
  const r = readiness(drop(auditCases(), "contact_id"), drop(dead, "contact_id"));
  assert.equal(r("returning").outcome, "fail");
  assert.match(r("returning").detail, /too few of them are in the case export/);
});

test("audit verdicts: a case export that stops too soon can't show silence", () => {
  const none = readiness(auditCases().slice(0, 60), auditBots());
  assert.equal(none("returning").outcome, "fail");
  assert.match(none("returning").detail, /would look like silence/);
  // Eight days past the conversations: the short window is covered and the long one isn't.
  const some = auditCases(); some[60].created_at = "2026-03-09 12:00";
  assert.equal(readiness(some, auditBots())("returning").outcome, "warn");
});

test("audit verdicts: no theme on one side costs a return its green", () => {
  const r = readiness(auditCases(), drop(auditBots(), "intent"));
  assert.equal(r("returning").outcome, "warn");
  assert.match(r("returning").detail, /not whether it was about the same thing/);
});

test("audit verdicts: a handover needs minutes, an end time and clocks that agree", () => {
  const dates = readiness(auditCases(), auditBots(() => ({ ended_at: "2026-03-01" })));
  assert.equal(dates("escalated").outcome, "fail");
  assert.match(dates("escalated").detail, /without a time of day/);
  assert.equal(dates("returning").outcome, "pass", "a return is counted in days");
  assert.equal(readiness(auditCases(), drop(auditBots(), "ended_at"))("escalated").outcome, "fail");
  assert.match(readiness(auditCases(), auditBots((i) => ({ ended_at: `2026-03-01T09:${pad(i)}:00Z` })))("escalated").detail, /clocks may be hours apart/);
});

test("audit verdicts: dates nobody can order are said to be so", () => {
  const r = readiness(auditCases(), auditBots(() => ({ ended_at: "03/01/2026 09:10", started_at: "03/01/2026 09:00" })));
  assert.equal(r("returning").outcome, "ambiguous_dates");
});

test("audit verdicts: the bot's own handover flag settles it, unless it is never set", () => {
  const joinless = (f) => readiness(drop(auditCases(), "contact_id"), drop(auditBots(f), "contact_id"))("escalated").outcome;
  assert.equal(joinless((i) => ({ is_escalated: i % 4 ? "false" : "true" })), "pass");
  assert.equal(joinless(() => ({ is_escalated: "false" })), "needs_human");
  assert.equal(joinless((i) => ({ is_escalated: i % 2 ? "Tier 2" : "Billing" })), "needs_human");
});

test("audit verdicts: reopens are read from the bot file, never borrowed from cases", () => {
  const borrowed = readiness(auditCases(() => ({ reopens: 1 })), auditBots());
  assert.equal(borrowed("reopened").outcome, "not_in_export");
  assert.match(borrowed("reopened").detail, /not reopened bot conversations/);
  assert.equal(readiness(auditCases(), auditBots((i) => ({ reopens: i % 9 ? 0 : 1 })))("reopened").outcome, "pass");
  assert.equal(readiness(auditCases(), auditBots(() => ({ reopens: 0 })))("reopened").outcome, "needs_human");
  assert.equal(readiness(auditCases(), auditBots((i) => ({ reopens: i < 5 ? 1 : "" })))("reopened").outcome, "too_few");
  // One system, one record: there the case's reopen count is the conversation's.
  assert.equal(readiness(auditCases((i) => ({ reopens: i % 9 ? 0 : 1 })), auditBots((i) => ({ bot_conversation_id: `K${i}` })))("reopened").outcome, "pass");
});

test("audit verdicts: a survey sent is not a rating given", () => {
  const rated = (f) => readiness(auditCases(), auditBots((i) => ({ csat_score: f(i) })))("low_rating");
  assert.equal(rated((i) => (i % 5) + 1).outcome, "pass");
  assert.equal(rated((i) => (i < 5 ? 4 : "offered")).outcome, "too_few");
  assert.equal(rated((i) => (i < 5 ? 4 : -1)).outcome, "too_few", "a minus number is a survey nobody answered");
  assert.equal(rated((i) => (i % 2 ? "Fabuleux" : "Bof")).outcome, "needs_human");
});

test("audit verdicts: a claim column of states carries an audit once someone reads it", () => {
  const r = readiness(auditCases(), auditBots((i) => ({ claimed_resolved: i % 2 ? "assumed_resolution" : "confirmed_resolution" })));
  assert.equal(r("claim").outcome, "needs_human");
  assert.match(r("claim").detail, /2 different values/);
  assert.equal(r("returning").outcome, "pass", "the other questions are still answered");
  assert.equal(readiness(auditCases(), drop(auditBots(), "claimed_resolved"))("claim").outcome, "not_in_export");
  assert.equal(readiness(auditCases(), auditBots(() => ({ claimed_resolved: "No" })))("claim").outcome, "too_few");
});

test("audit verdicts: a person replying needs to know who wrote what", () => {
  const talk = (extra) => auditCases().flatMap((c) => [0, 1].map((k) => ({ ...c, comment_id: `${c.case_id}-${k}`,
    comment_created_at: c.created_at.replace("10:", `1${k + 1}:`), comment_body: `line ${k}`, ...extra(k) })));
  const full = (k) => ({ comment_author_type: k ? "Agent" : "Customer", comment_public: "Yes" });
  const of = (extra) => readiness(talk(extra), auditBots())("human_reply");
  assert.equal(of(full).outcome, "pass", of(full).detail);
  assert.equal(of((k) => ({ ...full(k), comment_author_type: "Agent" })).outcome, "fail");
  assert.equal(of((k) => ({ comment_author_type: full(k).comment_author_type })).outcome, "warn", "internal notes unmarked");
  assert.equal(of((k) => ({ comment_author: `U${k}`, comment_public: "Yes" })).outcome, "needs_human");
});

test("audit verdicts: with no bot file, or the case file twice, nothing is judged", () => {
  const cases = auditCases();
  for (const [r, same] of [[readiness(cases, null), false], [readiness(cases, cases), true]]) {
    const a = r.report.audit_readiness;
    assert.equal(a.supplied, false);
    assert.equal(a.same_file, same);
    assert.ok(a.signals.every((s) => s.outcome === "not_in_export" && s.needs));
    assert.match(r("returning").detail, /has a contact ID/);
  }
});

test("audit verdicts: nothing from the files is quoted, and there is no total", () => {
  const r = readiness(auditCases((i) => ({ contact_id: `secret-${i}` })), auditBots((i) => ({ contact_id: `secret-${i}`,
    claimed_resolved: "secret state", csat_score: "secret word", is_escalated: "secret team" })));
  const text = JSON.stringify(r.report.audit_readiness);
  assert.ok(!text.includes("secret"), text);
  assert.ok(!/\{(days|minutes)\}/.test(text), "a placeholder was left in");
  assert.deepEqual(Object.keys(r.report.audit_readiness).sort(), ["claim", "disclaimer", "signals", "supplied"]);
});

// A wrong guess at who the customer is would turn a red verdict green.
test("only a header that says contact ID becomes one", () => {
  for (const h of ["Contact email", "Contact type", "Contact name", "User ID", "Customer name"])
    assert.notEqual(autoMap(["case_id", h], rules).contact_id, h, h);
  for (const h of ["ContactId", "requester_id", "End User ID", "chatter_id"])
    assert.equal(autoMap(["case_id", h], rules).contact_id, h, h);
  const recs = Array.from({ length: 40 }, (_, i) => ({ case_id: `C${i}`, zz: `U-${i}` }));
  assert.equal(mapColumns({ headers: ["case_id", "zz"], rules, records: recs }).map.contact_id, undefined);
});

// ------------------------------------------------------------ a change log for other cases
// The log's columns were recognised, so C2 went green, but none of its case IDs was in
// the case export. Nothing could be counted from it, and every transfer read as zero.
test("C2 needs a human when no case in the change log is in the case export", () => {
  const cases = tisCases([["A", "Solved"], ["B", "Solved"]]);
  const run = (id) => runAudit({ records: cases.records, mapping: autoMap(cases.headers, rules), headers: cases.headers, rules,
    history: [{ case_id: id, changed_at: "2020-03-01 10:00", field: "Owner", old_value: "x", new_value: "y" }] });
  const r = run("Z9-SECRET");
  assert.equal(r.checks.C2.outcome, "needs_human");
  assert.match(r.checks.C2.detail, /none of the cases the log names is in the case export/);
  assert.doesNotMatch(JSON.stringify(r), /Z9-SECRET/);
  // C3 used to go green on another export's dates.
  assert.equal(r.checks.C3.outcome, "needs_human");
  // One match is enough for the log to belong to this export.
  assert.equal(run("A").checks.C2.outcome, "pass");
  assert.equal(run("A").checks.C3.outcome, "pass");
});

test("an unmatched change log is never quoted as evidence about escalations", () => {
  const records = Array.from({ length: 40 }, (_, i) => ({ "Case ID": `A${i}`, Created: "2026-03-01 10:00", Closed: "2026-03-02 10:00", Status: "Closed", Escalated: i < 4 ? "true" : "false" }));
  const r = runAudit({ records, headers: Object.keys(records[0]), mapping: autoMap(Object.keys(records[0]), rules), rules,
    history: [{ case_id: "Z", changed_at: "2026-01-01 10:00", field: "Group", old_value: "x", new_value: "Engineering" }] });
  assert.doesNotMatch(JSON.stringify(r.checks), /history shows/);
});

// ---------- the ranked agent shortlist ----------
for (const which of ["snapshot", "history"]) {
  test(`${which}: the agent shortlist marks the planted reasons`, () => {
    const s = audit(which).report.signals.find((x) => x.id === "agent_shortlist");
    const marks = Object.fromEntries(s.items.map((x) => [x.reason, x.mark]));
    for (const [reason, want] of Object.entries(expected.agent_shortlist[which])) assert.equal(marks[reason], want, reason);
    assert.ok(!s.items.some((x) => /team|tier|escalated|other|general/i.test(x.reason)), "a team or catch-all reason was ranked");
    assert.deepEqual(s.items.find((x) => x.reason === "Login issue").counted_with, ["Login Issues"]);
  });
}

// groups: { reason, n, hours, owners, note, spread }. Every case closed, hours after it opened.
function shortlistOf(groups, { cols = ["owner_changes", "resolution_note"], withRules = rules } = {}) {
  const headers = ["case_id", "created_at", "closed_at", "status", "owner", "reason", ...cols];
  const records = groups.flatMap((g, gi) => Array.from({ length: g.n }, (_, i) => {
    const start = Date.UTC(2026, 0, 1 + (i % 28), 9);
    const h = typeof g.hours === "function" ? g.hours(i) : g.hours;
    return { case_id: `${gi}-${i}`, created_at: new Date(start).toISOString(), closed_at: g.open ? "" : new Date(start + h * 3600000).toISOString(),
      status: g.open ? "Open" : "Closed", owner: `Agent ${i % 5}`, reason: g.reason, owner_changes: String(g.owners ?? 1), resolution_note: g.note ? "Sent the steps" : "" };
  }));
  const r = runAudit({ records, headers, mapping: autoMap(headers, withRules), rules: withRules });
  return r.signals.find((s) => s.id === "agent_shortlist");
}

test("the shortlist stops at 80% of demand and ranks by volume", () => {
  const s = shortlistOf([{ reason: "Tail", n: 50, hours: 4 }, { reason: "Refund", n: 200, hours: 4, note: true }, { reason: "Delivery", n: 250, hours: 4 }]);
  assert.deepEqual(s.items.map((x) => [x.rank, x.reason, x.mark]), [[1, "Delivery", "fix_knowledge"], [2, "Refund", "try_agent"]]);
  assert.equal(s.reasons_needed, 2);
  assert.match(s.headline, /^2 of 3 reasons make up 90%/);
});

test("a reason passed between owners stays with a person however quickly it closes", () => {
  assert.equal(shortlistOf([{ reason: "Refund", n: 100, hours: 2, owners: 3, note: true }]).items[0].mark, "keep_person");
});

test("the shortlist can't tell without enough closed cases, solutions or a middle ground", () => {
  const only = (g, o) => shortlistOf([{ reason: "Refund", n: 100, note: true, hours: 2, ...g }], o).items[0];
  assert.match(only({ open: true }).why, /Only 0 closed cases/);
  assert.match(only({ hours: 72 }).why, /Neither clearly quick nor clearly slow/);
  assert.match(only({}, { cols: ["owner_changes"] }).why, /no column records how cases were solved/);
  for (const x of [only({ open: true }), only({ hours: 72 }), only({}, { cols: ["owner_changes"] })]) assert.equal(x.mark, "cant_tell");
});

test("a quick reason whose resolve times mix several problems is not marked for an agent", () => {
  const steady = (base) => (i) => base * (1 + (i % 10) / 20);
  const s = shortlistOf([{ reason: "Account", n: 200, note: true, hours: (i) => (i % 5 < 3 ? 1 : 200) },
    { reason: "Refund", n: 60, note: true, hours: steady(4) }, { reason: "Delivery", n: 60, note: true, hours: steady(5) }]);
  assert.equal(s.items[0].mark, "cant_tell");
  assert.match(s.items[0].why, /several problems under one name/);
});

test("the shortlist says when owners aren't counted, and prints no more than its cap", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ reason: `Need ${String.fromCharCode(65 + (i % 26))}${i}`, n: 40, hours: 4 }));
  const s = shortlistOf(many, { cols: ["resolution_note"] });
  const cap = rules.signals.find((x) => x.id === "agent_shortlist").params.max_reasons;
  assert.equal(s.items.length, cap);
  assert.equal(s.reasons_needed, 32);
  assert.match(s.detail, new RegExp(`The ${cap} most common are shown`));
  assert.match(s.detail, /doesn't count owners/);
});

test("a column of nothing but team names leaves the shortlist nothing to rank", () => {
  const s = shortlistOf([{ reason: "Tier 2", n: 100, hours: 4 }]);
  assert.equal(s.state, "too_few");
  assert.equal(s.headline, undefined);
});

test("shortlist reasons go through the echo guard", () => {
  const long = "Subscription-renewal-discount-negotiation-request";
  const s = shortlistOf([{ reason: long, n: 100, hours: 4 }]);
  assert.ok(s.items[0].reason.length <= rules.echo.max_chars);
  const prose = `${"x".repeat(100)} please`;
  assert.equal(shortlistOf([{ reason: prose, n: 100, hours: 4 }]).items[0].reason, "Reason 1");
});

test("reasons in another alphabet are not near-duplicates of each other", () => {
  assert.equal(nearDuplicate("Оплата", "Доставка"), false);
  assert.equal(nearDuplicate("Оплата", "оплата "), true);
  const s = shortlistOf([{ reason: "Оплата", n: 100, hours: 4 }, { reason: "Доставка", n: 90, hours: 4 }]);
  assert.equal(s.reasons, 2);
});
