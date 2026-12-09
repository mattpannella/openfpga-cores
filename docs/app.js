// SPDX-License-Identifier: MIT
import { scoreCore } from './lib/score.js';
import { activity, facets, filterCores, sortCores, author, platformName, category, CATEGORIES } from './lib/catalog.js';

// ?votes=local targets `wrangler dev`; ?votes=<url> any other instance.
const override = new URLSearchParams(location.search).get('votes');
export const VOTES = override === 'local' ? 'http://localhost:8787' : override || 'https://openfpga-cores.mattpannella.workers.dev';
const INVENTORY = 'https://openfpga-library.github.io/analogue-pocket';

const $ = (id) => document.getElementById(id);
const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// http(s) only, so core data can't slip in a javascript: link.
const isWeb = (u) => /^https?:\/\//i.test(String(u || ''));
const dateText = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

const state = { cores: [], questions: [], votes: {}, scores: {}, mine: {}, messages: new Map(), voting: Boolean(VOTES), popularity: {} };

async function getJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function sendVote(coreId, question, choice) {
  const response = await fetch(`${VOTES}/ratings`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ core_id: coreId, question, choice }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `the vote service answered ${response.status}`);
}

function warn(text) {
  const el = $('alert');
  el.textContent = text;
  el.classList.toggle('d-none', !text);
}

async function load() {
  try {
    state.cores = (await getJson('cores.json')).data;
  } catch (e) {
    try {
      state.cores = (await getJson(`${INVENTORY}/api/v2/cores.json`)).data;
    } catch (e2) {
      warn(`Couldn't load the core list: ${e2.message}`);
      return;
    }
  }
  const popularity = VOTES ? getJson(`${VOTES}/usage/cores`).then((r) => r.data, () => ({})) : Promise.resolve({});
  if (state.voting) {
    try {
      const [questions, votes] = await Promise.all([
        getJson(`${VOTES}/ratings/questions`), getJson(`${VOTES}/ratings`, { cache: 'no-cache' }),
      ]);
      state.questions = questions.data;
      state.votes = votes.data;
      state.mine = (await getJson(`${VOTES}/ratings/mine`, { cache: 'no-store' }).catch(() => ({ data: {} }))).data;
    } catch (e) {
      state.voting = false;
      warn(`Voting is unavailable right now (${e.message}). Showing the core list only.`);
    }
  }
  state.popularity = await popularity;
  rescoreAll();
  fillControls();
  render();
}

function rescoreAll() {
  state.scores = {};
  for (const [coreId, entry] of Object.entries(state.votes)) state.scores[coreId] = scoreCore(state.questions, entry.tally, entry.n);
}

function fillControls() {
  const f = facets(state.cores);
  const options = (list) => list.map((v) => `<option value="${escape(v)}">${escape(v)}</option>`).join('');
  $('platform').insertAdjacentHTML('beforeend', options(f.platforms));
  $('author').insertAdjacentHTML('beforeend', options(f.authors));
  $('categories').innerHTML = CATEGORIES.filter((c) => f.categories.includes(c)).map((c) => {
    const id = 'cat-' + c.toLowerCase().replace(/\W+/g, '-');
    return `<input id="${id}" type="checkbox" class="btn-check" name="category" value="${escape(c)}" autocomplete="off"><label class="btn btn-outline-secondary" for="${id}">${escape(c)}</label>`;
  }).join('');
  const paths = { questions: 'ratings/questions', votes: 'ratings', scores: 'ratings/scores', popularity: 'usage/cores', games: 'usage/games' };
  for (const [code, path] of Object.entries(paths)) $(`api-${code}`).textContent = `${VOTES || '(vote service not configured)'}/${path}`;
}

function filters() {
  return {
    q: $('search').value,
    categories: [...document.querySelectorAll('input[name=category]:checked')].map((i) => i.value),
    platform: $('platform').value, author: $('author').value,
    voted: $('flag-voted').checked, archived: $('flag-archived').checked,
  };
}

function scoreBadge(coreId) {
  const s = state.scores[coreId];
  if (!state.voting) return '';
  if (s?.score == null) return '<span class="badge text-bg-light score-badge" title="No ratings yet">—</span>';
  return `<span class="badge text-bg-warning score-badge" title="Average of ${s.n} rating${s.n === 1 ? '' : 's'}"><i class="bi bi-star-fill"></i> ${s.score.toFixed(1)} <span class="fw-normal">(${s.n})</span></span>`;
}

function flagBadges(core) {
  const a = activity(core), out = [];
  if (a.archived) out.push('<span class="badge text-bg-dark">Archived</span>');
  else if (a.stale) out.push('<span class="badge text-bg-secondary" title="No release in over two years">Stale</span>');
  if (core.requires_license) out.push('<span class="badge text-bg-light" title="License required"><i class="bi bi-lock-fill"></i></span>');
  return out.join(' ');
}

