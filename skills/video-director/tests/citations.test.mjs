import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {filterPublicCitations, isPublicCitation, citationData} from '../scripts/_facts.mjs';
import {buildLayout} from '../scripts/_refs.mjs';

test('public citation rules: external authoritative sources, local/user/private excluded', () => {
  const sources = [
    {id: 'local-lab', type: 'other', provenance: 'independent'},
    {id: 'local-header', type: 'source-code', provenance: 'official'},
    {id: 'official-doc', type: 'official-doc', provenance: 'official', url: 'https://example.org/docs/a'},
    {id: 'official-local-url', type: 'official-doc', provenance: 'official', url: 'http://127.0.0.1/doc'},
    {id: 'official-book', type: 'official-doc', provenance: 'official'},
    {id: 'std-formal', type: 'standard', provenance: 'official', publicationStatus: 'formal'},
    {id: 'std-local-url', type: 'standard', provenance: 'official', publicationStatus: 'formal', url: 'http://localhost/x'},
    {id: 'std-draft', type: 'standard', provenance: 'official', publicationStatus: 'draft'},
    {id: 'paper', type: 'paper', provenance: 'independent', url: 'https://doi.org/10.1/x'},
    {id: 'other-ext', type: 'other', provenance: 'secondary', url: 'https://en.cppreference.com/w/c'},
    {id: 'other-localhost', type: 'other', provenance: 'secondary', url: 'http://localhost/x'},
    {id: 'other-private', type: 'other', provenance: 'secondary', url: 'http://10.0.2.2/x'},
    {id: 'secondary-code', type: 'source-code', provenance: 'secondary', url: 'https://github.com/x/y'},
    {id: 'official-code', type: 'source-code', provenance: 'official', url: 'https://github.com/o/r'},
    {id: 'user-provided', type: 'official-doc', provenance: 'user-provided', url: 'https://example.org/x'},
    {id: 'dup1', type: 'official-doc', provenance: 'official', url: 'https://example.org/docs/b/', usedBy: ['c1']},
    {id: 'dup2', type: 'official-doc', provenance: 'official', url: 'https://example.org/docs/b#frag', usedBy: ['c2']},
  ];
  const ledger = {sources};
  const data = {
    // Raw `facts cite` output does not carry publicationStatus; it is joined
    // from the ledger before filtering (see citationData test below).
    sources: sources.map(({usedBy, publicationStatus, ...s}) => ({...s, usedBy: usedBy || []})),
    environments: [{id: 'env', summary: 'local gcc'}],
  };
  const out = filterPublicCitations(data, ledger);
  assert.deepEqual(out.sources.map((s) => s.id), ['official-doc', 'official-book', 'std-formal', 'paper', 'other-ext', 'official-code', 'dup1']);
  assert.deepEqual(out.environments, []);
  assert.deepEqual(out.sources.find((s) => s.id === 'dup1').usedBy, ['c1', 'c2']);
  assert.equal(isPublicCitation({type: 'standard', provenance: 'official', publicationStatus: 'draft'}), false);
  assert.equal(isPublicCitation({type: 'official-doc', provenance: 'user-provided'}), false);
  assert.equal(isPublicCitation({type: 'source-code', provenance: 'official', url: 'file:///c:/x.h'}), false);
});

test('citationData filters local lab/header/environment from a self-contained fixture', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-citations-filter-'));
  fs.mkdirSync(path.join(project, '.dsh'), {recursive: true});
  const sources = [
    {id: 'gcc-cpp-overview', type: 'official-doc', provenance: 'official', title: 'GCC docs', locator: 'Overview', url: 'https://gcc.gnu.org/onlinedocs/cpp/Overview.html'},
    {id: 'cppreference-preprocessor', type: 'other', provenance: 'secondary', title: 'cppreference', locator: 'preprocessor', url: 'https://en.cppreference.com/w/c/preprocessor'},
    {id: 'lab-run', type: 'other', provenance: 'independent', title: 'Lab run', locator: 'lab/logs/x.txt'},
    {id: 'header-stdio', type: 'source-code', provenance: 'official', title: 'stdio.h', locator: 'local header'},
  ];
  const claims = sources.map((s, i) => ({id: `c${i + 1}`, status: 'supported', statement: `claim ${i + 1}`, sources: [s.id]}));
  fs.writeFileSync(path.join(project, '.dsh/facts.json'), JSON.stringify({schema: 1, task: 'fixture', claims, sources, environments: [{id: 'env', label: 'gcc', tool: 'gcc', version: '13', target: 'x', abi: 'x', os: 'linux', arch: 'x', network: 'off', dependencies: 'none'}]}, null, 2), 'utf8');
  fs.writeFileSync(path.join(project, '.dsh/video-facts.json'), JSON.stringify({schema: 1, narration: 'src/data/narration.json', coverage: [{cue: 'n01', segments: claims.map((c, i) => ({text: `seg${i}`, kind: 'fact', claims: [c.id]}))}], review: null}, null, 2), 'utf8');
  const {data} = citationData(project);
  assert.ok(data.sources.length > 0);
  assert.equal(data.environments.length, 0);
  const ids = data.sources.map((s) => s.id);
  assert.ok(ids.includes('gcc-cpp-overview'));
  assert.ok(ids.includes('cppreference-preprocessor'));
  assert.ok(!ids.includes('lab-run'));
  assert.ok(!ids.includes('header-stdio'));
  const urls = data.sources.map((s) => s.url).filter(Boolean);
  assert.equal(new Set(urls).size, urls.length, 'URLs must be deduplicated');
});

