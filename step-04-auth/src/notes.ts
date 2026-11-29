import { z } from "zod";

export const NOTE_CATEGORIES = [
  "call",
  "followup",
  "pricing",
  "issue",
  "general",
] as const;

export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

export const NoteSchema = z.object({
  id: z.string().min(1),
  orgId: z.string().min(1),
  userId: z.string().min(1),
  accountName: z.string().min(1).max(120),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string().datetime(),
});

export type Note = z.infer<typeof NoteSchema>;

export interface NoteScope {
  orgId: string;
  userId: string;
}

export function notePrefix(scope: NoteScope): string {
  return `org:${scope.orgId}:user:${scope.userId}:note:`;
}

export function noteKey(scope: NoteScope, id: string): string {
  return `${notePrefix(scope)}${id}`;
}

export function noteUri(id: string): string {
  return `note://${id}`;
}

export function formatNoteAsMarkdown(note: Note): string {
  return [
    `# ${note.accountName} — ${note.title}`,
    "",
    `- **ID:** ${note.id}`,
    `- **Company:** ${note.orgId}`,
    `- **Category:** ${note.category}`,
    `- **Created:** ${note.createdAt}`,
    "",
    note.body,
  ].join("\n");
}

export async function listNotes(
  kv: KVNamespace,
  scope: NoteScope,
  options: { category?: NoteCategory; accountName?: string; limit: number },
): Promise<Note[]> {
  const keys = await kv.list({ prefix: notePrefix(scope), limit: 100 });
  const rawValues = await Promise.all(
    keys.keys.map((entry) => kv.get(entry.name, "json")),
  );

  const notes: Note[] = [];
  for (const raw of rawValues) {
    const parsed = NoteSchema.safeParse(raw);
    if (!parsed.success) continue;
    const note = parsed.data;

    // Defense-in-depth: confirm stored metadata matches the caller's scope.
    if (note.orgId !== scope.orgId || note.userId !== scope.userId) continue;

    if (options.category && note.category !== options.category) continue;
    if (
      options.accountName &&
      !note.accountName
        .toLowerCase()
        .includes(options.accountName.toLowerCase())
    ) {
      continue;
    }

    notes.push(note);
  }

  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return notes.slice(0, options.limit);
}

export async function getNote(
  kv: KVNamespace,
  scope: NoteScope,
  id: string,
): Promise<Note | null> {
  const raw = await kv.get(noteKey(scope, id), "json");
  if (!raw) return null;
  const parsed = NoteSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (parsed.data.orgId !== scope.orgId || parsed.data.userId !== scope.userId) {
    return null;
  }
  return parsed.data;
}

export async function createNote(
  kv: KVNamespace,
  scope: NoteScope,
  input: {
    accountName: string;
    title: string;
    body: string;
    category: NoteCategory;
  },
): Promise<Note> {
  const id = `note_${crypto.randomUUID().slice(0, 8)}`;
  const note: Note = {
    id,
    orgId: scope.orgId,
    userId: scope.userId,
    accountName: input.accountName,
    title: input.title,
    body: input.body,
    category: input.category,
    createdAt: new Date().toISOString(),
  };

  await kv.put(noteKey(scope, id), JSON.stringify(note));
  return note;
}

export async function deleteNote(
  kv: KVNamespace,
  scope: NoteScope,
  id: string,
): Promise<Note | null> {
  const existing = await getNote(kv, scope, id);
  if (!existing) return null;
  await kv.delete(noteKey(scope, id));
  return existing;
}