function voteBlock(core) {
  if (!state.voting) return '';
  // Every choice is a star; stars up to the voter's choice are lit.
  const rows = state.questions.map((q) => {
    const chosen = state.mine[`${core.identifier}|${q.key}`];
    const upTo = q.choices.findIndex((c) => c.key === chosen);
    const stars = q.choices.map((c, i) => `<button type="button" class="btn star vote${i <= upTo ? ' on' : ''}" data-core="${escape(core.identifier)}" data-question="${escape(q.key)}" data-choice="${escape(c.key)}" aria-pressed="${chosen === c.key}" aria-label="${escape(c.label)}" title="${escape(c.label)}"><i class="bi bi-star-fill"></i></button>`).join('');
    return `<div class="vote-row mb-2 d-flex align-items-center gap-2"><span class="small text-body-secondary" title="${escape(q.prompt)}">${escape(q.label)}</span><div class="stars d-inline-flex" role="group" aria-label="${escape(q.prompt)}">${stars}</div></div>`;
  }).join('');
  const message = state.messages.get(core.identifier);
  return `<div class="vote-block mt-2">${rows}${message ? `<div class="small text-danger">${escape(message)}</div>` : ''}</div>`;
}

function sponsorMenu(core) {
  const s = core.sponsor || {}, items = [];
  if (s.buy_me_a_coffee) items.push(['Buy Me a Coffee', s.buy_me_a_coffee]);
  for (const u of s.github || []) items.push(['GitHub Sponsors', u]);
  if (s.ko_fi) items.push(['Ko-fi', s.ko_fi]);
  if (s.patreon) items.push(['Patreon', s.patreon]);
  for (const u of s.custom || []) items.push(['Sponsor', u]);
  const links = items.filter(([, url]) => isWeb(url));
  if (!links.length) return '';
  return `<div class="btn-group"><button class="btn btn-sm btn-outline-secondary dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label="Sponsor"><i class="bi bi-heart-fill"></i></button><ul class="dropdown-menu">${links.map(([label, url]) => `<li><a class="dropdown-item" href="${escape(url)}" target="_blank" rel="noopener">${escape(label)}</a></li>`).join('')}</ul></div>`;
}

function card(core) {
  const repo = core.repository || {}, g = core.github, a = activity(core);
  const repoUrl = repo.owner && repo.name ? `https://github.com/${repo.owner}/${repo.name}` : '#';
  const facts = [];
  if (g) {
    facts.push(`<span title="Stars"><i class="bi bi-star"></i>${g.stars}</span>`);
    if (g.pushed_at) facts.push(`<span title="Last push to the repository"><i class="bi bi-git"></i>${dateText(g.pushed_at)}</span>`);
    if (g.license) facts.push(`<span title="License"><i class="bi bi-file-earmark-text"></i>${escape(g.license)}</span>`);
  }
  const p = state.popularity[core.identifier];
  if (p) facts.push(`<span title="${Math.round(p.share * 100)}% of ${escape(platformName(core))} players last used this core (past 90 days)"><i class="bi bi-people"></i>${p.players}</span>`);
  if (a.days_since_release != null) facts.push(`<span title="Days since the latest release"><i class="bi bi-clock-history"></i>${a.days_since_release}d</span>`);
  return `<div class="col d-block"><div class="card h-100" data-card="${escape(core.identifier)}">
    <a href="${escape(repoUrl)}" target="_blank" rel="noopener"><img src="${INVENTORY}/assets/images/platforms/${escape(core.platform_id)}.png" class="card-img-top" alt="${escape(platformName(core))}" loading="lazy" onerror="this.removeAttribute('src')"></a>
    <div class="card-body">
      <h5 class="card-title d-flex justify-content-between align-items-start gap-2"><span>${escape(platformName(core))}</span>${scoreBadge(core.identifier)}</h5>
      <h6 class="card-subtitle mb-2 text-body-secondary">${escape(core.identifier)}</h6>
      ${g?.description ? `<p class="card-text small">${escape(g.description)}</p>` : ''}
      <p class="card-text"><a class="d-flex align-items-center text-muted text-decoration-none" href="https://github.com/${escape(repo.owner)}" target="_blank" rel="noopener"><img class="author-icon rounded-2 me-2" src="${INVENTORY}/assets/images/authors/${encodeURIComponent(core.identifier)}.png" alt="" loading="lazy" onerror="this.remove()"><span>${escape(author(core))}</span></a></p>
      <div class="d-flex flex-wrap gap-1 mb-2"><span class="badge bg-secondary">${escape(category(core))}</span>${flagBadges(core)}</div>
      <div class="facts text-body-secondary d-flex flex-wrap gap-3">${facts.join('')}</div>
      ${voteBlock(core)}
    </div>
    <div class="card-footer"><div class="d-flex justify-content-between align-items-center">
      <div class="btn-group">
        <a href="${escape(repoUrl)}" class="btn btn-sm btn-outline-secondary" target="_blank" rel="noopener" aria-label="GitHub"><i class="bi bi-github"></i></a>
        ${sponsorMenu(core)}
        ${isWeb(core.download_url) ? `<a href="${escape(core.download_url)}" class="btn btn-sm btn-outline-secondary" aria-label="Download"><i class="bi bi-download"></i></a>` : ''}
      </div>
      <span class="small text-body-secondary">${escape(core.version || '')}${core.release_date ? ` · ${dateText(core.release_date)}` : ''}</span>
    </div></div>
  </div></div>`;
}

