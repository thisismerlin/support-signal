"""Compile rules/rules.yaml to dist/rules.json and check internal references."""
import json, re, sys, yaml
from pathlib import Path

BUILD_PLACEHOLDER = "unstamped"
root = Path(__file__).resolve().parent.parent
r = yaml.safe_load((root / "rules/rules.yaml").read_text())
ids = {c["id"] for c in r["checks"]}
errs = []
for u in r["uses"]:
    errs += [f"use {u['id']} -> {x}" for x in u["required"] + u.get("optional", []) if x not in ids]
for c in r["checks"]:
    errs += [f"check {c['id']} ref {x}" for x in c.get("refs", []) if x not in r["refs"]]
for s in r["signals"]:
    errs += [f"signal {s['id']} -> {x}" for x in s.get("unlocked_by_any_check", []) if x not in ids]
# Field scopes: a typo here would silently stop a column mapping rather than fail.
SCOPES = {"case", "bot", "both"}
# `reads:` tags declared in engine code rather than in rules.yaml: the churn driver
# flags are defined there, so a tag they use need not appear on a check or signal.
ENGINE_READS = {"comment_text", "comment_count",
                # Matched against a signal's requires_fields, not against a `reads:` tag.
                "conflicting_field"}
errs += [f"field {k} file: {f['file']}" for k, f in r["fields"].items()
         if f.get("file", "case") not in SCOPES]
errs += [f"use {u['id']} needs_file: {u['needs_file']}" for u in r["uses"]
         if u.get("needs_file", "case") not in SCOPES]
# A synonym repeated inside one scope is a first-match race; across scopes it is
# the point. "both" shares a namespace with each of the other two.
for scope in ("case", "bot"):
    seen = {}
    for k, f in r["fields"].items():
        if f.get("file", "case") not in (scope, "both"):
            continue
        for s in {k.replace("_", " "), *f.get("synonyms", [])}:
            if seen.get(s, k) != k:
                errs.append(f"synonym {s!r} claimed by both {seen[s]} and {k} in {scope} files")
            seen[s] = k
# A field's level decides whether the collapser lets it vary between rows of one case.
# A typo here would turn a comment column into a case-level field and report every
# one-to-many export as a pile of conflicts.
LEVELS = {"case", "comment"}
errs += [f"field {k} level: {f['level']}" for k, f in r["fields"].items()
         if f.get("level", "case") not in LEVELS]
# A comment-level field only makes sense in a case export: the bot file has one row
# per conversation and is never collapsed.
errs += [f"field {k} is level: comment but file: {f.get('file')}" for k, f in r["fields"].items()
         if f.get("level") == "comment" and f.get("file", "case") != "case"]
# Value inference switches on these; a typo would silently stop a field being guessable.
SHAPES = {"id", "date", "category", "text", "number", "flag"}
errs += [f"field {k} shape: {f['shape']}" for k, f in r["fields"].items()
         if "shape" in f and f["shape"] not in SHAPES]
errs += [f"field {k} has no shape" for k, f in r["fields"].items() if "shape" not in f]
# Every optional field the mapping table offers must say what it is and what it
# unlocks. Required fields are the four the page already explains; bot fields are not
# in the table. A field added without these would show as a bare label, which is the
# state this replaced: a row offering "Follow-up of" and no way to know what it wants.
for k, f in r["fields"].items():
    if f.get("required") or f.get("file") == "bot":
        continue
    errs += [f"optional field {k} has no {key}" for key in ("means", "unlocks") if not f.get(key)]
# A signal's requires_values names fields, and the engine locks the signal when one is
# mapped but empty. A misspelt name here would silently never lock.
for s in r["signals"]:
    errs += [f"signal {s['id']} requires_values {v!r}, which is not a field" for v in s.get("requires_values", [])
             if v not in r["fields"]]
# Every vendor we claim to have sourced column names from must point at a real ref.
errs += [f"column_name_sources {v} -> {k}" for v, k in r.get("column_name_sources", {}).items()
         if k not in r["refs"]]
