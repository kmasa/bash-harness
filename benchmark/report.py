"""Render the published sample or a local pi-harness-eval CSV, offline."""
import csv
import json
import sys
from decimal import Decimal
from html import escape
from pathlib import Path
from statistics import median

source = Path(sys.argv[1])
batch = source.is_dir()
if batch:
    rows = []
    for done in sorted(source.glob("*/*/*/done")):
        run = done.parent
        status = done.read_text().strip()
        if status not in ("passed", "failed"):
            continue
        model, attempt, name = run.relative_to(source).parts
        setup, task = name.split("-task_", 1)
        costs = []
        with (run / "events").open() as events:
            for event in map(json.loads, events):
                if event["type"] == "message_end" and event["message"]["role"] == "assistant":
                    costs.append(event["message"]["usage"]["cost"]["total"])
        rows.append(dict(model=model, task="task_" + task, setup=setup, pass_num=attempt,
                         status=status, duration_sec=(run / "seconds").read_text().strip(),
                         turns=len(costs), cost_usd=str(sum(costs))))
    for row in rows:
        row["version"] = "現行版"
        if row["setup"] == "toolcall":
            row["setup"] = "bash-harness"
    selected = {(r["model"], r["task"], r["setup"]) for r in rows}
    with Path(__file__).with_name("published.csv").open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if (row["model"], row["task"], row["setup"]) in selected:
                rows.append(dict(row, version="掲載版"))
else:
    with source.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
if not rows:
    sys.exit(f"No runs in {source}")

published = source.name == "published.csv"
labels = {"stock-pi": "stock-pi", "bash-harness": "BH / JSON", "freeform": "BH / Freeform"}
tasks = {"task_01_bugfix": "Bug fix", "task_02_refactor": "Refactoring",
         "task_03_compaction_recall": "Compaction recall"}
metrics = [("duration_sec", "Time · s"), ("turns", "Turns"), ("cost_usd", "Cost · USD")]
for row in rows:
    if row.get("cost_input_usd") and row.get("cost_output_usd"):
        row["cost_usd"] = Decimal(row["cost_input_usd"]) + Decimal(row["cost_output_usd"])
    if row.get("input_tokens") and row.get("output_tokens"):
        row["tokens"] = int(row["input_tokens"]) + int(row["output_tokens"])
if not published:
    metrics.append(("tokens", "Input + output"))
metrics = [(key, name) for key, name in metrics if any(r.get(key) not in ("", None) for r in rows)]


def number(key, value):
    if value is None:
        return "—"
    if key == "cost_usd":
        return f"${value:.6f}"
    return f"{value:,f}".rstrip("0").rstrip(".") if "." in str(value) else f"{value:,}"


def bar(key, value, maximum):
    width = 100 * value / maximum if maximum and value is not None else 0
    return f'<td><b>{number(key, value)}</b><i style="width:{width:.2f}%"></i></td>'


def group(field, subset):
    groups = {}
    for row in subset:
        groups.setdefault(row[field], []).append(row)
    return groups


