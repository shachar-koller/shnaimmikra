// Adds Rashi to the parsha files in public/chumash, leaving their Torah and Targum as they are.
// Run by hand with `npm run build:rashi`; neither the app build nor the tests need the network.
import { readFile, writeFile } from 'node:fs/promises';
import { TEXT_VERSION } from '../src/chumash-text.js';
import { parseRashiComments, refsInRange } from './chumash-source.mjs';

const DIRECTORY = new URL(`../public/chumash/v${TEXT_VERSION}/`, import.meta.url);
const TITLE = "Pentateuch with Rashi's commentary by M. Rosenbaum and A.M. Silbermann";
const YEARS = ', 1929-1934';
// Sefaria files the same edition of Bamidbar under a longer name.
const titleOf = book => book === 'Numbers' ? `${TITLE} -- corrected vocalization` : `${TITLE}${YEARS}`;
// Comments Sefaria's copy of that edition is missing, though two other editions have them.
// They come from a plain public-domain text, so these have no nikud. Each is [ref, slot in that text].
const FILL = 'On Your Way';
const GAPS = {
  Exodus: [['1:7', 0], ['4:9', 0], ['8:28', 0], ['19:10', 1], ['20:6', 0]],
  Leviticus: [['10:15', 0], ['22:4', 0], ['22:4', 1]],
};

async function edition(book, title) {
  const url = `https://www.sefaria.org/api/v3/texts/${encodeURIComponent(`Rashi on ${book}`)}?version=${encodeURIComponent(`hebrew|${title}`)}`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} for ${url}`);
      const found = (await response.json()).versions?.[0];
      if (found?.versionTitle !== title) throw new Error(`${title} is missing for ${book}`);
      // A licensing change must be read by a person before it is shipped.
      if (found.license !== 'Public Domain') throw new Error(`${title} is now licensed ${found.license}`);
      return found;
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}

/** Every pasuk's comments. A blank slot that isn't a known gap stops the build. */
function commentsOf(book, source, fill) {
  const slots = new Map();
  source.text.forEach((chapter, c) => chapter.forEach((verse, v) => {
    if (verse?.length) slots.set(`${c + 1}:${v + 1}`, [...verse]);
  }));
  for (const [ref, slot] of GAPS[book] || []) {
    const [c, v] = ref.split(':').map(Number);
    const text = fill.text[c - 1]?.[v - 1]?.[slot];
    if (!text?.trim()) throw new Error(`${book} ${ref}: nothing to fill the gap with`);
    const verse = slots.get(ref) || [''];
    const blank = verse.findIndex(comment => !comment.trim());
    if (blank === -1) throw new Error(`${book} ${ref}: this gap has been filled at the source`);
    verse[blank] = text;
    slots.set(ref, verse);
  }
  return new Map([...slots].map(([ref, verse]) => {
    if (verse.some(comment => !comment.trim())) throw new Error(`${book} ${ref}: a comment is blank`);
    return [ref, verse.flatMap(parseRashiComments)];
  }));
}

const readJson = async name => JSON.parse(await readFile(new URL(name, DIRECTORY), 'utf8'));
const manifest = await readJson('manifest.json');
const parshiyos = await Promise.all(manifest.parshiyos.map(async ({ file }) => ({ file, data: await readJson(file) })));
const report = { pesukim: 0, withRashi: 0, comments: 0, differingEditions: [] };
let source;
for (const book of new Set(parshiyos.map(({ data }) => data.book))) {
  const [main, fill] = await Promise.all([edition(book, titleOf(book)), edition(book, FILL)]);
  source ??= { main, fill };
  const comments = commentsOf(book, main, fill), used = new Set();
  for (const { data } of parshiyos.filter(({ data }) => data.book === book)) {
    const counts = Object.assign([], Object.fromEntries(Object.entries(data.verseCounts).map(([chapter, count]) => [chapter - 1, count])));
    const refs = data.aliyot.flatMap(range => refsInRange(range, counts));
    data.rashi = refs.filter(ref => comments.has(ref)).map(ref => [ref, comments.get(ref)]);
    data.format = 2;
    data.rashi.forEach(([ref]) => used.add(ref));
    report.pesukim += refs.length;
    report.withRashi += data.rashi.length;
    report.comments += data.rashi.reduce((sum, [, list]) => sum + list.length, 0);
    for (const ref of refs) {
      const [c, v] = ref.split(':').map(Number);
      if (Boolean(fill.text[c - 1]?.[v - 1]?.length) !== comments.has(ref)) report.differingEditions.push(`${book} ${ref}`);
    }
  }
  if (used.size !== comments.size) throw new Error(`${book}: Rashi on a pasuk that no parsha has`);
}
manifest.format = 2;
manifest.version = TEXT_VERSION;
manifest.sources.rashi = { title: `${TITLE}${YEARS}`, license: source.main.license, source: source.main.versionSource, retrieved: new Date().toISOString().slice(0, 10) };
manifest.sources.rashiGaps = { title: FILL, license: source.fill.license, source: source.fill.versionSource, comments: Object.values(GAPS).flat().length };
// Written only after every book has passed, so a failed run leaves the shipped text alone.
for (const { file, data } of parshiyos) await writeFile(new URL(file, DIRECTORY), `${JSON.stringify(data)}\n`);
await writeFile(new URL('manifest.json', DIRECTORY), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
