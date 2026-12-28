"""Generate the Support Signal demo dataset.

A fictional B2B SaaS company, Larkspur (workforce scheduling software), with
twelve months of support cases. Every flaw is planted on purpose and listed in
data/DATASHEET.md with the verdict it should trigger. Nothing here is derived
from any real company's data.

Run: python3 generator/generate_demo.py   (fixed seed, so output is identical every run)
"""
import csv
import hashlib
import json
import math
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

SEED = 20261001
rng = np.random.default_rng(SEED)
OUT = Path(__file__).resolve().parent.parent / "data"
OUT.mkdir(exist_ok=True)

START = datetime(2025, 10, 1)
END = datetime(2026, 9, 30, 18, 0)
HISTORY_START = datetime(2026, 1, 12)  # field history switched on here
N_ACCOUNTS = 900

PRODUCTS = ["Rota", "Timesheets", "Payroll Connect"]
PRODUCT_P = [0.5, 0.3, 0.2]
SIZES = ["Small", "Mid", "Enterprise"]
SIZE_P = [0.55, 0.33, 0.12]
RATE_PRODUCT = {"Rota": 3.6, "Timesheets": 4.8, "Payroll Connect": 10.5}
RATE_SIZE = {"Small": 0.7, "Mid": 1.2, "Enterprise": 2.0}

# Customer needs (the true theme of each case). weight per product, typical days, complexity
THEMES = {
    "Login issue":                 dict(w=(8, 6, 5), days=0.6, cx=0.1, subj=["Can't log in to Larkspur", "Login keeps failing for our managers", "Locked out after password change"]),
    "Password reset":              dict(w=(7, 6, 4), days=0.3, cx=0.0, subj=["Need a password reset for a staff member", "Password reset email not arriving"]),
    "SSO":                         dict(w=(3, 3, 3), days=2.5, cx=0.4, subj=["SSO login stopped working with Azure AD", "Single sign-on redirect loop for all users"]),
    "Add users":                   dict(w=(8, 6, 4), days=0.4, cx=0.0, subj=["How do I add new starters to the rota", "Bulk add 40 users from a spreadsheet"]),
    "Rota publishing":             dict(w=(10, 2, 2), days=1.2, cx=0.2, subj=["Published rota not showing for staff", "Rota changes not saving before publish"]),
    "Shift swap not working":      dict(w=(8, 1, 1), days=1.5, cx=0.3, subj=["Shift swap requests stuck pending", "Staff can't swap shifts in the app"]),
    "Notifications not received":  dict(w=(6, 4, 3), days=1.8, cx=0.3, subj=["Staff not getting shift notifications", "Push notifications stopped on Android"]),
    "Timesheet approval":          dict(w=(1, 10, 4), days=1.0, cx=0.2, subj=["Managers can't approve timesheets", "Approved timesheets reverting to draft"]),
    "Clock-in error":              dict(w=(2, 9, 2), days=1.4, cx=0.3, subj=["Clock-in error at the Leeds site", "Geofence blocking clock-in for remote staff"]),
    "Export to payroll failed":    dict(w=(0, 3, 14), days=6.0, cx=0.8, subj=["Payroll export failed this morning", "Export to Sage payroll missing overtime hours"]),
    "Payroll mapping":             dict(w=(0, 2, 10), days=7.0, cx=0.8, subj=["Pay codes mapping wrong in payroll file", "Holiday pay mapped to wrong code in export"]),
    "API error":                   dict(w=(1, 2, 7), days=8.0, cx=0.9, subj=["API returning 500 on shifts endpoint", "Webhook payload missing employee ID"]),
    "Billing question":            dict(w=(6, 5, 5), days=0.8, cx=0.1, subj=["Question about our latest invoice", "Why did our bill go up this month"]),
    "Invoice copy":                dict(w=(4, 3, 3), days=0.3, cx=0.0, subj=["Please send a copy of invoice for March", "Need VAT invoice for finance"]),
    "Mobile app crash":            dict(w=(5, 4, 2), days=3.0, cx=0.5, subj=["App crashes when opening the rota", "iOS app closes on login"]),
    "Report request":              dict(w=(4, 4, 3), days=1.0, cx=0.1, subj=["How do I report on hours by site", "Need a labour cost report by week"]),
    "Data import":                 dict(w=(3, 3, 4), days=2.0, cx=0.4, subj=["Import of staff list failing on row 12", "CSV import ignoring contract hours"]),
    "Cancel subscription":         dict(w=(2, 2, 2), days=1.0, cx=0.1, subj=["We'd like to cancel our subscription", "Notice to end our contract"]),
}
THEME_NAMES = list(THEMES)
RARE_REASONS = ["GDPR request", "Holiday accrual", "Custom field", "Branding", "Webhook"]
DUP_LABELS = {"Login issue": "Login Issues", "SSO": "Single sign-on"}  # near-duplicate reason labels
JUNK_SUBJECTS = ["Help", "Urgent", "", "Question", "Re: ", "Issue"]
GROUPS_FIRST = ["Frontline UK", "Frontline UK", "Frontline UK", "Frontline IE"]
GROUPS_LATER = ["Product Specialists", "Payroll Team", "Engineering"]
AGENTS = [f"Agent {c}" for c in "ABCDEFGHIJKLMNOPQRSTUV"]
NOTE_TEMPLATES = ["Walked customer through settings; resolved.", "Reset credentials and confirmed access.",
                  "Fixed mapping in admin and re-ran export.", "Bug logged with engineering; workaround given.",
                  "Sent article and confirmed customer happy.", "Corrected data and re-published rota."]