def render_model(model, sample):
    data = group("setup", sample)
    setups = sorted(data, key=lambda s: list(labels).index(s) if s in labels else 3)
    if batch:
        data = {(setup, version): runs for setup in setups
                for version, runs in group("version", data[setup]).items()}
        setups = sorted(data, key=lambda pair: (list(labels).index(pair[0]), pair[1] == "現行版"))
    medians = {}
    columns = []
    for key, _ in metrics:
        values = []
        for setup in setups:
            series = [Decimal(r[key]) for r in data[setup] if r.get(key) not in ("", None)]
            values.append(median(series) if series else None)
        medians[key] = values
        maximum = max((v for v in values if v is not None), default=0)
        if not batch:
            columns.append([bar(key, v, maximum) for v in values])
    if batch:
        height = 90 + 46 * len(setups)
        svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 {height}" font-family="sans-serif" font-size="19" fill="#f0f6fc">',
               '<rect width="100%" height="100%" rx="16" fill="#101c2b"/>',
               f'<text x="26" y="38" font-weight="bold">{escape(model)} · {escape(tasks.get(task, task))} · Median</text>']
        for x, label in [(574, "Time"), (680, "Turns"), (830, "Est. USD"), (930, "Pass")]:
            svg.append(f'<text x="{x}" y="72" text-anchor="end" fill="#b0bed0">{label}</text>')
        for i, (setup, version) in enumerate(setups):
            y = 108 + 46 * i
            color = "#b0bed0" if version == "掲載版" else "#5eead4"
            seconds = medians["duration_sec"][i]
            width = 196 * seconds / (max(medians["duration_sec"]) or 1)
            runs = data[setup, version]
            passed = sum(r["status"] == "passed" for r in runs)
            svg.append(f'<g fill="{color}"><text x="26" y="{y}">{escape(labels.get(setup, setup))}</text>'
                       f'<text x="190" y="{y}">{version}</text>'
                       f'<rect x="272" y="{y-15}" width="{width:.1f}" height="16" rx="4"/>'
                       f'<text x="574" y="{y}" text-anchor="end">{seconds}s</text>'
                       f'<text x="680" y="{y}" text-anchor="end">{medians["turns"][i]}</text>'
                       f'<text x="830" y="{y}" text-anchor="end">${medians["cost_usd"][i]:.6f}</text>'
                       f'<text x="930" y="{y}" text-anchor="end">{passed}/{len(runs)}</text></g>')
        chart = "\n".join(svg + ["</svg>"])
        (source / f"{model}-{task}.svg").write_text(chart)
        return f'<article>{chart}</article>'
    body = ""
    for i, setup in enumerate(setups):
        runs = data[setup]
        passed = sum(r["status"] == "passed" for r in runs)
        cells = "".join(col[i] for col in columns)
        body += (f'<tr class="{escape(setup)}"><th>{escape(labels.get(setup, setup))}</th>'
                 f'{cells}<td>{passed} / {len(runs)}</td></tr>')
    heads = "".join(f"<th>{title}</th>" for _, title in metrics)
    return (f'<article><h3>{escape(model)}</h3><div><table><thead><tr><th>Setup</th>{heads}'
            f'<th>Passed</th></tr></thead><tbody>{body}</tbody></table></div></article>')


sections = ""
for task, sample in sorted(group("task", rows).items()):
    sections += f'<h2>{escape(tasks.get(task, task))}</h2>'
    for model, runs in group("model", sample).items():
        sections += render_model(model, runs)

fields = ["model", "task", "setup", "pass_num", "status"] + [k for k, _ in metrics]
if batch:
    fields.insert(0, "version")
header = "".join(f"<th>{name}</th>" for name in fields)
detail = "".join("<tr>" + "".join(f"<td>{escape(str(r.get(k, '')))}</td>" for k in fields)
                 + "</tr>" for r in rows)
title = "Published benchmark" if published else "Local benchmark"
report = Path("out") / ("published.html" if published else "report.html")
if batch:
    title = f"README 掲載版 vs 現行版 · {escape(source.name)}"
    report = source / "report.html"
report.write_text(f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · bash-harness</title>
<style>
*{{box-sizing:border-box}}body{{margin:0 auto;padding:36px 4vw 80px;max-width:1100px;background:#f3f6fa;color:#192841;font:15px/1.5 system-ui,sans-serif}}
header{{background:#11233c;color:white;border-radius:16px;padding:28px}}header b{{color:#6de6c7;letter-spacing:2px}}h1{{margin:8px 0;font-size:clamp(25px,4vw,40px)}}p{{color:#53647a}}h2{{margin:32px 0 12px}}
article,details{{background:white;border:1px solid #d9e2ee;border-radius:14px;margin:12px 0;padding:18px}}h3{{margin:0 0 8px;overflow-wrap:anywhere}}
div{{overflow:auto}}table{{width:100%;border-collapse:collapse;white-space:nowrap;font-variant-numeric:tabular-nums;--color:#8797ac}}
td,th{{padding:9px 12px;text-align:right;border-top:1px solid #eef1f6}}th:first-child{{text-align:left}}thead{{font-size:13px;color:#52657e}}
td:has(i){{min-width:120px;width:23%}}i{{display:block;margin-top:4px;height:6px;border-radius:5px;background:var(--color)}}
.bash-harness{{--color:#4773db}}.freeform{{--color:#009978}}summary{{cursor:pointer;font-weight:bold}}details div{{max-height:60vh;font-size:13px}}
</style>
<header><b>BASH-HARNESS / PI</b><h1>{title}</h1>{len(rows)} runs · {len(group('model', rows))} model(s) · {len(group('task', rows))} task(s)</header>
<p>Median per setup, including unsuccessful runs. Bars share a scale within each model and task.
Missing measurements are excluded, not counted as zero.</p>
{sections}
<details><summary>Individual runs ({len(rows)})</summary><div><table><thead><tr>{header}</tr></thead>
<tbody>{detail}</tbody></table></div></details></html>""", encoding="utf-8")
print(report.resolve())
