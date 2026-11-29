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
  accountName: z.string().min(1).max(120),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string().datetime(),
});

export type Note = z.infer<typeof NoteSchema>;

const NOTE_KEY_PREFIX = "note:";

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

export function noteUri(id: string): string {
  return `note://${id}`;
}

export function formatNoteAsMarkdown(note: Note): string {
  return [
    `# ${note.accountName} — ${note.title}`,
    "",
    `- **ID:** ${note.id}`,
    `- **Category:** ${note.category}`,
    `- **Created:** ${note.createdAt}`,
    "",
    note.body,
  ].join("\n");
}

export async function listNotes(
  kv: KVNamespace,
  options: { category?: NoteCategory; accountName?: string; limit: number },
): Promise<Note[]> {
  const keys = await kv.list({ prefix: NOTE_KEY_PREFIX, limit: 100 });
  const rawValues = await Promise.all(
    keys.keys.map((entry) => kv.get(entry.name, "json")),
  );

  const notes: Note[] = [];
  for (const raw of rawValues) {
    const parsed = NoteSchema.safeParse(raw);
    if (!parsed.success) continue;
    const note = parsed.data;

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
  id: string,
): Promise<Note | null> {
  const raw = await kv.get(noteKey(id), "json");
  if (!raw) return null;
  const parsed = NoteSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function createNote(
  kv: KVNamespace,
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
    accountName: input.accountName,
    title: input.title,
    body: input.body,
    category: input.category,
    createdAt: new Date().toISOString(),
  };

  await kv.put(noteKey(id), JSON.stringify(note));
  return note;
}

export async function deleteNote(
  kv: KVNamespace,
  id: string,
): Promise<Note | null> {
  const existing = await getNote(kv, id);
  if (!existing) return null;
  await kv.delete(noteKey(id));
  return existing;
}
