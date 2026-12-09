#!/usr/bin/env node
/**
 * Builds the "absolute index" for NCERT chapters: every numbered section, subsection and named point
 * becomes a curation unit with a scope (what a reel must cover, key terms, formulas, search queries)
 * written by Gemini from that section's NCERT text, in its own words. The NCERT text itself is NOT
 * stored in the repo; only the scope is.
 *
 * Input: sections JSON [{chapter, ref, title, text}] (text sliced from the official NCERT PDFs).
 * Output: replaces those chapters inside the curriculum file, keeping the other chapters untouched.
 *
 * Usage:
 *   node scripts/youtube-curator/build-index.mjs --sections <sections.json> \
 *        --curriculum data/youtube/curriculum/ncert-12-physics.json --env ../../../conceptly-studio/.env
 */
import fs from 'node:fs';
import path from 'node:path';

const CHAPTER_META = {
  1: { id: 'ch01-electric-charges-fields', title: 'Electric Charges and Fields' },
  2: { id: 'ch02-electrostatic-potential-capacitance', title: 'Electrostatic Potential and Capacitance' },
  3: { id: 'ch03-current-electricity', title: 'Current Electricity' },
};

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function loadEnvFile(file) {
  if (!file || !fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
  }
}

/** URL-safe slug, cut at a word boundary (max ~60 chars). */
const slug = (s) => {
  const full = s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (full.length <= 60) return full;
  return full.slice(0, 61).replace(/-[^-]*$/, '');
};

function unitId(ref, title) {
  return `${ref.replace(/[.#]/g, '-')}-${slug(title)}`;
}

function parentRef(ref) {
  if (ref.includes('#')) return ref.split('#')[0];
  const parts = ref.split('.');
  return parts.length > 2 ? parts.slice(0, -1).join('.') : null;
}

function kindOf(ref) {
  if (ref.includes('#')) return 'point';
  return ref.split('.').length > 2 ? 'subsection' : 'section';
}

async function gemini(prompt) {
  const model = process.env.CURATOR_MODEL || 'gemini-3.5-flash';
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(j.error || j).slice(0, 200));
      return JSON.parse((j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(''));
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
  }
}

async function scopeFor(unit, chapterTitle, childTitles) {
  const prompt = `You are indexing the NCERT Class 12 Physics textbook (Part I), chapter "${chapterTitle}".
Below is the textbook text of section ${unit.ref} "${unit.title}"${childTitles.length ? ` (its subsections, indexed separately, are: ${childTitles.join('; ')})` : ''}.

Write the scope a 30-90 second explainer reel must have to teach EXACTLY this section, in your own words (do not copy sentences from the text):
- summary: 1-2 sentences, what this section teaches
- mustCover: 2-6 specific ideas, results or definitions from THIS section (not from neighbouring sections)
- keyTerms: important terms introduced here
- formulas: key equations in plain text (empty if none)
- misconceptions: 1-3 common student mistakes on this exact idea
- searchQueries: 3 English YouTube search queries a student would type to find a short on exactly this concept (no "class 12", no "NCERT"; concept words only)
- containerOnly: true only if the section text is just a lead-in to its subsections with no teachable content of its own

Return ONLY JSON: {"summary":"","mustCover":[],"keyTerms":[],"formulas":[],"misconceptions":[],"searchQueries":[],"containerOnly":false}

SECTION TEXT:
${unit.text.slice(0, 6000)}`;
  const s = await gemini(prompt);
  return {
    summary: String(s.summary || ''),
    mustCover: (s.mustCover || []).map(String).slice(0, 6),
    keyTerms: (s.keyTerms || []).map(String).slice(0, 10),
    formulas: (s.formulas || []).map(String).slice(0, 6),
    misconceptions: (s.misconceptions || []).map(String).slice(0, 3),
    searchQueries: (s.searchQueries || []).map(String).slice(0, 3),
    containerOnly: Boolean(s.containerOnly),
  };
}

async function main() {
  loadEnvFile(arg('--env'));
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
  const sections = JSON.parse(fs.readFileSync(path.resolve(arg('--sections')), 'utf8'));
  const curriculumPath = path.resolve(arg('--curriculum'));
  const curriculum = JSON.parse(fs.readFileSync(curriculumPath, 'utf8'));

  const missing = sections.filter((s) => !s.text);
  if (missing.length) throw new Error(`Sections without text: ${missing.map((s) => s.ref).join(', ')}`);

  const units = sections.map((s) => ({ ...s, id: unitId(s.ref, s.title), parentRef: parentRef(s.ref), kind: kindOf(s.ref) }));
  const queue = [...units];
  let done = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (queue.length) {
        const u = queue.shift();
        const children = units.filter((c) => c.parentRef === u.ref).map((c) => `${c.ref} ${c.title}`);
        u.scope = await scopeFor(u, CHAPTER_META[u.chapter].title, children);
        console.log(`[${++done}/${units.length}] ${u.ref} ${u.title}${u.scope.containerOnly ? ' (container)' : ''}`);
      }
    })
  );

  const indexed = Object.entries(CHAPTER_META)
    .filter(([n]) => units.some((u) => u.chapter === Number(n)))
    .map(([n, meta]) => ({
      id: meta.id,
      number: Number(n),
      title: meta.title,
      indexLevel: 'absolute',
      topics: units
        .filter((u) => u.chapter === Number(n))
        .map((u) => ({ id: u.id, ncertRef: u.ref, kind: u.kind, parentRef: u.parentRef, title: u.title, scope: u.scope })),
    }));

  const replaced = new Set(indexed.map((c) => c.number));
  curriculum.chapters = [...indexed, ...curriculum.chapters.filter((c) => !replaced.has(c.number))].sort((a, b) => a.number - b.number);
  curriculum.index = {
    source: 'NCERT Class 12 Physics Part I, rationalised edition (ncert.nic.in leph101-leph103)',
    absoluteChapters: [...replaced],
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(curriculumPath, JSON.stringify(curriculum, null, 2) + '\n');
  console.log(`Indexed ${units.length} units across chapters ${[...replaced].join(', ')} -> ${path.relative(process.cwd(), curriculumPath)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
