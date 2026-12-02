/**
 * Retrieval evaluation runner for evals/retrieval.json (12 questions, 6 per company).
 * Runs deterministically with the test embedder in CI and exits non-zero if
 * found-in-top-3 or abstention accuracy drops below 100%.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const DIMS = 1024;
const THRESHOLD = Number(process.env.EVAL_THRESHOLD ?? "0.25");

function fnv1a(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function embed(text) {
  const vec = new Float64Array(DIMS);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9%\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = normalized.split(" ").filter((t) => t.length >= 2);
  for (const token of tokens) {
    vec[fnv1a(`w:${token}`) % DIMS] += 2.0;
    if (token.length >= 5) vec[fnv1a(`s:${token.slice(0, 5)}`) % DIMS] += 1.5;
    for (let i = 0; i <= token.length - 3; i++) {
      vec[fnv1a(`g:${token.slice(i, i + 3)}`) % DIMS] += 0.5;
    }
  }
  let norm = 0;
  for (let i = 0; i < DIMS; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(vec, (v) => v / norm);
}

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

const policies = JSON.parse(
  fs.readFileSync(path.join(rootDir, "policies", "sample-policies.json"), "utf8"),
);
const questions = JSON.parse(
  fs.readFileSync(path.join(rootDir, "evals", "retrieval.json"), "utf8"),
);

// Build in-memory tenant-scoped passage index
const index = new Map();
for (const [orgId, docs] of Object.entries(policies)) {
  const passages = [];
  for (const doc of docs) {
    doc.rules.forEach((content, i) => {
      passages.push({
        orgId,
        documentId: doc.documentId,
        line: i + 1,
        content,
        embedding: embed(content),
      });
    });
  }
  index.set(orgId, passages);
}

let answerableTotal = 0;
let answerableHits = 0;
let abstainTotal = 0;
let abstainHits = 0;

for (const q of questions) {
  const qVec = embed(q.question);
  const passages = index.get(q.orgId) ?? [];
  const ranked = passages
    .map((p) => ({ ...p, similarity: cosine(qVec, p.embedding) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3)
    .filter((p) => p.similarity >= THRESHOLD);

  if (q.expected === "abstain") {
    abstainTotal++;
    const ok = ranked.length === 0;
    if (ok) abstainHits++;
    console.log(`${ok ? "PASS" : "FAIL"} [${q.id}] abstain (matches=${ranked.length})`);
  } else {
    answerableTotal++;
    const hit = ranked.some(
      (p) =>
        p.documentId === q.expected.documentId && p.line === q.expected.line,
    );
    if (hit) answerableHits++;
    console.log(
      `${hit ? "PASS" : "FAIL"} [${q.id}] expected ${q.expected.documentId}:${q.expected.line}, top=${ranked[0] ? `${ranked[0].documentId}:${ranked[0].line} (${ranked[0].similarity.toFixed(3)})` : "none"}`,
    );
  }
}

console.log(
  `\nSummary (threshold=${THRESHOLD}): found-in-top-3 = ${answerableHits}/${answerableTotal}, abstentions = ${abstainHits}/${abstainTotal}`,
);

if (answerableHits < answerableTotal || abstainHits < abstainTotal) {
  process.exit(1);
}
