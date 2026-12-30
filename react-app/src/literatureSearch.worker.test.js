import assert from 'node:assert/strict';
import { before, test } from 'node:test';

let response;

before(async () => {
  globalThis.self = { postMessage: (message) => { response = message; } };
  await import('./literatureSearch.worker.js');
});

function search(query) {
  const data = {
    query,
    structuredIndex: new Map([
      ['12345', { pmid: '12345', targets: [{ ccf_region: 'simplex lobule', ap_mm: -2 }] }],
      ['23456', { pmid: '23456', targets: [{ ccf_region: 'CA1', ap_mm: -1 }] }],
    ]),
    passageIndex: new Map(),
    injectionIndex: new Map(),
    literaturePapers: [],
  };
  self.onmessage({ data });
  return response;
}

test('worker returns rows limited to the requested PMID', () => {
  const { result } = search('PMID:12345');
  assert.deepEqual(result.rows.map((row) => row.pmid), ['12345']);
  assert.deepEqual(search('PMID:99999').result.rows, []);
});

test('worker returns clarification options for broad regions', () => {
  const { result } = search('cerebellum');
  assert.equal(result.broad.label, 'cerebellum');
  assert.ok(result.subs.some((region) => region.label.startsWith('SIM')));
});

test('worker reports search errors to the interface', () => {
  self.onmessage({ data: { query: 'SIM coordinates' } });
  assert.match(response.error, /forEach/);
});
