import { describe, expect, it } from "vitest";
import pgvectorMigration from "../db/migrations/0007_pgvector_policies.sql?raw";
import samplePolicies from "../policies/sample-policies.json";
import evalQuestions from "../evals/retrieval.json";
import {
  EMBEDDING_DIMENSIONS,
  assertEmbeddingDimensions,
  cosineSimilarity,
  deterministicTestEmbed,
  embedTexts,
  splitPolicyIntoRules,
} from "../src/embeddings.js";
import { searchSalesPolicy } from "../src/retrieval.js";

describe("Step 08: pgvector Semantic Search, Citations, Abstention & Tenant Isolation", () => {
  it("enables pgvector, HNSW index, and Forced RLS on policy_documents and policy_passages", () => {
    expect(pgvectorMigration).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(pgvectorMigration).toContain("embedding vector(1024)");
    expect(pgvectorMigration).toContain("USING hnsw (embedding vector_cosine_ops)");
    expect(pgvectorMigration).toContain("ALTER TABLE public.policy_documents FORCE  ROW LEVEL SECURITY");
    expect(pgvectorMigration).toContain("ALTER TABLE public.policy_passages  FORCE  ROW LEVEL SECURITY");
    expect(pgvectorMigration).toContain("REVOKE TRUNCATE ON public.policy_documents, public.policy_passages");
  });

  it("enforces exact 1,024-dim vectors and splits policy text into numbered rules", async () => {
    const [vec] = await embedTexts(["discount policy"], { useTestEmbedder: true });
    expect(vec?.length).toBe(EMBEDDING_DIMENSIONS);
    expect(() => assertEmbeddingDimensions([0.1, 0.2])).toThrow(/1024/);

    const rules = splitPolicyIntoRules("Rule 1: Max 10%.\n\nRule 2: Net 30.\n");
    expect(rules).toEqual([
      { line: 1, content: "Rule 1: Max 10%." },
      { line: 2, content: "Rule 2: Net 30." },
    ]);
  });

  it("isolates passages by tenant and runs all 12 evals/retrieval.json questions with 100% accuracy", async () => {
    // Build tenant-scoped in-memory passage store
    const store: Array<{
      org_id: string;
      document_id: string;
      title: string;
      line: number;
      content: string;
      embedding: number[];
    }> = [];

    for (const [orgId, docs] of Object.entries(samplePolicies)) {
      for (const doc of docs) {
        doc.rules.forEach((content, idx) => {
          store.push({
            org_id: orgId,
            document_id: doc.documentId,
            title: doc.title,
            line: idx + 1,
            content,
            embedding: deterministicTestEmbed(content),
          });
        });
      }
    }

    const mockQuery = async <T = Record<string, unknown>>(
      _sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const orgId = String(params[0]);
      const vecStr = String(params[1]);
      const qVec = JSON.parse(vecStr) as number[];
      return store
        .filter((row) => row.org_id === orgId)
        .map((row) => ({
          document_id: row.document_id,
          title: row.title,
          line: row.line,
          content: row.content,
          similarity: Number(cosineSimilarity(qVec, row.embedding).toFixed(4)),
        }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 3) as T[];
    };

    // Cross-tenant isolation check: org_demo query must NEVER return org_enterprise_demo's 20% rule
    const demoDiscount = await searchSalesPolicy(
      mockQuery,
      "org_demo",
      "What is the maximum discount a sales rep can approve?",
      { useTestEmbedder: true },
      0.25,
    );
    expect(demoDiscount.abstained).toBe(false);
    expect(demoDiscount.passages[0]?.content).toContain("10%");
    expect(demoDiscount.passages.some((p) => p.content.includes("20%"))).toBe(false);

    // Run full 12-question retrieval benchmark
    for (const q of evalQuestions) {
      const res = await searchSalesPolicy(
        mockQuery,
        q.orgId,
        q.question,
        { useTestEmbedder: true },
        0.25,
      );
      if (typeof q.expected === "string") {
        expect(res.abstained, `Question ${q.id} should abstain`).toBe(true);
        expect(res.passages).toEqual([]);
      } else {
        const expected = q.expected;
        expect(res.abstained, `Question ${q.id} should not abstain`).toBe(false);
        expect(
          res.passages.some(
            (p) =>
              p.documentId === expected.documentId && p.line === expected.line,
          ),
          `Question ${q.id} should cite ${expected.documentId}:${expected.line}`,
        ).toBe(true);
      }
    }
  });
});