ARTICLES = [f"KB-{n}" for n in range(101, 160)]


def pick(seq, p=None):
    return seq[rng.choice(len(seq), p=p)]


def iso(d):
    return d.strftime("%Y-%m-%d %H:%M") if d else ""


accounts = []
for i in range(N_ACCOUNTS):
    product = pick(PRODUCTS, PRODUCT_P)
    size = pick(SIZES, SIZE_P)
    accounts.append(dict(id=f"ACC-{i+1:04d}", product=product, size=size,
                         n=int(rng.poisson(RATE_PRODUCT[product] * RATE_SIZE[size]))))

cases, history = [], []
seq = 10000
for a in accounts:
    pidx = PRODUCTS.index(a["product"])
    w = np.array([THEMES[t]["w"][pidx] for t in THEME_NAMES], float)
    w /= w.sum()
    acc_cases = []
    for _ in range(a["n"]):
        seq += 1
        theme = THEME_NAMES[rng.choice(len(THEME_NAMES), p=w)]
        T = THEMES[theme]
        created = START + timedelta(minutes=int(rng.integers(0, int((END - START).total_seconds() // 60) - 60 * 24 * 3)))
        # ownership: complexity drives handoffs
        owners = 1 + int(rng.poisson(0.35 + 1.6 * T["cx"]))
        eng = owners >= 2 and rng.random() < 0.25 + 0.5 * T["cx"]
        days = float(rng.lognormal(math.log(T["days"]), 0.9)) * (1 + 0.6 * (owners - 1))
        if eng:
            days *= 2.2
        closed = created + timedelta(days=days)
        status = "Solved"
        if closed > END:
            closed, status = None, pick(["Open", "Pending", "On-hold"])
        acc_cases.append(dict(seq=seq, theme=theme, created=created, closed=closed, status=status,
                              owners=owners, eng=eng, days=days))
    # genuine service effect: an account with a slow AND passed-around case is more likely to churn
    slow_passed = any(c["closed"] is not None and c["days"] > 30 and c["owners"] >= 3 for c in acc_cases)
    logit = -2.7 + {"Rota": 0.0, "Timesheets": 0.35, "Payroll Connect": 1.25}[a["product"]] + 0.95 * slow_passed
    a["churned"] = bool(acc_cases) and rng.random() < 1 / (1 + math.exp(-logit))
    a["cases"] = acc_cases

channels, ch_p = ["Email", "Chat", "Phone", "Web form"], [0.55, 0.25, 0.15, 0.05]
for a in accounts:
    # churners often log an exit event in a case before leaving
    if a["churned"] and a["cases"] and rng.random() < 0.45:
        c = a["cases"][int(rng.integers(0, len(a["cases"])))]
        c["theme"], c["exit"] = "Cancel subscription", "Cancellation request"
    for c in a["cases"]:
        T = THEMES[c["theme"]]
        r = rng.random()
        if r < 0.24:
            reason = pick(["Other", "Other", "Other", "General", ""])  # catch-all swallows ~24%
        elif r < 0.37:
            reason = pick(["Tier 2", "Escalated to Engineering", "Billing team"])  # team-type reasons ~13%
        elif r < 0.372:
            reason = pick(RARE_REASONS)
        else:
            reason = c["theme"]
            if reason in DUP_LABELS and rng.random() < 0.4:
                reason = DUP_LABELS[reason]
        subject = pick(JUNK_SUBJECTS) if rng.random() < 0.12 else pick(T["subj"])
        description = "" if rng.random() < 0.2 else f"{pick(T['subj'])}. Affects {int(rng.integers(1, 40))} staff at our {pick(['London', 'Leeds', 'Dublin', 'Bristol', 'Glasgow'])} site."
        if subject.strip() and len(subject.split()) < 5 and description == "":
            pass
        first_group = pick(GROUPS_FIRST)
        groups = [first_group]
        if c["owners"] >= 2:
            groups.append("Engineering" if c["eng"] else pick(GROUPS_LATER[:2]))
        agents = list(rng.choice(AGENTS, size=min(c["owners"], len(AGENTS)), replace=False))
        closed = c["closed"]
        surveyed = closed is not None and rng.random() < (0.30 if c["days"] < 3 else 0.12)  # happier customers answer more
        if surveyed:
            base = 4.6 - 0.25 * (c["owners"] - 1) - (0.9 if c["days"] > 30 else 0.0) - (0.3 if c["eng"] else 0)
            csat = int(min(5, max(1, round(rng.normal(base, 0.7)))))
        else:
            csat = ""
        note = pick(NOTE_TEMPLATES) if closed is not None and rng.random() < 0.38 else ""
        article = pick(ARTICLES) if closed is not None and rng.random() < 0.12 else ""
        last_update = (closed or (END - timedelta(days=float(rng.exponential(9)))))
        if last_update < c["created"]:
            last_update = c["created"] + timedelta(hours=2)
        wait = int(c["days"] * 1440 * rng.uniform(0.1, 0.5)) if closed is not None else ""
        row = dict(
            case_id=f"LS-{c['seq']}", created_at=iso(c["created"]), closed_at=iso(closed), status=c["status"],
            owner=agents[-1], group=groups[-1], reason=reason, subject=subject, description=description,
            account_id=a["id"], account_size=a["size"], product=a["product"],
            channel=pick(channels, ch_p), priority=pick(["Low", "Normal", "High", "Urgent"], [0.2, 0.55, 0.2, 0.05]),
            escalated="Yes" if c["eng"] and rng.random() < 0.04 else "No",  # flag rarely set
            resolution_note=note, linked_article=article, last_update_at=iso(last_update),
            csat_score=csat, churned="Yes" if a["churned"] else "No", exit_event=c.get("exit", ""),
            # history-export-only columns
            reopens=int(rng.poisson(0.12)) if closed is not None else 0,
            assignee_stations=c["owners"], group_stations=len(groups), requester_wait_minutes=wait,
        )
        cases.append(row)
        # change log, only for changes after tracking was switched on
        t = c["created"]
        step = (closed or END) - t
        changes = []
        for k in range(1, len(groups)):
            changes.append(("group", groups[k - 1], groups[k]))
        for k in range(1, len(agents)):
            changes.append(("owner", agents[k - 1], agents[k]))
        if closed is not None:
            changes.append(("status", "Open", "Solved"))
        for j, (field, old, new) in enumerate(changes):
            when = t + step * ((j + 1) / (len(changes) + 1))
            if when >= HISTORY_START:
                history.append(dict(case_id=row["case_id"], changed_at=iso(when), field=field, old_value=old, new_value=new))

# planted: password resets are the one well documented reason, so the ranked shortlist has
# something to mark "try an agent" beside quick reasons nobody has written up. Its own
# random stream, and before the duplicates, so no other value in any file moves.
krng = np.random.default_rng([SEED, 4])
for row in cases:
    if row["reason"] == "Password reset" and row["closed_at"] and not (row["resolution_note"] or row["linked_article"]):
        if krng.random() < 0.7:
            row["linked_article"] = ARTICLES[krng.integers(len(ARTICLES))]

# planted date errors: about 1% closed before created
closed_rows = [r for r in cases if r["closed_at"]]
for r in rng.choice(len(closed_rows), size=int(len(closed_rows) * 0.011), replace=False):
    row = closed_rows[r]
    c = datetime.strptime(row["created_at"], "%Y-%m-%d %H:%M")
    row["closed_at"] = iso(c - timedelta(hours=int(rng.integers(2, 200))))

# planted duplicates: about 0.5% of rows repeated
dups = [dict(cases[i]) for i in rng.choice(len(cases), size=int(len(cases) * 0.005), replace=False)]
cases.extend(dups)
order = rng.permutation(len(cases))
cases = [cases[i] for i in order]

SNAPSHOT_COLS = ["case_id", "created_at", "closed_at", "status", "owner", "group", "reason", "subject", "description",
                 "account_id", "account_size", "product", "channel", "priority", "escalated", "resolution_note",
                 "linked_article", "last_update_at", "csat_score", "churned", "exit_event"]
HISTORY_COLS = SNAPSHOT_COLS + ["reopens", "assignee_stations", "group_stations", "requester_wait_minutes"]


def write(path, cols, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


write(OUT / "larkspur_snapshot.csv", SNAPSHOT_COLS, cases)
write(OUT / "larkspur_with_history.csv", HISTORY_COLS, cases)
write(OUT / "larkspur_history_log.csv", ["case_id", "changed_at", "field", "old_value", "new_value"],
      sorted(history, key=lambda h: h["changed_at"]))

stats = dict(seed=SEED, accounts=N_ACCOUNTS, accounts_with_cases=sum(1 for a in accounts if a["cases"]),
             cases=len(cases), history_rows=len(history),
             churned_accounts=sum(1 for a in accounts if a["churned"]))

# ---------------------------------------------------------------------------
# Bot layer, for the resolution audit.
# Runs after everything above on its own random stream, so the case exports,
# their planted flaws and the churn drivers are byte-for-byte unchanged.
# Bot conversations sit in their own files; the cases that follow them are
# existing human case rows: each bot conversation is timed relative to one.
# ---------------------------------------------------------------------------
brng = np.random.default_rng([SEED, 1])
WINDOW = timedelta(days=30)
BOT_LAST_END = END - WINDOW  # every claimed resolution has a complete 30-day window

# Exact planted counts. Claimed resolved: 1,200. Not claimed: 300 (out of audit scope).
BOT_PLAN = {
    "escalated":      96,   # claimed resolved, then handed to a human within the hour
    "same_theme_7":   84,   # same account, same theme, back within 7 days
    "same_theme_14":  48,   # ... within 7 to 14 days
    "same_theme_30":  48,   # ... within 14 to 30 days
    "unrelated":      120,  # same account back within 30 days, different theme only
    "reopened":       72,   # the bot conversation itself was reopened
    "silence":        732,  # no case from the account within 30 days
    "handoff":        210,  # bot did not claim resolution, handed to a human
    "abandoned":      90,   # bot did not claim resolution, customer left
}
LAGS = {  # (low, high) in days between bot conversation ending and the follow-up case
    "escalated": (5 / 1440, 55 / 1440), "handoff": (5 / 1440, 55 / 1440),
    "same_theme_7": (0.5, 6.5), "same_theme_14": (7.5, 13.5), "same_theme_30": (14.5, 29.5),
    "unrelated": (1.0, 29.0),
}
CONTRADICTED = {"reopened", "escalated", "same_theme_7", "same_theme_14", "same_theme_30"}
NOT_CLAIMED = {"handoff", "abandoned"}


def reason_theme(reason):
    """The theme a case reason names, or None for catch-all, team-type and rare reasons."""
    if reason in THEMES:
        return reason
    return next((t for t, d in DUP_LABELS.items() if d == reason), None)


def parse(s):
    return datetime.strptime(s, "%Y-%m-%d %H:%M")


def bpick(seq, p=None):
    return seq[brng.choice(len(seq), p=p)]


acc_by_id = {a["id"]: a for a in accounts}
case_rows = {r["case_id"]: r for r in cases}  # duplicates collapse onto one case
acc_cases = {a["id"]: [] for a in accounts}
for r in sorted(case_rows.values(), key=lambda r: (r["created_at"], r["case_id"])):
    acc_cases[r["account_id"]].append((parse(r["created_at"]), r))


def in_window(acc, end):
    return [(t, r) for t, r in acc_cases[acc] if end < t <= end + WINDOW]


def theme_draw(acc):
    pidx = PRODUCTS.index(acc_by_id[acc]["product"])
    w = np.array([THEMES[t]["w"][pidx] for t in THEME_NAMES], float)
    return THEME_NAMES[brng.choice(len(THEME_NAMES), p=w / w.sum())]


busy = {a["id"]: [] for a in accounts}  # (start, window end) of bot conversations already placed


def free(acc, start, end):
    return all(end + WINDOW < s or start > e for s, e in busy[acc])


bots = []


def place(kind, acc, end, intent, follow):
    start = end - timedelta(minutes=int(brng.integers(2, 16)))
    if start < START or end > BOT_LAST_END or not free(acc, start, end):
        return False
    busy[acc].append((start, end + WINDOW))
    lag = round((follow[0] - end).total_seconds() / 86400, 3) if follow else ""
    bots.append(dict(kind=kind, acc=acc, start=start, end=end, intent=intent,
                     follow=follow[1]["case_id"] if follow else "", lag=lag))
    return True


# Anchored kinds: a bot conversation placed shortly before an existing case.
all_cases = [(acc, t, r) for acc, lst in acc_cases.items() for t, r in lst]
for kind in ["handoff", "escalated", "same_theme_7", "same_theme_14", "same_theme_30", "unrelated"]:
    need, placed, tries = BOT_PLAN[kind], 0, 0
    while placed < need:
        tries += 1
        if tries > 200000:
            raise SystemExit(f"could not place {need} {kind} bot conversations")
        acc, t, r = all_cases[brng.integers(len(all_cases))]
        theme = reason_theme(r["reason"])
        if theme is None:
            continue
        if kind in ("escalated", "handoff") and r["channel"] != "Chat":
            continue  # a handoff from the bot lands as a chat case
        lo, hi = LAGS[kind]
        end = parse(iso(t - timedelta(days=float(brng.uniform(lo, hi)))))
        win = in_window(acc, end)
        if kind == "unrelated":
            themes = {reason_theme(x["reason"]) for _, x in win}
            if None in themes:
                continue  # every case in the window must show a readable, different theme
            intent = theme_draw(acc)
            if intent in themes:
                continue
            follow = win[0]
        else:
            if [x["case_id"] for _, x in win] != [r["case_id"]]:
                continue  # the follow-up must be the only case in the window
            intent, follow = theme, (t, r)
        placed += place(kind, acc, end, intent, follow)

# Unanchored kinds: nothing from the account in the 30 days after.
acc_ids = [a["id"] for a in accounts]
acc_w = np.array([a["n"] + 1 for a in accounts], float)
acc_w /= acc_w.sum()
span = int((BOT_LAST_END - START).total_seconds() // 60)
for kind in ["reopened", "silence", "abandoned"]:
    need, placed, tries = BOT_PLAN[kind], 0, 0
    while placed < need:
        tries += 1
        if tries > 200000:
            raise SystemExit(f"could not place {need} {kind} bot conversations")
        acc = acc_ids[brng.choice(len(acc_ids), p=acc_w)]
        end = START + timedelta(minutes=int(brng.integers(60 * 24, span)))
        if in_window(acc, end):
            continue
        placed += place(kind, acc, end, theme_draw(acc), None)

bots.sort(key=lambda b: (b["start"], b["acc"]))
bot_rows, truth_rows = [], []
for i, b in enumerate(bots):
    a = acc_by_id[b["acc"]]
    linked = [r["case_id"] for _, r in in_window(b["acc"], b["end"])]
    bid = f"BOT-{i + 1:05d}"
    bot_rows.append(dict(
        bot_conversation_id=bid, started_at=iso(b["start"]), ended_at=iso(b["end"]), account_id=a["id"],
        account_size=a["size"], product=a["product"], intent=b["intent"],
        customer_message=bpick(THEMES[b["intent"]]["subj"]),
        claimed_resolved="No" if b["kind"] in NOT_CLAIMED else "Yes",
        # with-history only
        reopens=int(brng.integers(1, 3)) if b["kind"] == "reopened" else 0,
        linked_case_ids=";".join(linked),
    ))
    truth_rows.append(dict(
        bot_conversation_id=bid, planted=b["kind"], claimed_resolved=bot_rows[-1]["claimed_resolved"],
        audit_snapshot="out_of_scope" if b["kind"] in NOT_CLAIMED else "cant_tell",
        audit_with_history="out_of_scope" if b["kind"] in NOT_CLAIMED else
        "contradicted" if b["kind"] in CONTRADICTED else "not_contradicted",
        follow_up_case_id=b["follow"], lag_days=b["lag"], account_churned="Yes" if a["churned"] else "No",
    ))

# Bot ratings, with history only. Planted for the audit verdicts: a survey went out on
# exactly half the conversations and is marked "offered" where nobody answered, so the
# column looks half full while only 10% of conversations were rated. Counting filled
# cells instead of answers would turn the low-rating verdict from amber to green. Its
# own random stream, so nothing else in the bot layer moves.
rrng = np.random.default_rng([SEED, 3])
RATED_SHARE, OFFERED_SHARE = 0.10, 0.40
for want in ("Yes", "No"):    # drawn separately, so the share holds among the claimed ones
    group = [r for r in bot_rows if r["claimed_resolved"] == want]
    order = rrng.permutation(len(group))
    n_rated, n_offered = round(len(group) * RATED_SHARE), round(len(group) * OFFERED_SHARE)
    for k, i in enumerate(order):
        group[i]["csat_score"] = int(rrng.integers(1, 6)) if k < n_rated else "offered" if k < n_rated + n_offered else ""

BOT_SNAPSHOT_COLS = ["bot_conversation_id", "started_at", "ended_at", "account_id", "account_size", "product",
                     "intent", "customer_message", "claimed_resolved"]
BOT_HISTORY_COLS = BOT_SNAPSHOT_COLS + ["reopens", "linked_case_ids", "csat_score"]
TRUTH_COLS = ["bot_conversation_id", "planted", "claimed_resolved", "audit_snapshot", "audit_with_history",
              "follow_up_case_id", "lag_days", "account_churned"]
write(OUT / "larkspur_bot_snapshot.csv", BOT_SNAPSHOT_COLS, bot_rows)
write(OUT / "larkspur_bot_with_history.csv", BOT_HISTORY_COLS, bot_rows)
write(OUT / "larkspur_bot_truth.csv", TRUTH_COLS, truth_rows)


def self_check():
    """Re-derive every label from the written files alone and compare with what was planted."""
    def read(name):
        with open(OUT / name, newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))
    snap_cases = {r["case_id"]: r for r in read("larkspur_snapshot.csv")}
    truth = {r["bot_conversation_id"]: r for r in read("larkspur_bot_truth.csv")}
    assert "linked_case_ids" not in read("larkspur_bot_snapshot.csv")[0]
    for b in read("larkspur_bot_with_history.csv"):
        t = truth[b["bot_conversation_id"]]
        end = parse(b["ended_at"])
        expect_links = sorted(
            (parse(r["created_at"]), cid) for cid, r in snap_cases.items()
            if r["account_id"] == b["account_id"] and end < parse(r["created_at"]) <= end + WINDOW)
        links = [snap_cases[c] for c in b["linked_case_ids"].split(";") if c]
        assert [c for _, c in expect_links] == [r["case_id"] for r in links], b["bot_conversation_id"]
        same = [r for r in links if reason_theme(r["reason"]) == b["intent"]]
        if b["claimed_resolved"] == "No":
            label = "handoff" if same else "abandoned"
        elif int(b["reopens"]) > 0:
            label = "reopened"
        elif same:
            lag = (parse(same[0]["created_at"]) - end).total_seconds() / 86400
            label = ("escalated" if lag <= 1 / 24 else "same_theme_7" if lag <= 7
                     else "same_theme_14" if lag <= 14 else "same_theme_30")
        else:
            label = "unrelated" if links else "silence"
        assert label == t["planted"], (b["bot_conversation_id"], label, t["planted"])
    for kind, n in BOT_PLAN.items():
        assert sum(1 for t in truth.values() if t["planted"] == kind) == n, kind


self_check()

kinds = [b["kind"] for b in bots]
claimed = [t for t in truth_rows if t["claimed_resolved"] == "Yes"]
dup_spelt = sum(1 for b in bots if b["kind"] in CONTRADICTED - {"reopened"}
                and case_rows[b["follow"]]["reason"] in DUP_LABELS.values())
stats["bot"] = dict(
    seed=[SEED, 1],
    conversations=len(bots),
    claimed_resolved=len(claimed),
    not_claimed=dict(handoff=kinds.count("handoff"), abandoned=kinds.count("abandoned")),
    planted={k: kinds.count(k) for k in BOT_PLAN if k not in NOT_CLAIMED},
    same_theme_cumulative=dict(
        within_7=kinds.count("same_theme_7"),
        within_14=kinds.count("same_theme_7") + kinds.count("same_theme_14"),
        within_30=kinds.count("same_theme_7") + kinds.count("same_theme_14") + kinds.count("same_theme_30")),
    ratings=dict(
        seed=[SEED, 3],
        claimed_rated=sum(1 for r in bot_rows if r["claimed_resolved"] == "Yes" and r["csat_score"] not in ("", "offered")),
        claimed_offered_unanswered=sum(1 for r in bot_rows if r["claimed_resolved"] == "Yes" and r["csat_score"] == "offered")),
    follow_ups_with_near_duplicate_reason=dup_spelt,
    silence_on_churned_accounts=sum(1 for t in truth_rows if t["planted"] == "silence" and t["account_churned"] == "Yes"),
    expected_audit=dict(
        snapshot=dict(contradicted=0, not_contradicted=0, cant_tell=len(claimed)),
        with_history=dict(
            contradicted=sum(1 for t in claimed if t["audit_with_history"] == "contradicted"),
            not_contradicted=sum(1 for t in claimed if t["audit_with_history"] == "not_contradicted"),
            cant_tell=0)),
)
# ---------------------------------------------------------------------------
# Comment layer: the same cases as one row per case comment.
#
# A real helpdesk export is often one row per comment or email, with the case
# fields repeated on every row. This writes that shape without changing a single
# case: every comment is derived deterministically from the case row it belongs
# to, with no random stream at all, so the files above stay byte-for-byte
# identical and a case row repeated by the duplicate planter expands to an
# identical set of comment rows. Those are true duplicates, which is the point:
# a one-to-many export can still contain a row sent twice, and the two must not
# be confused.
#
# Comment bodies are built from the case's own subject, never its description, so
# the comment text introduces no word the churn flags were not already reading.
# That is what lets the collapsed file be asserted to give the same verdicts.
# ---------------------------------------------------------------------------
COMMENT_COLS = ["comment_id", "comment_created_at", "comment_author_id", "comment_author_type",
                "comment_public", "comment_body"]
# last_update_at is dropped on purpose: with it gone, the engine has to derive the
# last update from the latest public comment, which is the path worth testing.
COMMENT_ROW_COLS = [c for c in SNAPSHOT_COLS if c != "last_update_at"] + COMMENT_COLS

# Neutral operational wording. Deliberately free of any theme, product or billing
# word, so a comment body adds nothing to the text the checks already read.
AGENT_LINES = [
    "Thanks for getting in touch, I have picked this up and am looking into it now.",
    "I have checked the account settings and can see what you describe here.",
    "Could you confirm whether this affects everyone or just the one person?",
    "I have applied a change at our end, please try again and let me know.",
    "Closing this off now, do come back to us if anything else comes up.",
]
CUSTOMER_LINES = [
    "Thanks for coming back to me, I have tried that and it is still the same.",
    "That has sorted it for us now, thanks very much for your help today.",
    "Adding a bit more detail, this started happening earlier this week.",
    "Any update on this one please, it is holding up the team at our end.",
]
INTERNAL_LINES = [
    "Internal note: checked the logs at our end and nothing obvious is failing.",
    "Internal note: flagging to the wider team in case this comes up again.",
    "Internal note: customer has been chased once already, keeping an eye on it.",
]


def stable(*parts):
    """A deterministic integer from the given strings. No random stream involved."""
    return int(hashlib.md5("|".join(str(p) for p in parts).encode()).hexdigest()[:8], 16)


def comment_rows_for(row):
    """Every comment row for one case row, derived only from that row's own values."""
    h = stable(row["case_id"])
    n = 1 + h % 5                                   # 1 to 5 comments per case
    created = parse(row["created_at"])
    closed = parse(row["closed_at"]) if row["closed_at"] else None
    # Spread the comments across the case's life; an open case gets a short tail.
    span = (closed - created) if closed else timedelta(days=1 + (h % 7))
    # Some cases end on an internal note, so the latest public comment is not the
    # latest comment. That difference is what the derived last update is tested on.
    ends_internal = n > 1 and h % 3 == 0
    out = []
    for i in range(n):
        when = created + span * ((i + 1) / (n + 1))
        from_customer = i % 2 == 1                  # the first comment is the agent's
        internal = ends_internal and i == n - 1
        if internal:
            body = INTERNAL_LINES[(h + i) % len(INTERNAL_LINES)]
            author, kind, public = row["owner"], "Agent", "No"
        elif from_customer:
            body = CUSTOMER_LINES[(h + i) % len(CUSTOMER_LINES)]
            author, kind, public = row["account_id"], "Customer", "Yes"
        else:
            body = AGENT_LINES[(h + i) % len(AGENT_LINES)]
            author, kind, public = row["owner"], "Agent", "Yes"
        # The subject leads the first comment, so the customer's own wording survives
        # in a file whose subject column a reader might not keep.
        if i == 0 and row["subject"].strip():
            body = f"{row['subject'].strip()}. {body}"
        out.append(dict(row, comment_id=f"{row['case_id']}-C{i + 1}", comment_created_at=iso(when),
                        comment_author_id=author, comment_author_type=kind,
                        comment_public=public, comment_body=body))
    return out


comment_rows = [cr for row in cases for cr in comment_rows_for(row)]
write(OUT / "larkspur_comment_rows.csv", COMMENT_ROW_COLS, comment_rows)

# A second fixture, for duplicates inside a one-to-many export. Individual comment
# rows are repeated here, not whole cases, and enough of them that the duplicate
# share clears C4's amber band: a repeated row is still a fault when the file's
# shape is one row per comment, and the shape must not excuse it.
dup_every = 33
comment_rows_dups = []
for i, cr in enumerate(comment_rows):
    comment_rows_dups.append(cr)
    if i % dup_every == 0:
        comment_rows_dups.append(dict(cr))
write(OUT / "larkspur_comment_rows_with_duplicates.csv", COMMENT_ROW_COLS, comment_rows_dups)


def comment_self_check():
    """Re-derive the comment layer's claims from the written files alone."""
    def read(name):
        with open(OUT / name, newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))
    snap = read("larkspur_snapshot.csv")
    rows = read("larkspur_comment_rows.csv")
    assert "last_update_at" not in rows[0], "the comment file must not carry last_update_at"
    # Same cases, same case-level values, in the same order.
    assert {r["case_id"] for r in rows} == {r["case_id"] for r in snap}
    shared = [c for c in SNAPSHOT_COLS if c != "last_update_at"]
    by_case = {}
    for r in rows:
        by_case.setdefault(r["case_id"], []).append(r)
    for s in snap:
        for r in by_case[s["case_id"]]:
            for col in shared:
                assert r[col] == s[col], (s["case_id"], col, r[col], s[col])
    # A case row repeated by the duplicate planter must expand to identical rows.
    seen, exact_dups = set(), 0
    for r in rows:
        k = tuple(r[c] for c in COMMENT_ROW_COLS)
        if k in seen:
            exact_dups += 1
        seen.add(k)
    # A duplicated case row appears twice, so its case id owns twice its comments:
    # half of them are the redundant copies, and nothing else in the file is one.
    want = sum(len(by_case[r["case_id"]]) // 2 for r in dups)
    assert exact_dups == want, (exact_dups, want)
    # At least one case must end on an internal note, or the derived last update
    # would never differ from the latest comment and the test would prove nothing.
    differs = 0
    for cid, rs in by_case.items():
        pub = [r for r in rs if r["comment_public"] == "Yes"]
        if pub and max(r["comment_created_at"] for r in pub) != max(r["comment_created_at"] for r in rs):
            differs += 1
    assert differs > 0, "no case ends on an internal note"
    # Counted after the redundant copies are set aside, which is what a reader of
    # the collapsed report sees: a duplicated case row does not double its comments.
    uniq = {}
    for r in rows:
        uniq.setdefault(r["case_id"], set()).add(tuple(r[c] for c in COMMENT_ROW_COLS))
    per = sorted(len(v) for v in uniq.values())
    return dict(rows=len(rows), cases=len(by_case), exact_duplicate_rows=exact_dups,
                comments_per_case=dict(min=per[0], median=per[len(per) // 2], max=per[-1]),
                cases_ending_on_internal_note=differs,
                rows_with_duplicates=len(comment_rows_dups),
                exact_duplicate_rows_with_duplicates=exact_dups + sum(
                    1 for i in range(len(comment_rows)) if i % dup_every == 0))


stats["comments"] = comment_self_check()

# ---------------------------------------------------------------------------
# Status layer, for time in each status.
#
# The change log above records one status change per closed case, Open to Solved,
# which is enough to show the log exists and nothing more. This writes a second
# change log with a fuller status trail, on its own random stream after every other
# file is written, so the case exports, the original log, the bot layer and the
# comment layer stay byte-for-byte unchanged.
#
# larkspur_history_log_status.csv = every owner and group row of the original log,
# plus the status trail, plus a changed_by column (agent or automation).
# Planted for the T checks (see DATASHEET.md):
#   - "Awaiting Engineering", a custom status no suggestion covers, so T3 asks.
#   - One status change removed from exactly 10% of the cases that have status rows
#     (never the first row, which would leave the chain intact), so T2 is amber.
#   - changed_by present, so T4 is green.
# Rows before HISTORY_START are dropped, as in the original log.
# ---------------------------------------------------------------------------
srng = np.random.default_rng([SEED, 2])
STATUS_BROKEN_SHARE = 0.10


def spick(seq):
    return seq[srng.choice(len(seq))]


status_rows = []   # (case_id, changed_at, old, new, by), in time order per case
for a in accounts:
    for c in a["cases"]:
        cid = f"LS-{c['seq']}"
        trail = ["New", "Open"]
        for _ in range(int(srng.poisson(0.8))):
            trail += ["Pending", "Open"]
        if c["eng"]:
            trail += ["Awaiting Engineering", "Open"]
        elif srng.random() < 0.1:
            trail += ["On-hold", "Open"]
        final = "Solved" if c["closed"] is not None else c["status"]
        if trail[-1] != final:
            trail.append(final)
        end = c["closed"] or END
        span = (end - c["created"]).total_seconds()
        n = len(trail) - 1
        fracs = sorted(srng.uniform(0.0, 1.0, n - 1).tolist()) + [1.0] if c["closed"] is not None \
            else sorted(srng.uniform(0.0, 1.0, n).tolist())
        for k in range(n):
            when = c["created"] + timedelta(seconds=span * fracs[k])
            old, new = trail[k], trail[k + 1]
            # Automations move a case from New to Open on assignment, and solve a
            # case left pending.
            by = "automation" if (old == "New" or (new == "Solved" and old == "Pending" and srng.random() < 0.5)) else "agent"
            if when >= HISTORY_START:
                status_rows.append(dict(case_id=cid, changed_at=iso(when), field="status", old_value=old,
                                        new_value=new, changed_by=by))

by_case_status = {}
for i, r in enumerate(status_rows):
    by_case_status.setdefault(r["case_id"], []).append(i)
with_status = sorted(by_case_status)
breakable = [cid for cid in with_status if len(by_case_status[cid]) >= 2]
n_break = round(len(with_status) * STATUS_BROKEN_SHARE)
drop = set()
for cid in [breakable[i] for i in sorted(srng.choice(len(breakable), size=n_break, replace=False))]:
    idx = by_case_status[cid]
    drop.add(idx[1 + int(srng.integers(0, len(idx) - 1))])
status_rows = [r for i, r in enumerate(status_rows) if i not in drop]

status_log = [dict(h, changed_by="agent") for h in history if h["field"] != "status"] + status_rows
STATUS_LOG_COLS = ["case_id", "changed_at", "field", "old_value", "new_value", "changed_by"]
write(OUT / "larkspur_history_log_status.csv", STATUS_LOG_COLS, sorted(status_log, key=lambda h: h["changed_at"]))


def status_self_check():
    """Re-derive the planted status flaws from the written files alone."""
    with open(OUT / "larkspur_history_log_status.csv", newline="", encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r["field"] == "status"]
    with open(OUT / "larkspur_with_history.csv", newline="", encoding="utf-8") as f:
        current = {r["case_id"]: r["status"] for r in csv.DictReader(f)}
    trails = {}
    for r in rows:
        trails.setdefault(r["case_id"], []).append(r)
    broken = 0
    for cid, rs in trails.items():
        ok = all(rs[k]["old_value"] == rs[k - 1]["new_value"] for k in range(1, len(rs)))
        broken += not (ok and rs[-1]["new_value"] == current[cid])
    assert broken == n_break, (broken, n_break)
    labels = sorted({v for r in rows for v in (r["old_value"], r["new_value"])})
    assert "Awaiting Engineering" in labels
    return dict(seed=[SEED, 2], rows=len(rows), cases_with_status_rows=len(trails), broken_trails=broken,
                intact_share=round(1 - broken / len(trails), 4), labels=labels,
                automation_rows=sum(1 for r in rows if r["changed_by"] == "automation"))


stats["status"] = status_self_check()

(OUT / "generation_stats.json").write_text(json.dumps(stats, indent=2))
print(json.dumps(stats, indent=2))