errs += [f"comment_column_sources {v} -> {k}" for v, k in r.get("comment_column_sources", {}).items()
         if k not in r["refs"]]
# Citing a source for comment columns while carrying no comment-level field would be
# a citation for something that isn't there.
if r.get("comment_column_sources") and not any(f.get("level") == "comment" for f in r["fields"].values()):
    errs.append("comment_column_sources is set but no field is level: comment")
# Conflicts are scoped by what each check reads, so an undeclared or misspelt field
# name would silently widen or narrow what a conflict holds back.
for c in r["checks"]:
    if "reads_fields" not in c:
        errs.append(f"check {c['id']} does not say which fields it reads")
        continue
    errs += [f"check {c['id']} reads_fields {f!r}, which is not a field" for f in c["reads_fields"]
             if f not in r["fields"]]
# The engine matches guess_requires_word against single lowercase words split out of a
# header, so a capitalised or multi-word entry here would never match anything.
for k, f in r["fields"].items():
    w = f.get("guess_requires_word")
    if w is None:
        continue
    if not isinstance(w, list) or not w:
        errs.append(f"field {k} guess_requires_word must be a non-empty list")
        continue
    errs += [f"field {k} guess_requires_word {x!r} is not one lowercase word" for x in w
             if not isinstance(x, str) or not x.islower() or " " in x]
# The echo caps are the only thing standing between a prose column and a report full of
# customer text, so a missing or absurd cap must fail the build rather than default.
e = r.get("echo")
if not isinstance(e, dict):
    errs.append("echo is missing: nothing would cap what the report quotes")
else:
    if not isinstance(e.get("max_chars"), int) or not 8 <= e["max_chars"] <= 200:
        errs.append("echo.max_chars must be an integer between 8 and 200")
    if not isinstance(e.get("max_examples"), int) or not 1 <= e["max_examples"] <= 10:
        errs.append("echo.max_examples must be an integer between 1 and 10")
# The free-text thresholds, and the wording every check reports them with.
ft = r.get("category_free_text")
if not isinstance(ft, dict):
    errs.append("category_free_text is missing")
else:
    if not isinstance(ft.get("max_unique_share"), (int, float)) or not 0 < ft["max_unique_share"] <= 1:
        errs.append("category_free_text.max_unique_share must be a share between 0 and 1")
    if not isinstance(ft.get("max_avg_words"), (int, float)) or ft["max_avg_words"] < 1:
        errs.append("category_free_text.max_avg_words must be at least 1")
    if ft.get("provisional") is not True:
        errs.append("category_free_text must be marked provisional: it is not calibrated")
    for key in ("title", "text"):
        if not str(ft.get(key, "")).strip():
            errs.append(f"category_free_text has no {key}")
    # The engine substitutes these by name. A placeholder nothing fills would print raw.
    KNOWN = {"{field}", "{column}", "{distinct}", "{cases}", "{words}"}
    for key in ("title", "text"):
        for ph in re.findall(r"\{[a-z_]+\}", str(ft.get(key, ""))):
            if ph not in KNOWN:
                errs.append(f"category_free_text.{key} uses {ph}, which the engine does not substitute")
# requires_category names fields, and only a category field can be judged as one.
for group in ("checks", "signals"):
    for item in r.get(group, []):
        for v in item.get("requires_category", []):
            if v not in r["fields"]:
                errs.append(f"{group[:-1]} {item['id']} requires_category {v!r}, which is not a field")
            elif r["fields"][v].get("shape") != "category":
                errs.append(f"{group[:-1]} {item['id']} requires_category {v!r}, whose shape is "
                            f"{r['fields'][v].get('shape')!r}, not category")
# The evidence floor gates every judgement about what a field's values say, so a
# missing or nonsensical floor would silently let nearly-empty columns be judged again.
f = r.get("evidence_floor")
if not isinstance(f, dict):
    errs.append("evidence_floor is missing")