function row(core) {
  const s = state.scores[core.identifier], a = activity(core);
  const repo = core.repository || {};
  return `<tr>
    <td>${escape(platformName(core))}</td>
    <td><a href="https://github.com/${escape(repo.owner)}/${escape(repo.name)}" target="_blank" rel="noopener">${escape(core.identifier)}</a></td>
    <td>${escape(author(core))}</td>
    <td class="text-end">${s?.score?.toFixed(1) ?? ''}</td>
    <td class="text-end">${s?.n || ''}</td>
    <td class="text-end">${state.popularity[core.identifier]?.players || ''}</td>
    <td class="text-end">${escape(core.version || '')} ${dateText(core.release_date)}</td>
    <td>${flagBadges(core)}${a.days_since_release != null ? `<span class="small text-body-secondary ms-1">${a.days_since_release}d</span>` : ''}</td>
  </tr>`;
}

function render() {
  const f = filters();
  const shown = sortCores(filterCores(state.cores, state.scores, f), state.scores, $('sort').value, $('sort-dir').dataset.dir, state.popularity);
  const gallery = document.querySelector('input[name=view]:checked').value === 'gallery';
  $('gallery').classList.toggle('d-none', !gallery);
  $('list').classList.toggle('d-none', gallery);
  if (gallery) $('gallery').innerHTML = shown.map(card).join('');
  else $('list').querySelector('tbody').innerHTML = shown.map(row).join('');
  const voters = Object.values(state.votes).reduce((sum, v) => sum + (v.n || 0), 0);
  $('summary').textContent = `${shown.length} of ${state.cores.length} cores` + (state.voting && voters ? ` · ${voters} rating${voters === 1 ? '' : 's'} so far` : '');
}

function rerenderCard(coreId) {
  const core = state.cores.find((c) => c.identifier === coreId);
  const el = document.querySelector(`[data-card="${CSS.escape(coreId)}"]`);
  if (core && el) el.parentElement.outerHTML = card(core);
}

async function castVote(button) {
  const { core: coreId, question, choice } = button.dataset;
  const key = `${coreId}|${question}`, previous = state.mine[key] || '';
  const next = previous === choice ? '' : choice;
  button.closest('.vote-row').querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    await sendVote(coreId, question, next);
    const entry = (state.votes[coreId] ||= { n: 0, tally: {} });
    const counts = (entry.tally[question] ||= {});
    if (previous) counts[previous] = Math.max(0, (counts[previous] || 0) - 1);
    if (next) counts[next] = (counts[next] || 0) + 1;
    const hadAny = Object.keys(state.mine).some((k) => k.startsWith(`${coreId}|`));
    if (next) state.mine[key] = next; else delete state.mine[key];
    const hasAny = Object.keys(state.mine).some((k) => k.startsWith(`${coreId}|`));
    entry.n += (hasAny ? 1 : 0) - (hadAny ? 1 : 0);
    state.scores[coreId] = scoreCore(state.questions, entry.tally, entry.n);
    state.messages.delete(coreId);
  } catch (e) {
    state.messages.set(coreId, e.message);
  }
  rerenderCard(coreId);
}

for (const id of ['search', 'platform', 'author', 'sort', 'flag-voted', 'flag-archived']) $(id).addEventListener('input', render);
$('categories').addEventListener('change', render);
document.querySelectorAll('input[name=view]').forEach((i) => i.addEventListener('change', render));
$('sort-dir').addEventListener('click', (e) => {
  const b = e.currentTarget, desc = b.dataset.dir === 'desc';
  b.dataset.dir = desc ? 'asc' : 'desc';
  b.setAttribute('aria-label', desc ? 'Ascending' : 'Descending');
  b.querySelector('i').className = desc ? 'bi bi-sort-up' : 'bi bi-sort-down';
  render();
});
$('gallery').addEventListener('click', (e) => {
  const button = e.target.closest('button.vote');
  if (button) castVote(button);
});
document.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', () => {
  const theme = b.dataset.theme;
  localStorage.setItem('theme', theme);
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.bsTheme = theme === 'auto' ? (dark ? 'dark' : 'light') : theme;
  document.querySelector('.theme-icon-active').className = `bi ${b.querySelector('i').classList[1]} theme-icon-active`;
}));

load();
