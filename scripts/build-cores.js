#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// GITHUB_TOKEN=... node scripts/build-cores.js [out=docs/cores.json]

import { writeFile } from 'node:fs/promises';

const INVENTORY = 'https://openfpga-library.github.io/analogue-pocket/api/v2/cores.json';
const OUT = process.argv[2] || new URL('../docs/cores.json', import.meta.url);
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'openfpga-cores',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

async function fetchJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function repoFacts(owner, name) {
  try {
    const r = await fetchJson(`https://api.github.com/repos/${owner}/${name}`, { headers });
    return {
      description: r.description || '',
      stars: r.stargazers_count ?? 0,
      archived: Boolean(r.archived),
      pushed_at: r.pushed_at || null,
      open_issues: r.open_issues_count ?? 0,
      license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : null,
    };
  } catch (e) {
    console.warn(`  ${owner}/${name}: ${e.message}`);
    return null;
  }
}

const { data: cores } = await fetchJson(INVENTORY);
console.log(`${cores.length} cores from the inventory`);

const repos = new Map();   // "owner/name" lowercased -> facts (one call per repo)
for (const core of cores) {
  const { owner, name, platform } = core.repository || {};
  if (platform !== 'github' || !owner || !name) continue;
  const key = `${owner}/${name}`.toLowerCase();
  if (repos.has(key)) continue;
  repos.set(key, await repoFacts(owner, name));
}
console.log(`${repos.size} repositories read from GitHub`);

const data = cores.map((core) => {
  const { owner, name } = core.repository || {};
  return { ...core, github: repos.get(`${owner}/${name}`.toLowerCase()) ?? null };
});

await writeFile(OUT, JSON.stringify({ fetched_at: new Date().toISOString(), data }, null, 1) + '\n');
console.log(`wrote ${OUT}`);