else:
    if not isinstance(f.get("min_cases"), int) or f["min_cases"] < 1:
        errs.append("evidence_floor.min_cases must be a positive integer")
    if not isinstance(f.get("min_share"), (int, float)) or not 0 < f["min_share"] < 1:
        errs.append("evidence_floor.min_share must be a share between 0 and 1")
    if f.get("provisional") is not True:
        errs.append("evidence_floor must be marked provisional: it is not calibrated")
# requires_values names fields on checks as well as signals, and the engine holds the
# check back when one is below the floor. A misspelt name would never hold anything back.
for group in ("checks", "signals"):
    for item in r.get(group, []):
        errs += [f"{group[:-1]} {item['id']} requires_values {v!r}, which is not a field"
                 for v in item.get("requires_values", []) if v not in r["fields"]]
# A check that can report too few needs a title for it, and one that cannot must not
# carry a title it will never show.
for c in r["checks"]:
    if c.get("requires_values") and not c.get("too_few_title"):
        errs.append(f"check {c['id']} requires_values but has no too_few_title")
# theme movers reads its own per-reason minimum by name.
tm = next((x for x in r.get("signals", []) if x["id"] == "theme_movers"), None)
for key in ("min_cases_per_reason", "recent_days", "min_prior_days"):
    if tm and not isinstance((tm.get("params") or {}).get(key), int):
        errs.append(f"signal theme_movers has no integer params.{key}")
# The ranked shortlist and two older signals read these by name. An absent line would
# compare against undefined, which is always false, and quietly mark every reason alike.
af = r.get("agent_fit") or {}
for key in ("quick_days", "held_owners", "slow_days", "passed_owners"):
    if not isinstance(af.get(key), (int, float)) or af[key] <= 0:
        errs.append(f"agent_fit.{key} must be a positive number")
if af.get("provisional") is not True:
    errs.append("agent_fit must be marked provisional: it is not calibrated")
if not errs and (af["quick_days"] >= af["slow_days"] or af["held_owners"] > af["passed_owners"]):
    errs.append("agent_fit: a reason could be both quick and slow, or both held and passed around")
sl = next((x for x in r.get("signals", []) if x["id"] == "agent_shortlist"), {})
slp = sl.get("params") or {}
if not isinstance(slp.get("demand_share"), (int, float)) or not 0 < slp["demand_share"] < 1:
    errs.append("signal agent_shortlist params.demand_share must be a share between 0 and 1")
for key in ("min_closed_per_reason", "max_reasons"):
    if not isinstance(slp.get(key), int) or slp[key] < 1:
        errs.append(f"signal agent_shortlist params.{key} must be a positive integer")
if slp.get("provisional") is not True:
    errs.append("signal agent_shortlist params must be marked provisional: they are not calibrated")
if set(sl.get("marks") or {}) != {"try_agent", "fix_knowledge", "keep_person", "cant_tell"}:
    errs.append("signal agent_shortlist marks must be try_agent, fix_knowledge, keep_person, cant_tell")
# C4 names the dirty-collapse case separately, and the engine reports both.
for key in ("conflict_title", "conflict_fix"):
    if not next(c for c in r["checks"] if c["id"] == "C4").get(key):
        errs.append(f"C4 has no {key}")
# No caution may claim another check's outcome: it cannot know it, and saying so is how
# "C4 passes" ended up printed on a run where C4 was failing.
for name, c in r.get("cautions", {}).items():
    if re.search(r"\b(C\d+|B\d+|AI\d+|T\d+)\b.{0,24}\b(pass|passes|fail|fails|green|red|amber)\b", c.get("text", ""), re.I):
        errs.append(f"caution {name} asserts another check's outcome in its text")

# Cautions attach by `reads:` tag, so a tag nothing declares, or a declared tag no
# caution covers, is a caution that will never fire or a reader that will never hear.
cautions = r.get("cautions", {})
covered = {t for c in cautions.values() for t in c.get("applies_to_reads", [])}
declared = set()
for group in ("checks", "signals"):
    for item in r.get(group, []):
        declared |= set(item.get("reads", []))
