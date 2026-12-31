"""Draw the four-model Rapid3 snapshot without running inference."""
import csv
from pathlib import Path
from statistics import median

source = Path(__file__).with_suffix('.csv')
with source.open() as f:
    rows = list(csv.DictReader(f))
seconds, = {int(r.get('agent_seconds', 300)) for r in rows}

for ja in (False, True):
    title = '標準 Pi と比べた BH の推定コスト中央値' if ja else 'Median estimated cost: BH vs. stock Pi'
    svg = [f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 478" role="img" aria-labelledby="title">
<title id="title">Rapid3 · {title}</title>
<rect width="1000" height="478" rx="22" fill="#0b192a"/>
<g font-family="Arial, Yu Gothic, Hiragino Sans, sans-serif" font-variant="tabular-nums">''']

    def text(x, y, label, size=18, color='#afc4da', anchor='start', weight=400):
        svg.append(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" text-anchor="{anchor}" font-weight="{weight}">{label}</text>')

    text(34, 43, 'RAPID3   /   cattrs', 19, '#62efd0', weight=700)
    text(965, 43, 'BH 0.7.5   ·   Pi 1.10.0   ·   medium', anchor='end')
    text(34, 88, title, 32, '#f4f8ff', weight=700)
    text(34, 137, 'モデル' if ja else 'Model')
    zero = 482
    text(zero, 137, '差額  BH − Pi ($)' if ja else 'Difference  BH − Pi ($)', anchor='middle')
    text(705, 137, 'BH  $', anchor='end')
    text(810, 137, 'Pi  $', anchor='end')
    text(911, 137, '合格  BH / Pi' if ja else 'Pass  BH / Pi', anchor='middle')
    for i, model in enumerate(dict.fromkeys(r['model'] for r in rows)):
        costs, wins = [], []
        for name in ('bash-harness', 'Stock Pi'):
            group = [r for r in rows if r['model'] == model and r['harness'] == name]
            if sorted(r['run'] for r in group) != ['1', '2', '3']:
                raise ValueError((model, name))
            costs.append(median(float(r['estimated_usd']) for r in group))
            wins.append(sum(r['tests_passed'] == r['tests_total'] for r in group))
        delta = costs[0] - costs[1]
        y = 184 + i * 66
        color = '#62efd0' if delta < 0 else '#ffb279'
        svg.append(f'<path d="M34 {y-33}H966" stroke="#243b52"/>')
        text(34, y+7, model, 20, '#f4f8ff', weight=700)
        width = abs(delta) * 44
        x = zero-width if delta < 0 else zero
        svg.append(f'<rect x="{x:.2f}" y="{y-12}" width="{width:.2f}" height="24" rx="3" fill="{color}"/>')
        label = ('−' if delta < 0 else '+') + f'${abs(delta):.4f}'
        text(x-10 if delta < 0 else x+width+10, y+7, label,
             21, color, 'end' if delta < 0 else 'start', 700)
        for j, cost in enumerate(costs):
            text(705+j*105, y+7, f'{cost:.4f}', 20, '#f4f8ff', 'end')
        text(911, y+7, f'{wins[0]}/3  ·  {wins[1]}/3', 20, '#f4f8ff' if min(wins) == 3 else '#ffb279', 'middle', 700)
    svg.append(f'<path d="M{zero} 151V415" stroke="#7992ad" stroke-width="1"/>')
    text(34, 454, f'各3回  ·  終了時または{seconds}秒時点の作業ツリーで76テストすべてに通れば合格' if ja else
         f'3 runs each  ·  Pass = all 76 tests on the working tree at completion or the {seconds}s cutoff')
    svg.append('</g></svg>')
    path = source.parents[1]/'docs'/('rapid3-models.ja.svg' if ja else 'rapid3-models.svg')
    path.write_text('\n'.join(svg)+'\n')
