// translate-locales.mjs — draft the missing locale strings with DeepL.
//
// Upstream manages translations through Localazy, whose own machine translation
// needs an Autopilot plan the project does not have. A DeepL Pro key can do the
// same work from here, but only as a FIRST DRAFT: this prints candidates to
// review and paste into Localazy, it does not write the locale files. Localazy
// stays the source of truth, because publish.yml downloads from it before
// publishing.
//
// Two things measured against the real API on 2026-10-26, which is why this is a
// script and not a loop over fetch:
//
//   1. Sending "%s post" gets back "Message %s" (fr) and "%s-Beitrag" (de) --
//      DeepL treats %s as an opaque token, reorders it, and cannot inflect
//      around a number it does not see. Substituting a real number first and
//      restoring %s after fixes it, and fixes agreement in the hard cases:
//      "1 wpis"/"5 wpisów" (pl), "1 Beitrag, der"/"Beiträge, die" (de).
//   2. {{{mustache}}} tokens survive untouched inside a sentence, but NOT when
//      they are the whole string: "{{{title}}}: {{{summary}}}" came back as
//      "{{{título}}}: {{{resumen}}}" (es) and "{{{शीर्षक}}}: {{{सारांश}}}" (hi),
//      because the brace contents are then the only word-like thing to
//      translate. So every string is sent with its placeholders wrapped in a
//      tag DeepL is told to ignore. Typographic quotes are deliberately NOT
//      protected -- « » for fr, „ ” for pl, ”  ” for sv are correct per
//      language, so the check below ignores them.
//
// Terminology is NOT enforced with a DeepL glossary: these strings are reviewed
// by a human in Localazy anyway, and glossaries are unavailable for Hindi and
// Serbian. Instead the term each language already uses for "post" is printed as
// a hint, so a stray synonym is obvious while pasting (DeepL offers "wpis" where
// the Polish files have settled on "post").
//
//   DEEPL_AUTH_KEY=… node translate-locales.mjs <locales-dir>
//
// e.g. node translate-locales.mjs ../indiekit-origin/packages/endpoint-posts/locales

import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const dir = process.argv[2];
const selfTest = dir === "--self-test";
if (!selfTest && (!dir || !existsSync(path.join(dir ?? "", "en.json")))) {
  console.error("usage: node translate-locales.mjs <locales-dir>  (must contain en.json)");
  console.error("       node translate-locales.mjs --self-test");
  process.exit(1);
}

const key = process.env.DEEPL_AUTH_KEY?.trim();
if (!key && !selfTest) {
  console.error("DEEPL_AUTH_KEY is not set in this shell.");
  console.error("It lives below .bashrc's non-interactive guard, so run via: bash -ic '…'");
  process.exit(1);
}
// Free keys end ":fx" and must use the free host.
const host = key?.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";

// Locale file name -> DeepL target code. Only the codes that differ need an
// entry; the rest are passed through uppercased.
const TARGET = { "zh-Hans-CN": "ZH-HANS", "pt-BR": "PT-BR", "es-419": "ES-419" };

const flatten = (object, prefix = "") =>
  Object.entries(object).flatMap(([k, v]) =>
    typeof v === "string" ? [[prefix + k, v]] : flatten(v, `${prefix}${k}.`),
  );

// Hide the mustache tokens behind a tag DeepL is told not to translate. Only
// these need it: plural forms have already had their %s replaced by a number,
// and no other string contains one.
const protect = (s) => s.replaceAll(/\{\{\{?\w+\}?\}\}/g, (m) => `<x>${m}</x>`);
const restore = (s) => s.replaceAll(/<\s*x\s*>(.*?)<\s*\/\s*x\s*>/g, "$1");

