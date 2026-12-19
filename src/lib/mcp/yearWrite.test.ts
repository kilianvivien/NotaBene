// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- Node benchmark script, imported only by this test.
import { benchmark, connect } from '../../../scripts/year-mcp.mjs';

const fixture = {
  id: 'year-1',
  title: 'Algèbre linéaire — lecture 1',
  updatedAt: 'v0',
  courseId: 'year-course-1',
  sectionId: 'year-course-1-week-0',
  doc: {
    content: Array.from({ length: 50 }, () => ({
      type: 'paragraph',
      content: [{ text: 'word '.repeat(80) }],
    })),
  },
};

describe('external MCP year benchmark', () => {
  it('uses the loopback session and reads the matching SSE result', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { id: 1, result: { protocolVersion: '2025-11-25' } },
          { headers: { 'Mcp-Session-Id': 'session' } },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        new Response(
          ': ping\n\ndata: {"method":"progress"}\n\ndata: {"id":2,"result":{"content":[{"text":"true"}]}}\r\n\r\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(new Response());
    const client = await connect('test', 22600, send);
    expect(await client.tool('get_app_state', {})).toBe(true);
    await client.close();
    expect(send.mock.calls[2]).toEqual([
      'http://127.0.0.1:22600/mcp',
      expect.objectContaining({
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: 'Bearer test',
          'Mcp-Session-Id': 'session',
          'MCP-Protocol-Version': '2025-11-25',
        }),
      }),
    ]);
    expect(send.mock.calls[3]![1].method).toBe('DELETE');
  });

  it('refuses other notes, changed fixtures and the wrong lease before writing', async () => {
    for (const note of [
      { ...fixture, id: 'personal' },
      { ...fixture, doc: { content: [] } },
      fixture,
    ]) {
      const tool = vi
        .fn()
        .mockResolvedValueOnce(note)
        .mockResolvedValue({ windowOpen: true, openNoteId: null });
      await expect(benchmark(tool, 'held', 1)).rejects.toThrow();
      expect(tool.mock.calls.some(([name]) => name === 'update_note')).toBe(false);
    }
  });

  it('chains revisions through warmup, measured edits and title restoration', async () => {
    const titles: string[] = [];
    const tool = async (
      method: string,
      args: { title: string; baseUpdatedAt: string },
    ) => {
      if (method === 'read_note') return fixture;
      if (method === 'get_app_state') return { windowOpen: true, openNoteId: null };
      expect(args.baseUpdatedAt).toBe('v' + titles.length);
      titles.push(args.title);
      return { id: fixture.id, title: args.title, updatedAt: 'v' + titles.length };
    };
    await benchmark(tool, 'native', 2, async () => {});
    expect(titles).toHaveLength(8);
    expect(titles[4]).toContain('warmup');
    expect(titles[5]).toMatch(/^NB-year native 0 \d{13}\.\d{3}$/);
    expect(titles[7]).toBe(fixture.title);
  });

  it('restores from the last receipt if the window closes', async () => {
    const tool = vi
      .fn()
      .mockResolvedValueOnce(fixture)
      .mockResolvedValueOnce({ windowOpen: true, openNoteId: fixture.id })
      .mockImplementationOnce(async (_, args) => ({
        ...fixture,
        title: args.title,
        updatedAt: 'v1',
      }))
      .mockResolvedValueOnce({ windowOpen: false })
      .mockResolvedValueOnce({ ...fixture, updatedAt: 'v2' });
    await expect(benchmark(tool, 'held', 1, async () => {})).rejects.toThrow(/visible/);
    expect(tool).toHaveBeenLastCalledWith('update_note', {
      noteId: fixture.id,
      title: fixture.title,
      baseUpdatedAt: 'v1',
    });
  });
});