test('citationData enriches ledger fields before filtering (publicationStatus, URLs)', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-citations-'));
  fs.mkdirSync(path.join(project, '.dsh'), {recursive: true});
  const sources = [
    {id: 's-std-formal', type: 'standard', provenance: 'official', publicationStatus: 'formal', title: 'C Standard', locator: 'ISO/IEC 9899:2024'},
    {id: 's-std-draft', type: 'standard', provenance: 'official', publicationStatus: 'draft', title: 'Draft', locator: 'n3096'},
    {id: 's-doc', type: 'official-doc', provenance: 'official', title: 'GCC docs', locator: 'Overview', url: 'https://gcc.gnu.org/onlinedocs/cpp/Overview.html'},
    {id: 's-doc-local', type: 'official-doc', provenance: 'official', title: 'Local doc', locator: 'x', url: 'http://127.0.0.1/x'},
    {id: 's-paper', type: 'paper', provenance: 'independent', title: 'A Paper', locator: 'Venue 2020', author: 'A', year: '2020'},
    {id: 's-other', type: 'other', provenance: 'secondary', title: 'cppreference', locator: 'preprocessor', url: 'https://en.cppreference.com/w/c/preprocessor'},
    {id: 's-local', type: 'other', provenance: 'independent', title: 'Lab run', locator: 'lab/logs/x.txt'},
    {id: 's-user', type: 'official-doc', provenance: 'user-provided', title: 'Private', locator: 'private', url: 'https://example.org/x'},
  ];
  const claims = sources.map((s, i) => ({id: `c${i + 1}`, status: 'supported', statement: `claim ${i + 1}`, sources: [s.id]}));
  const ledger = {
    schema: 1,
    task: 'fixture',
    claims,
    sources,
    environments: [],
    video: {
      narration: 'src/data/narration.json',
      coverage: [{
        cue: 'n01',
        segments: claims.map((c, i) => ({text: `seg${i}`, kind: 'fact', claims: [c.id]})),
      }],
    },
  };
  fs.writeFileSync(path.join(project, '.dsh/facts.json'), JSON.stringify({schema: 1, task: 'fixture', claims, sources, environments: []}, null, 2), 'utf8');
  fs.writeFileSync(path.join(project, '.dsh/video-facts.json'), JSON.stringify({schema: 1, narration: 'src/data/narration.json', coverage: ledger.video.coverage, review: null}, null, 2), 'utf8');
  const {data} = citationData(project);
  const ids = data.sources.map((s) => s.id);
  assert.deepEqual(ids, ['s-std-formal', 's-doc', 's-paper', 's-other']);
  assert.equal(data.sources.find((s) => s.id === 's-std-formal').publicationStatus, 'formal');
  assert.deepEqual(data.environments, []);
});

test('references layout: 19 external sources need 5 pages and 15s', () => {
  const data = {
    sources: Array.from({length: 19}, (_, i) => ({
      id: `s${i + 1}`,
      type: 'official-doc',
      provenance: 'official',
      citation: `External source ${i + 1}`,
      locator: `Section ${i + 1}`,
      url: `https://example.org/${i + 1}`,
      usedBy: [],
    })),
    environments: [],
  };
  assert.throws(() => buildLayout(data, '引用资料', 8), /need at least 15s/);
  const layout = buildLayout(data, '引用资料', 15);
  assert.equal(layout.pages.length, 5);
  assert.equal(layout.requiredSeconds, 15);
});