errs += [f"caution tag {t!r} is declared by no check or signal" for t in sorted(covered - declared)
         if t not in ENGINE_READS]
errs += [f"reads tag {t!r} on a check or signal matches no caution" for t in sorted(declared - covered)]
for name, c in cautions.items():
    errs += [f"caution {name} has no {k}" for k in ("applies_to_reads", "title", "text") if not c.get(k)]

# The engine reads these by name; a rename here must not fail silently at runtime.
params = r.get("resolution_audit", {}).get("params", {})
errs += [f"resolution_audit.params missing {p}" for p in
         ("return_windows_days", "escalation_within_minutes", "normalise_reasons") if p not in params]
# AI6 reads its two minimums by name. They were hardcoded in the engine.
ai6 = next((c for c in r["checks"] if c["id"] == "AI6"), None)
if ai6:
    for key in ("min_history_cases", "min_monthly_email_chat"):
        if not isinstance((ai6.get("params") or {}).get(key), int):
            errs.append(f"check AI6 has no integer params.{key}")
# T3 and the page's status picker read these by name. A missing group list would leave
# the picker empty and T3 asking the reader to decide with nothing to decide between.
sm = r.get("status_meanings")
if not isinstance(sm, dict):
    errs.append("status_meanings is missing")
else:
    if sm.get("provisional") is not True:
        errs.append("status_meanings must be marked provisional: the suggestions are guesses")
    gids = [g.get("id") for g in sm.get("groups", [])]
    if not gids or any(not g.get("label") for g in sm.get("groups", [])):
        errs.append("status_meanings.groups must list groups, each with an id and a label")
    errs += [f"status_meanings.suggest names group {k!r}, which is not a group" for k in sm.get("suggest", {})
             if k not in gids]
    for k, words in sm.get("suggest", {}).items():
        errs += [f"status_meanings.suggest.{k} word {w!r} is not lowercase" for w in words if w != str(w).lower()]
# The churn chart must never ship without the line saying what it cannot show.
dr = r.get("drivers") or {}
if "{tested}" not in str(dr.get("disclaimer", "")):
    errs.append("drivers.disclaimer is missing, or does not say how many flags were tested")
if not str(dr.get("survives_label", "")).strip():
    errs.append("drivers.survives_label is missing")
# The audit must be able to say when its two files' clocks can't be compared.
if not str(r.get("resolution_audit", {}).get("clock_caution", "")).strip():
    errs.append("resolution_audit.clock_caution is missing")
# The engine computes these five by id, and the page prints their words. One missing
# would drop a question from the audit verdicts without anyone noticing it had gone.
ar = r.get("audit_readiness") or {}
if [x.get("id") for x in ar.get("signals", [])] != ["returning", "human_reply", "reopened", "low_rating", "escalated"]:
    errs.append("audit_readiness.signals must be returning, human_reply, reopened, low_rating, escalated")
for x in [dict(ar.get("claim") or {}, id="claim", short="-")] + ar.get("signals", []):
    errs += [f"audit_readiness {x.get('id')} has no {k}" for k in ("title", "short", "needs") if not str(x.get(k, "")).strip()]
if not str(ar.get("disclaimer", "")).strip():
    errs.append("audit_readiness.disclaimer is missing")
ap = ar.get("params") or {}
for k in ("coverage", "fill", "rated"):
    v = ap.get(k) or {}
    if v.get("dir") != "higher" or not all(isinstance(v.get(x), (int, float)) for x in ("pass", "warn")):
        errs.append(f"audit_readiness.params.{k} needs dir: higher, pass and warn")
if ap.get("provisional") is not True:
    errs.append("audit_readiness.params must be marked provisional: they are not calibrated")