const translate = async (texts, target) => {
  const response = await fetch(`${host}/v2/translate`, {
    method: "POST",
    headers: { Authorization: `DeepL-Auth-Key ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      text: texts.map(protect),
      source_lang: "EN",
      target_lang: target,
      tag_handling: "xml",
      ignore_tags: ["x"],
    }),
  });
  if (!response.ok) {
    throw new Error(`DeepL ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  return (await response.json()).translations.map((t) => restore(t.text));
};

// Which writing system a language's existing strings use, so a reply in the
// wrong one stands out: sr.json is romanised, but DeepL answers in Cyrillic.
const scriptOf = (strings) => {
  const text = strings.join(" ");
  const counts = {
    Cyrillic: (text.match(/\p{Script=Cyrillic}/gu) ?? []).length,
    Latin: (text.match(/\p{Script=Latin}/gu) ?? []).length,
    Devanagari: (text.match(/\p{Script=Devanagari}/gu) ?? []).length,
    Han: (text.match(/\p{Script=Han}/gu) ?? []).length,
  };
  const [name, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 20 ? name : undefined;
};

// A leaf named `one` or `other` is an i18n plural form. Give DeepL a concrete
// number so it can inflect, then put %s back.
const sampleFor = (leaf) => (leaf === "one" ? "1" : "5");
const isPlural = (key) => /\.(one|other)$/.test(key);

const mustache = (s) => (s.match(/\{\{\{?\w+\}?\}\}/g) ?? []).sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Checks for the parts that do not need DeepL: the tag round-trip, and the
// writing-system detector. Run after changing either.
//   node translate-locales.mjs --self-test
if (selfTest) {
  const { strict: assert } = await import("node:assert");

  // Placeholders get wrapped, and survive unwrapping unchanged.
  assert.equal(protect("{{{title}}}: {{{summary}}}"), "<x>{{{title}}}</x>: <x>{{{summary}}}</x>");
  assert.equal(restore(protect("{{{title}}}: {{{summary}}}")), "{{{title}}}: {{{summary}}}");
  assert.equal(restore(protect("%s post matching “{{{query}}}”")), "%s post matching “{{{query}}}”");

  // DeepL may re-space or re-order the tags; unwrapping must still work.
  assert.equal(restore("<x>{{{summary}}}</x> : < x >{{{title}}}< / x >"), "{{{summary}}} : {{{title}}}");

  // A string with no placeholder is untouched.
  assert.equal(protect("Filter posts"), "Filter posts");

  // Writing system: the real sr.json case, romanised file vs Cyrillic reply.
  assert.equal(scriptOf(["Novi post", "Obriši post", "Filtriraj postove", "Tip objave"]), "Latin");
  assert.equal(scriptOf(["Нема објава које одговарају претрази"]), "Cyrillic");
  // Too little text to judge, so it declines rather than guessing.
  assert.equal(scriptOf(["Sök"]), undefined);
  assert.equal(scriptOf([]), undefined);

  // Plural forms are recognised, and only they get a number.
  assert.ok(isPlural("posts.posts.count.one"));
  assert.ok(isPlural("posts.posts.countMatching.other"));
  assert.ok(!isPlural("posts.posts.postType"));
  assert.equal(sampleFor("one"), "1");
  assert.equal(sampleFor("other"), "5");

  // Placeholder comparison ignores quote style but not a translated token.
  assert.ok(same(mustache("No posts matching «{{{query}}}»"), mustache("No posts matching “{{{query}}}”")));
  assert.ok(!same(mustache("{{{título}}}: {{{resumen}}}"), mustache("{{{title}}}: {{{summary}}}")));

  console.log("self-test: all assertions passed");
  process.exit(0);
}

const en = Object.fromEntries(flatten(JSON.parse(readFileSync(path.join(dir, "en.json"), "utf8"))));

let failures = 0;

for (const file of readdirSync(dir).sort()) {
  if (!file.endsWith(".json") || file === "en.json") continue;
  const lang = file.replace(/\.json$/, "");
  const current = Object.fromEntries(
    flatten(JSON.parse(readFileSync(path.join(dir, file), "utf8"))),
  );
  const missing = Object.keys(en).filter((k) => !(k in current));
  if (missing.length === 0) continue;

  const target = TARGET[lang] ?? lang.toUpperCase();

  // Prepare one request for the whole language: plural forms get a number.
  const prepared = missing.map((k) =>
    isPlural(k) ? en[k].replaceAll("%s", sampleFor(k.split(".").at(-1))) : en[k],
  );

  let out;
  try {
    out = await translate(prepared, target);
  } catch (error) {
    console.log(`\n### ${file} (${target})\n  REQUEST FAILED: ${error.message}`);
    failures++;
    continue;
  }

  // What this language already calls a "post", so a synonym stands out.
  const term = Object.entries(current)
    .filter(([k]) => /^posts\.(create|delete)\.action$/.test(k))
    .map(([, v]) => v)
    .join(" / ");

  console.log(`\n### ${file} (DeepL ${target})${term ? `   existing term: ${term}` : ""}`);

  const want = scriptOf(Object.values(current));
  const got = scriptOf(out);
  if (want && got && want !== got) {
    console.log(`  <-- CHECK: this file is written in ${want}, DeepL replied in ${got}`);
    failures++;
  }

  for (const [index, k] of missing.entries()) {
    let text = out[index];
    let note = "";

    if (isPlural(k)) {
      const sample = sampleFor(k.split(".").at(-1));
      const hits = text.split(sample).length - 1;
      if (hits === 1) {
        text = text.replace(sample, "%s");
      } else {
        note = `  <-- CHECK: expected "${sample}" exactly once, found ${hits}`;
        failures++;
      }
    }

    if (!same(mustache(text), mustache(en[k]))) {
      note = `  <-- CHECK: placeholders differ from English (${mustache(en[k]).join(" ")})`;
      failures++;
    }

    console.log(`  ${k.padEnd(24)} ${text}${note}`);
    console.log(`  ${"".padEnd(24)} en: ${en[k]}`);
  }
}

console.log(
  failures
    ? `\n${failures} string(s) need a look before pasting into Localazy.`
    : "\nAll strings passed the placeholder checks. Review the wording, then paste into Localazy.",
);
process.exit(failures ? 1 : 0);
