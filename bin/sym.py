"""Python declaration ranges for bh sym and bh view. Never import the target."""
import ast
import json
import re
import sys
import tokenize


def declarations(node, scope=''):
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            name = scope + child.name
            start = min([child.lineno] + [d.lineno for d in child.decorator_list])
            yield start, child.end_lineno, name, child
            yield from declarations(child, name + '.')
        else:
            yield from declarations(child, scope)


def enclosing(items, hits):
    found = {}
    for line in hits:
        for item in reversed(items):
            if item[0] <= line <= item[1]:
                found.setdefault(item, []).append(line)
                break
    return found


mode, pattern = sys.argv[1:]
if sys.version_info < (3, 8):
    if mode in ('index', 'view', 'keyword'):
        sys.exit(0)
    sys.exit('bh sym py requires Python 3.8+')
if mode.startswith(('sym', 'grep', 'keyword')):
    try:
        regex = re.compile(pattern)
    except re.error as error:
        sys.exit(f'bh sym py: {error}')
for path, hits in json.load(sys.stdin).items():
    try:
        with tokenize.open(path) as source:
            text = source.read()
        items = list(declarations(ast.parse(text)))
    except (SyntaxError, UnicodeError, ValueError, OSError):
        continue
    if mode == 'index':
        print(json.dumps({node.lineno: end for _, end, _, node in items}))
        continue
    lines = text.splitlines()
    if mode.startswith('grep'):
        hits = [i for i, line in enumerate(lines, 1) if regex.search(line)]
    if mode == 'keyword':
        owned = enclosing(items, hits)
        for item in items:
            start, end, name, node = item
            named = bool(pattern and regex.search(node.name))
            if named or item in owned:
                print(json.dumps([path, start, end, name, named, owned.get(item, [])]))
        continue
    if hits is not None:
        owned = enclosing(items, hits)
        items = [item for item in items if item in owned]
    else:
        items = [item for item in items if regex.search(item[3].name)]
    if mode != 'view' and items:
        print(f'== {path} ==')
    printed = 0
    for start, end, name, node in items:
        if mode == 'view':
            print(json.dumps([start, end, name, node.lineno]))
            continue
        print(f'{name} ({start}-{end})')
        if mode != 'view' and not mode.endswith('-list'):
            for i in range(max(printed + 1, start), end + 1):
                print(f'{i}: {lines[i-1]}')
            printed = max(printed, end)