# The engine splits a status into lower-case words and looks each up in these lists, so
# an entry with a capital, a space or a hyphen in it could never match anything.
sw = r.get("status_words") or {}
for key in ("closed", "negations", "fillers"):
    words = sw.get(key)
    if not isinstance(words, list) or not words:
        errs.append(f"status_words.{key} must be a non-empty list")
        continue
    errs += [f"status_words.{key} {w!r} is not one lower-case word" for w in words
             if not isinstance(w, str) or w != w.lower() or not re.fullmatch(r"[^\W_]+", w)]
# The engine reads these six keys from every change record by name, so a missing one
# would silently empty C2, C3 and the status checks rather than fail.
HISTORY_KEYS = {"case_id", "changed_at", "field", "new_value", "old_value", "changed_by"}
hc = r.get("history_columns") or {}
errs += [f"history_columns is missing {k}" for k in sorted(HISTORY_KEYS - set(hc))]
errs += [f"history_columns.{k} is not a key the engine reads" for k in sorted(set(hc) - HISTORY_KEYS)]
# Read by name in the engine; a missing list would quietly turn every word score back
# into "no responses".
ct = r.get("csat_text") or {}
for key in ("good", "bad", "no_response"):
    words = ct.get(key)
    if not isinstance(words, list) or not words:
        errs.append(f"csat_text.{key} must be a non-empty list")
    else:
        errs += [f"csat_text.{key} {w!r} is not lower case" for w in words if not isinstance(w, str) or w != w.lower()]
if ct and set(ct.get("good", [])) & set(ct.get("bad", [])):
    errs.append("csat_text: a word is both good and bad")
# B3's count of distinct reasons is read by name, and like every judgement value it is
# a starting point, not a benchmark.
b3 = next((c for c in r["checks"] if c["id"] == "B3"), {})
sp = b3.get("sprawl") or {}
if not (isinstance(sp.get("pass"), (int, float)) and isinstance(sp.get("warn"), (int, float)) and sp.get("dir") == "lower"):
    errs.append("B3.sprawl needs dir: lower, pass and warn")
elif sp.get("provisional") is not True:
    errs.append("B3.sprawl must be marked provisional: it is not calibrated")
b12 = next((c for c in r["checks"] if c["id"] == "B12"), {})
ov = b12.get("overload") or {}
for k in ("min_cases_per_reason", "min_reasons", "spread_factor"):
    if not isinstance(ov.get(k), (int, float)) or ov.get(k) <= 0:
        errs.append(f"B12.overload.{k} must be a positive number")
if ov and ov.get("provisional") is not True:
    errs.append("B12.overload must be marked provisional: it is not calibrated")
# One version number, kept in rules.yaml. package.json has to carry a version of its
# own because npm insists, so it is checked against this one here rather than trusted
# to be bumped by hand alongside it, which is how the two came to disagree.
pkg_version = json.loads((root / "package.json").read_text()).get("version")
if str(pkg_version) != str(r["meta"]["version"]):
    errs.append(f"package.json version {pkg_version} does not match rules.yaml meta.version {r['meta']['version']}")
if errs:
    sys.exit("Rule errors:\n" + "\n".join(errs))
# The build id. A placeholder in the committed artefact, replaced with the commit SHA
# by scripts/stamp_build.py at deploy time. It has to be a placeholder rather than the
# real SHA: a commit cannot contain its own SHA, and writing one at build time would
# make "dist matches a fresh build" fail on every run. An unstamped build keeps saying
# "unstamped", which is true of a page opened straight out of a clone.
r["meta"]["build"] = BUILD_PLACEHOLDER
(root / "dist").mkdir(exist_ok=True)
(root / "dist/rules.json").write_text(json.dumps(r, default=str))
comment_fields = sum(1 for f in r["fields"].values() if f.get("level") == "comment")
print(f"rules {r['meta']['version']}: {len(r['checks'])} checks, {len(r['uses'])} uses, "
      f"{len(r['signals'])} signals, {comment_fields} comment fields")
