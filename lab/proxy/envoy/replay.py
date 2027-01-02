# /// script
# dependencies = ["xds-protos==1.86.1"]
# ///
"""Join streamed Tap records to Envoy's access log after shutdown."""
import json
from pathlib import Path
import sys

from envoy.data.tap.v3.wrapper_pb2 import TraceWrapper
from google.protobuf.internal.decoder import _DecodeVarint32


def recover(path):
    data = path.read_bytes()
    bodies = {'request': bytearray(), 'response': bytearray()}
    pos = 0
    while pos < len(data):
        length, pos = _DecodeVarint32(data, pos)
        segment = TraceWrapper.FromString(data[pos:pos+length]).http_streamed_trace_segment
        pos += length
        for header in segment.request_headers.headers:
            if header.key == 'x-request-id':
                bodies['id'] = header.value or header.raw_value.decode()
        for side in ('request', 'response'):
            part = getattr(segment, side + '_body_chunk')
            if part.truncated:
                raise ValueError(f'{path}: truncated {side}')
            bodies[side].extend(part.as_bytes)
    if pos != len(data) or 'id' not in bodies:
        raise ValueError(f'{path}: invalid trace')
    return bodies


def replay(root):
    access = [json.loads(line) for line in (root/'access.jsonl').read_text().splitlines()]
    by_id = {row['id']: row for row in access}
    if not access or len(by_id) != len(access):
        raise ValueError('missing or duplicate access IDs')
    for path in root.glob('trace_*.pb_length_delimited'):
        data = recover(path)
        row = by_id.pop(data['id'])
        for side in ('request', 'response'):
            if len(data[side]) != row[side+'Bytes']:
                raise ValueError(f'{path}: incomplete {side}')
        row.update(trace=path.name, firstDeltaMs=row.get('textMs'), usage=None, outcome=None)
        if 'timeline' in row:
            chunks = json.loads(row['timeline'])
            if not chunks or chunks[-1][1] != len(data['response']):
                raise ValueError('incomplete chunk timeline')
            row['bodyMs'] = chunks[0][0]
            row['timeline'] = chunks
        if row['status'] == 200:
            req = json.loads(data['request'])
            row.update(model=req['model'], effort=req.get('reasoning', {}).get('effort'))
            offset = 0
            for line in data['response'].splitlines(keepends=True):
                offset += len(line)
                if line.startswith(b'data:') and line[5:].strip() != b'[DONE]':
                    event = json.loads(line[5:])
                    if ('timeline' in row and row['firstDeltaMs'] is None and
                            event.get('type') == 'response.output_text.delta' and event.get('delta')):
                        end = offset + (2 if line.endswith(b'\r\n') else 1)
                        row['firstDeltaMs'] = next(ms for ms, size in chunks if size >= end)
                    response = event.get('response') or {}
                    row['usage'] = response.get('usage') or row['usage']
                    row['outcome'] = response.get('status', row['outcome'])
        yield row, data
    if by_id:
        raise ValueError(f'{len(by_id)} missing traces')


if __name__ == '__main__':
    root = Path(sys.argv[1])
    rows = []
    bench = (root.parent/'expected.request').exists()
    if bench:
        expected = {s: (root.parent/('expected.'+s)).read_bytes() for s in ('request','response')}
    for row, data in replay(root):
        if bench:
            for side, body in expected.items():
                assert data[side] == body
        rows.append(row)
    if bench:
        raw = root.parent/'node/raw'
        for side, body in expected.items():
            files = list(raw.glob('*.'+side))
            assert len(files) == len(rows) == 641 and all(p.read_bytes() == body for p in files)
    for row in sorted(rows, key=lambda r: r['start']):
        print(json.dumps(row))
