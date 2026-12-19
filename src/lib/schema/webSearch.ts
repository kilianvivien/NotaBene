import { z } from 'zod';
import { overBounds } from './bounds';

const source = z.object({
  title: z.string().trim().min(1).max(500),
  url: z
    .string()
    .max(2048)
    .url()
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
        );
      } catch {
        return false;
      }
    }),
});

export const WebEvidenceSchema = z.object({
  text: z.string().trim().min(1).max(6000),
  sources: z.array(source).min(1).max(8),
});
export type WebEvidence = z.infer<typeof WebEvidenceSchema>;

const response = z.object({
  outputs: z.array(z.object({ type: z.string(), content: z.unknown().optional() })),
});
const chunk = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  source.extend({ type: z.literal('tool_reference'), tool: z.literal('web_search') }),
]);

/** Only provider citations become links. Never infer one from generated prose. */
export function parseWebEvidence(body: string): WebEvidence | null {
  if (body.length > 512_000) return null;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (overBounds(value, { items: 512, values: 8000, depth: 16 })) return null;
  const parsed = response.safeParse(value);
  if (!parsed.success) return null;
  const sources: WebEvidence['sources'] = [];
  let text = '';
  for (const entry of parsed.data.outputs) {
    if (entry.type !== 'message.output' || !Array.isArray(entry.content)) continue;
    for (const part of entry.content) {
      const item = chunk.safeParse(part);
      if (!item.success) continue;
      const data = item.data;
      if (data.type === 'text') {
        text += data.text;
        continue;
      }
      let index = sources.findIndex((s) => s.url === data.url);
      if (index < 0 && sources.length < 8)
        index = sources.push({ title: data.title, url: data.url }) - 1;
      if (index >= 0) text += ' [' + (index + 1) + ']';
    }
    text += '\n';
  }
  if (!text.replace(/\[\d+\]/g, '').trim()) return null;
  return (
    WebEvidenceSchema.safeParse({ text: text.trim().slice(0, 6000), sources }).data ??
    null
  );
}
