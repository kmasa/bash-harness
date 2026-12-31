"""Rebuild the README figures from the local cattrs results."""
import sys
import csv
from pathlib import Path
from statistics import median

root = Path(__file__).resolve().parents[1]
check = sys.argv[1:2] == ["--check"]
args = sys.argv[2:] if check else sys.argv[1:]
local = bool(args)
source = Path(args[0]) if local else Path(__file__).with_suffix(".csv")
dest = source.parent if local else root / "docs"
with source.open() as f:
    rows = list(csv.DictReader(f))
names = ["bash-harness", "Stock Pi"]
if len(rows) != 6 or any(r["tests_total"] != "76" for r in rows):
    sys.exit("Expected 6 Rapid3 trials with 76 tests each")
limits = {int(r.get("agent_seconds", 300)) for r in rows}
if len(limits) != 1 or (check and limits != {1200}):
    sys.exit("Rapid3: expected a uniform 1200s limit for release")
seconds = limits.pop()
passed = sum(r["tests_passed"] == "76" for r in rows)
costs = []
for name in names:
    group = [r for r in rows if r["harness"] == name]
    if sorted(r["run"] for r in group) != ["1", "2", "3"]:
        sys.exit(f"{name}: expected trials 1, 2, 3")
    runs = [float(r["estimated_usd"]) for r in group]
    if not all(0 < cost < float("inf") for cost in runs):
        sys.exit(f"{name}: invalid estimated cost")
    if check:
        wins = sum(r["tests_passed"] == "76" for r in group)
        print(f"{name}: {wins}/3 complete · median ${median(runs):.6f}")
    costs.append(median(runs))
saving = 100 * (1 - costs[0] / costs[-1])
if check:
    if passed != len(rows):
        sys.exit("Rapid3: incomplete solution — inspect before comparing costs")
    if costs[0] >= costs[1]:
        sys.exit("Rapid3: BH median must be below Stock Pi")
    print(f"Rapid3 PASS: {saving:.1f}% lower median cost")
    sys.exit(0)
difference = costs[0] - costs[1]
sign = "−" if difference < 0 else "+" if difference > 0 else ""
delta = f"{sign}${abs(difference):.2f}"
scale = 558 / max(costs)
value, total = (76, 76) if passed == len(rows) else (passed, len(rows))
label = "Local run" if local else "BH 0.7.5"

for ja in (False, True):
    title = "推定コスト中央値の差（BH − 標準 Pi）" if ja else "Median cost difference (BH − stock Pi)"
    result = "全6試行で全テスト合格" if ja else "Tests passed in every run"
    if passed != len(rows):
        wins = [sum(r["tests_passed"] == "76" for r in rows if r["harness"] == name) for name in names]
        value, total = (f"{n}/3" for n in wins)
        result = "全テスト合格：BH ・ 標準 Pi" if ja else "Runs passing all tests: BH vs. stock Pi"
    foot = f"DeepSWE Lite から 1 課題  ·  各 3 回  ·  上限 {seconds} 秒" if ja else f"One DeepSWE Lite task  ·  3 runs per harness  ·  {seconds}s limit"
    chart = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 468" width="960" height="468" role="img" aria-labelledby="title">
<title id="title">GPT-6.3 Astra · cattrs — {title}: {delta} · {value}/{total}</title>
<defs>
  <linearGradient id="bg" x2="1" y2="1"><stop stop-color="#102539"/><stop offset="1" stop-color="#09121f"/></linearGradient>
  <pattern id="saved" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M-1 1l2 -2M0 10L10 0M9 11l2 -2" stroke="#286258" stroke-width="2"/></pattern>
</defs>
<rect width="960" height="468" rx="22" fill="url(#bg)"/>
<g font-family="Arial, 'Yu Gothic', 'Hiragino Sans', sans-serif" fill="#f3f8ff">
<path d="M39 31l10 9 -10 9m16 0h12" stroke="#62efd0" stroke-width="4" fill="none"/>
<text x="82" y="48" font-size="23" font-weight="bold">GPT-6.3 Astra <tspan fill="#a8bdd4" font-weight="normal"> / medium</tspan></text>
<text x="920" y="48" text-anchor="end" fill="#a8bdd4" font-size="22">Rapid3  /  cattrs</text>
<path d="M40 71H920M40 224H920M480 97V199" stroke="#344960"/>
<g font-weight="bold" text-anchor="middle">
<text x="260" y="156" font-size="84" fill="#62efd0">{delta}</text>
<text x="717" y="156" font-size="72">{value}<tspan fill="#7792aa"> {"·" if passed != len(rows) else "/"} </tspan>{total}</text>
</g>
<g font-size="21" text-anchor="middle" fill="#c9d8e8">
<text x="260" y="196">{title}</text><text x="712" y="196">{result}</text>
</g>
<rect x="238" y="267" width="{costs[-1]*scale:g}" height="27" rx="5" fill="url(#saved)"/>
'''
    for i, (name, cost) in enumerate(zip(names, costs)):
        y = 267 + 70*i
        color = "#62efd0" if i == 0 else "#819ab7"
        chart += f'''<text x="40" y="{y+22}" font-weight="bold" font-size="25">{name}</text>
<rect x="238" y="{y}" width="{scale*cost:.2f}" height="27" rx="5" fill="{color}"/>
<text x="920" y="{y+23}" font-weight="bold" font-size="29" text-anchor="end" fill="{color if not i else '#f3f8ff'}">${cost:.2f}</text>
'''
    chart += f'''<text x="40" y="437" fill="#a8bdd4" font-size="20">{foot}</text>
<text x="920" y="437" text-anchor="end" font-size="20" fill="#a8bdd4">{label}</text>
</g></svg>
'''
    (dest / ("rapid3-astra.ja.svg" if ja else "rapid3-astra.svg")).write_text(chart)
