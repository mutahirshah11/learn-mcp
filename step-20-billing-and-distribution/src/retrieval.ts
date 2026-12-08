import type { SqlQueryFn } from "./db.js";
import {
  splitPolicyIntoRules,
  toPgVectorLiteral,
  type EmbedOptions,
  embedTexts,
} from "./embeddings.js";

export const DEFAULT_POLICY_THRESHOLD = 0.45;
export const MAX_POLICY_DOCUMENT_CHARS = 20_000;
export const MAX_POLICY_RULES = 100;

export interface CitedPassage {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
}

export interface PolicySearchResult {
  abstained: boolean;
  threshold: number;
  passages: CitedPassage[];
  message: string;
}

export async function searchSalesPolicy(
  query: SqlQueryFn,
  orgId: string,
  question: string,
  embedOpts: EmbedOptions,
  threshold: number = DEFAULT_POLICY_THRESHOLD,
): Promise<PolicySearchResult> {
  const [questionVector] = await embedTexts([question], embedOpts);
  if (!questionVector) {
    throw new Error("Failed to embed search question");
  }

  const rows = await query<{
    document_id: string;
    title: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `SELECT
       pp.document_id,
       pd.title,
       pp.line::int AS line,
       pp.content,
       ROUND((1 - (pp.embedding <=> $2::vector))::numeric, 4)::float8 AS similarity
     FROM public.policy_passages pp
     JOIN public.policy_documents pd
       ON pd.org_id = pp.org_id AND pd.document_id = pp.document_id
     WHERE pp.org_id = $1
     ORDER BY pp.embedding <=> $2::vector ASC
     LIMIT 3`,
    [orgId, toPgVectorLiteral(questionVector)],
  );

  const qualifying: CitedPassage[] = rows
    .filter((r) => r.similarity >= threshold)
    .map((r) => ({
      documentId: r.document_id,
      title: r.title,
      line: r.line,
      content: r.content,
      similarity: r.similarity,
    }));

  if (qualifying.length === 0) {
    return {
      abstained: true,
      threshold,
      passages: [],
      message:
        "Abstained: No policy passage met the similarity threshold. Tell the user clearly that the company's sales policies do not cover this question and they should check with their manager.",
    };
  }

  return {
    abstained: false,
    threshold,
    passages: qualifying,
    message: `Found ${qualifying.length} matching policy passage(s). Answer strictly from these passages and cite [documentId:line] for every claim.`,
  };
}

export async function findProductsByMeaning(
  query: SqlQueryFn,
  orgId: string,
  searchQuery: string,
  embedOpts: EmbedOptions,
  limit: number = 5,
) {
  const [vec] = await embedTexts([searchQuery], embedOpts);
  if (!vec) {
    throw new Error("Failed to embed product search query");
  }

  // Hybrid-aware semantic query: exact SKU/name match boosted alongside cosine similarity
  const rows = await query<{
    product_id: string;
    sku: string;
    name: string;
    description: string;
    unit_price: number;
    similarity: number;
  }>(
    `SELECT
       p.product_id,
       p.sku,
       p.name,
       p.description,
       p.unit_price::float8 AS unit_price,
       CASE
         WHEN p.description_embedding IS NOT NULL
           THEN ROUND((1 - (p.description_embedding <=> $2::vector))::numeric, 4)::float8
         WHEN LOWER(p.sku) = LOWER($3) OR LOWER(p.name) LIKE '%' || LOWER($3) || '%'
           THEN 0.90
         ELSE 0.0
       END AS similarity
     FROM public.products p
     WHERE p.org_id = $1
       AND (
         p.description_embedding IS NOT NULL
         OR LOWER(p.sku) LIKE '%' || LOWER($3) || '%'
         OR LOWER(p.name) LIKE '%' || LOWER($3) || '%'
         OR LOWER(p.description) LIKE '%' || LOWER($3) || '%'
       )
     ORDER BY similarity DESC, p.name ASC
     LIMIT $4`,
    [orgId, toPgVectorLiteral(vec), searchQuery.trim(), limit],
  );

  return {
    query: searchQuery,
    count: rows.length,
    products: rows,
  };
}

export async function upsertPolicyDocument(
  query: SqlQueryFn,
  orgId: string,
  input: { documentId: string; title: string; content: string },
  embedOpts: EmbedOptions,
): Promise<{ documentId: string; title: string; passageCount: number }> {
  if (input.content.length > MAX_POLICY_DOCUMENT_CHARS) {
    throw new Error(
      `Policy document exceeds ${MAX_POLICY_DOCUMENT_CHARS} character limit.`,
    );
  }

  const rules = splitPolicyIntoRules(input.content);
  if (rules.length === 0) {
    throw new Error("Policy document must contain at least one non-empty rule.");
  }
  if (rules.length > MAX_POLICY_RULES) {
    throw new Error(
      `Policy document has ${rules.length} rules; maximum allowed is ${MAX_POLICY_RULES}.`,
    );
  }

  const vectors = await embedTexts(
    rules.map((r) => r.content),
    embedOpts,
  );

  await query(
    `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (org_id, document_id) DO UPDATE SET
       title = EXCLUDED.title,
       updated_at = now()`,
    [orgId, input.documentId, input.title],
  );

  await query(
    `DELETE FROM public.policy_passages
     WHERE org_id = $1 AND document_id = $2`,
    [orgId, input.documentId],
  );

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    const vec = vectors[i]!;
    await query(
      `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, input.documentId, rule.line, rule.content, toPgVectorLiteral(vec)],
    );
  }

  return {
    documentId: input.documentId,
    title: input.title,
    passageCount: rules.length,
  };
}
