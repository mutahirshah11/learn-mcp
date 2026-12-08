export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

function fnv1a(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic 1,024-dim unit-normalized test embedder for CI & unit tests (no network).
 * Hashes normalized words + stems + character 3-grams so semantically related text overlaps.
 */
export function deterministicTestEmbed(text: string): number[] {
  const vec = new Float64Array(EMBEDDING_DIMENSIONS);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9%\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const tokens = normalized.split(" ").filter((t) => t.length >= 2);
  for (const token of tokens) {
    const idx = fnv1a(`w:${token}`) % EMBEDDING_DIMENSIONS;
    vec[idx] = (vec[idx] ?? 0) + 2.0;

    // Simple prefix stem (e.g. discounts -> discou, returned -> return)
    if (token.length >= 5) {
      const stem = token.slice(0, 5);
      const sIdx = fnv1a(`s:${stem}`) % EMBEDDING_DIMENSIONS;
      vec[sIdx] = (vec[sIdx] ?? 0) + 1.5;
    }

    // Character trigrams
    for (let i = 0; i <= token.length - 3; i++) {
      const tri = token.slice(i, i + 3);
      const tIdx = fnv1a(`g:${tri}`) % EMBEDDING_DIMENSIONS;
      vec[tIdx] = (vec[tIdx] ?? 0) + 0.5;
    }
  }

  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    const v = vec[i] ?? 0;
    norm += v * v;
  }
  norm = Math.sqrt(norm) || 1;

  const out: number[] = new Array(EMBEDDING_DIMENSIONS);
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    out[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
  }
  return out;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function assertEmbeddingDimensions(vector: number[]): number[] {
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS}-dimensional embedding from ${EMBEDDING_MODEL}, got ${Array.isArray(vector) ? vector.length : typeof vector}`,
    );
  }
  return vector;
}

export function toPgVectorLiteral(vector: number[]): string {
  assertEmbeddingDimensions(vector);
  return `[${vector.join(",")}]`;
}

export interface EmbedOptions {
  ai?: {
    run(model: string, input: { text: string[] }): Promise<{ data?: number[][] }>;
  };
  useTestEmbedder?: boolean;
}

/**
 * Embed one or more texts using Workers AI @cf/baai/bge-m3 (1,024 dims),
 * or the deterministic test embedder when useTestEmbedder is enabled.
 */
export async function embedTexts(
  texts: string[],
  options: EmbedOptions = {},
): Promise<number[][]> {
  if (texts.length === 0) return [];

  if (options.useTestEmbedder || !options.ai) {
    return texts.map((t) => assertEmbeddingDimensions(deterministicTestEmbed(t)));
  }

  const response = await options.ai.run(EMBEDDING_MODEL, { text: texts });
  const vectors = response?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(
      `Workers AI ${EMBEDDING_MODEL} returned unexpected vector count (${vectors?.length ?? 0} for ${texts.length} texts)`,
    );
  }

  return vectors.map(assertEmbeddingDimensions);
}

export function splitPolicyIntoRules(
  rawText: string,
): Array<{ line: number; content: string }> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  return lines.map((content, idx) => ({
    line: idx + 1,
    content,
  }));
}
