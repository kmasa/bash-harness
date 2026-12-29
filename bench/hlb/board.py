"""Provisional HLB ranking on scored BH tasks: board.py [054|055|055-fix|inkling|inkling-afk]."""
import csv
import sys
from fractions import Fraction
from pathlib import Path

base = Path(__file__).parent
if sys.argv[1:] not in ([], ["054"], ["055"], ["055-fix"], ["inkling"], ["inkling-afk"]):
    raise SystemExit("usage: board.py [054|055|055-fix|inkling|inkling-afk]")
afk = sys.argv[1:] == ["inkling-afk"]
qafk = sys.argv[1:] in (["054"], ["055"], ["055-fix"])
inkling = bool(sys.argv[1:]) and not qafk
deep_only = inkling or qafk
if inkling:
    version, model, prefix = "0.5.1", "Inkling-2-Mini max (DeepSWEのみ)", "inkling"
    if afk:
        version, model = "0.5.2", model + " AFK"
    prices = .021277, .004255, .070924
else:
    version, model, prefix = "0.5.0", "Qwen4-35B-A3B-FP8 high", "qwen"
    prices = .018743, .003749, .062476
if qafk:
    version, model = ".".join(sys.argv[1][:3]), model + " AFK (DeepSWEのみ)"
bh = f"BH {version}"
with (base / ("inkling-max.csv" if inkling else "qwen-high.csv")).open() as f:
    rows = csv.DictReader(f)
    names = [h for h in rows.fieldnames[2:] if h != "rlm"]
    official = {(r["bench"], r["task"]): r for r in rows}
with (base / f"{prefix}-cost.csv").open() as f:
    costs = {(r["bench"], r["task"]): r for r in csv.DictReader(f)}
benches = []
spent = dict.fromkeys([*names, bh], 0.0)


def rates(batch):
    path = base / "results" / version / batch / "results.csv"
    if not path.exists():
        raise SystemExit(f"{model} | {bh} 採点待ち")
    with path.open() as f:
        scored = [r for r in csv.DictReader(f) if r["reward"]]
    if not scored:
        raise SystemExit(f"{batch}: 採点待ち")
    tasks = [official[r["bench"], r["task"]] for r in scored]
    wins = sum(Fraction(r["reward"]) for r in scored)
    scores = {h: Fraction(sum(int(t[h]) for t in tasks), 3 * len(tasks)) for h in names}
    scores[bh] = wins / len(tasks)
    rows = []
    for r, task in zip(scored, tasks):
        cost = costs[r["bench"], r["task"]]
        # Pi reports uncached input and cache reads separately. Use HLB prices.
        usd = sum(int(r[k]) * price for k, price in zip(("input", "cache", "output"), prices)) / 1e6
        values = [int(task[h]) / 3 for h in names] + [float(r["reward"])]
        for h in names:
            spent[h] += float(cost[h]) / 3
            values.extend((float(cost[h]), 3))
        spent[bh] += usd
        rows.append(tuple(values + [usd, 1]))
    benches.append((scored[0]["bench"], tuple(rows)))
    return scores, f"{wins}/{len(tasks)}"


def rank(scores):
    return 1 + sum(s > scores[bh] for s in scores.values())


batch = "inkling-deep-051" if inkling else "hf-deep-050"
if qafk:
    batch = "hf-deep-055-fix" if sys.argv[1] == "055-fix" else f"hf-deep-{sys.argv[1]}-afk"
deep, ds = rates("inkling-deep-052-afk" if afk else batch)
targets = [("oppi", "oppi"), ("pi", "stock-pi")]
if deep_only:
    macro = deep
    targets.append(("freehand", "freehand"))
else:
    tb, ts = rates("hf-tb-050")
    macro = {h: (deep[h] + tb[h]) / 2 for h in deep}
trial = {h: usd / sum(len(rows) for _, rows in benches) for h, usd in spent.items()}
cost_score = {h: 100 * min(trial.values()) / trial[h] if trial[h] else 100 for h in trial}
best = max(macro.values()) or 1
total = {h: 70 * float(macro[h] / best) + .3 * cost_score[h] for h in macro}
order = sorted(total, key=total.get, reverse=True)
tier = dict.fromkeys(order, "–")
sys.path.append(str(Path.home() / "harness-leaderboard"))
try:
    from hlb import scoring
except ModuleNotFoundError:
    print("Tier 非表示: HLB v0.1.24 の hlb.scoring が必要です")
else:
    parts = dict(zip(macro, scoring._overall_parts(tuple(benches), (1.0,), len(macro))))
    _, groups = scoring._overall_ties(tuple(parts[h] for h in order), 70)
    for g, members in enumerate(groups, 1):
        for j in members:
            tier[order[j]] = f"T{g}"

print(f"{model} | 共通課題・暫定順位（非公式）")
print(f"{bh}  Overall {rank(total)}/{len(total)}位 {tier[bh]}  成績 {rank(macro)}位  "
      f"コスト {rank(cost_score)}位  DeepSWE {rank(deep)}位 ({ds})" +
      ("" if deep_only else f"  TB {rank(tb)}位 ({ts})"))
print("Overall差 BH − 相手 :", "  ".join(
    f"{label} {total[bh] - total[h]:+.2f}pt"
    for h, label in targets))
print("Overall = 成績70% + コスト30% | HLB単価 | BH 各1回・公式 v0.1.24 各3回")
low, high = min(total.values()), max(total.values())
columns = "DeepSWE" if deep_only else "  Macro  DeepSWE      TB"
print(f"    # Tier Harness            Overall {columns}  $/trial   Cost   {low:.2f} → {high:.2f}")
previous = None
for i, h in enumerate(order, 1):
    if total[h] != previous:
        place = i
        previous = total[h]
    mark = "▶" if h == bh else "◆" if h in dict(targets) else " "
    label = "stock-pi" if h == "pi" else h
    relative = (total[h] - low) / (high - low) if high > low else 0
    blocks, part = divmod(round(relative * 160), 8)
    bar = "█" * blocks + " ▏▎▍▌▋▊▉"[part].strip()
    rates_text = f"{float(macro[h]):7.2%}"
    if not deep_only:
        rates_text += f" {float(deep[h]):7.2%} {float(tb[h]):7.2%}"
    print(f" {mark} {place:2} {tier[h]:4} {label:18} {total[h]:6.2f} {rates_text}"
          f" {trial[h]:8.5f} {cost_score[h]:6.2f}   {bar}")
