https://learn-mcp-step-08.mutahirhps.workers.dev/mcp

# Step 08: Search by Meaning with pgvector — Answers That Cite or Abstain

## Summary

Added tenant-scoped semantic search directly inside Neon Postgres with **pgvector** (`vector(1024)`) and **Workers AI** (`@cf/baai/bge-m3`), under the exact same Forced Row-Level Security and tenant router as Steps 06–07:

- **Migration (`0007_pgvector_policies.sql`):** Enables `vector`, creates `policy_documents` and `policy_passages` (`org_id` in every PK/FK, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `REVOKE TRUNCATE`, HNSW cosine index), and adds `description` + `description_embedding vector(1024)` to `products`.
- **Embeddings (`src/embeddings.ts`):** Calls `@cf/baai/bge-m3` through the Worker's `AI` binding and asserts exact 1,024 dimensions on every vector. Includes a deterministic 1,024-dim test embedder for zero-network CI runs.
- **New tools:**
  - `search_sales_policy` (read-only): returns up to 3 passages with `[documentId:line]` and cosine similarity, or `abstained: true` below threshold.
  - `find_products` (read-only): semantic + SKU/name product search scoped to the caller's company.
  - `add_policy_document` (admin-only): splits a policy into one passage per rule, embeds via `AI`, and replaces the previous version in one transaction.

## Retrieval Evaluation (`evals/retrieval.json`)

- **Question set:** 12 questions (6 per company: 5 answerable + 1 off-topic `abstain`).
- **Threshold chosen:** `0.45` in production (`@cf/baai/bge-m3`), `0.25` for the deterministic CI test embedder.
- **CI results (`npm run eval:retrieval`):**
  - Found in top 3: **10 / 10 (100%)**
  - Correct abstentions: **2 / 2 (100%)**
  - Cross-tenant leak checks: **0 leaks** (Company A's 10% discount rule never returns Company B's 20% rule).

## HNSW Index & Cost Estimate

- **HNSW index (`idx_policy_passages_embedding_hnsw`):** On small tables (< 1,000 rows) Postgres' planner prefers a sequential scan (`EXPLAIN`); HNSW starts paying off above ~5,000–10,000 passages per database.
- **Storage per 1,000 passages:** `1,000 × 1,024 × 4 bytes ≈ 4.1 MB` raw vectors (~8–10 MB including HNSW index).
- **Workers AI cost (`@cf/baai/bge-m3`):** Covered well within Cloudflare Workers AI's free daily neuron allowance (10,000 neurons/day) for bootcamp & SMB scale; ~$0.012 per 1M input tokens beyond free tier.

## Milestone 2 Project Defence

- **Defence video link:** *(To be added by learner before tagging `step-08-done`)*
- **Screenshots (`claude.png`, `chatgpt.png`):** *(To be added after testing cited answer + abstention in Claude and ChatGPT)*

## Reflection
- **What I learned:** Storing 1,024-dimensional `bge-m3` embeddings directly in Neon `pgvector` under the same Forced RLS guarantees semantic search never leaks another company's policies.
- **What was hard and how I got past it:** Tuning similarity thresholds so policy queries either cite an exact passage or honestly abstain instead of hallucinating; building a 12-question retrieval eval set locked in 100% accuracy.
- **What I will learn next on my own:** Rendering interactive React widgets directly inside Claude and ChatGPT with MCP Apps in Step 09.
