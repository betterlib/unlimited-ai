import { describe, expect, it, vi } from 'vitest';
import type * as HttpModule from '../src/http.js';

const mockCompletion = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-4',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

vi.mock('../src/http.js', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpModule>()),
  http: vi.fn(async () => mockCompletion),
}));

import { generate, stream, ask } from '../src/generate.js';
import { http } from '../src/http.js';

function createSSEStream(contents: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const content of contents) {
        const chunk = JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'gpt-4',
          choices: [{ index: 0, delta: { content }, finish_reason: null }],
        });
        controller.enqueue(encoder.encode(`data: ${chunk}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

function createRawStream(text: string, onCancel?: () => void): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      if (!onCancel) controller.close();
    },
    cancel: onCancel,
  });
}

async function collectStream(body: ReadableStream<Uint8Array>): Promise<string[]> {
  vi.mocked(http).mockResolvedValueOnce(body);
  const chunks: string[] = [];
  for await (const chunk of stream('gpt-4', [{ role: 'user', content: 'hi' }])) {
    chunks.push(chunk);
  }
  return chunks;
}

describe('generate', () => {
  it('returns content string by default', async () => {
    const result = await generate('gpt-4', [{ role: 'user', content: 'hi' }]);
    expect(result).toBe('Hello!');
  });

  it('returns raw response object when raw=true', async () => {
    const result = await generate('gpt-4', [{ role: 'user', content: 'hi' }], true);
    expect(result).toHaveProperty('choices');
    expect(result).toHaveProperty('model', 'gpt-4');
  });

  it('throws TypeError for empty model', async () => {
    await expect(generate('', [{ role: 'user', content: 'hi' }])).rejects.toThrow(TypeError);
  });

  it('throws TypeError for invalid messages', async () => {
    await expect(generate('gpt-4', [{ role: 'invalid' as never, content: 'hi' }])).rejects.toThrow(
      TypeError,
    );
  });

  it('sends a POST request with the request options', async () => {
    await generate('gpt-4', [{ role: 'user', content: 'hi' }], false, {
      retry: 3,
      retryDelay: 500,
      headers: { 'x-test': '1' },
    });
    expect(vi.mocked(http)).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: 'POST',
        body: { model: 'gpt-4', messages: [{ role: 'user', content: 'hi' }] },
        retry: 3,
        retryDelay: 500,
        headers: { 'x-test': '1' },
      }),
    );
  });

  it('throws TypeError for invalid request options', async () => {
    await expect(
      generate('gpt-4', [{ role: 'user', content: 'hi' }], false, { retry: -1 }),
    ).rejects.toThrow(TypeError);
  });
});

describe('ask', () => {
  it('returns reply string', async () => {
    const result = await ask('gpt-4', 'Hello!');
    expect(result).toBe('Hello!');
  });

  it('includes system message when provided', async () => {
    await ask('gpt-4', 'Hello!', 'You are a bot.');
    expect(vi.mocked(http)).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: expect.objectContaining({
          messages: expect.arrayContaining([{ role: 'system', content: 'You are a bot.' }]),
        }),
      }),
    );
  });

  it('throws TypeError for empty model', async () => {
    await expect(ask('', 'Hello!')).rejects.toThrow(TypeError);
  });
});

describe('stream', () => {
  it('yields content chunks from SSE', async () => {
    const body = createSSEStream(['Hello', '!']);
    vi.mocked(http).mockResolvedValueOnce(body);

    const chunks: string[] = [];
    for await (const chunk of stream('gpt-4', [{ role: 'user', content: 'hi' }])) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual(['Hello', '!']);
  });

  it('throws TypeError for empty model', async () => {
    const gen = stream('', [{ role: 'user', content: 'hi' }]);
    await expect(gen.next()).rejects.toThrow(TypeError);
  });

  it('yields the last chunk when the body ends without a newline', async () => {
    const body = createRawStream('data: {"choices":[{"delta":{"content":"Hi"}}]}');
    expect(await collectStream(body)).toEqual(['Hi']);
  });

  it('accepts data fields without a space after the colon', async () => {
    const body = createRawStream(
      'data:{"choices":[{"delta":{"content":"Hi"}}]}\n\ndata:[DONE]\n\n',
    );
    expect(await collectStream(body)).toEqual(['Hi']);
  });

  it('keeps chunks containing a Unicode line separator', async () => {
    const body = createRawStream('data: {"choices":[{"delta":{"content":"a\u2028b"}}]}\n\n');
    expect(await collectStream(body)).toEqual(['a\u2028b']);
  });

  it('skips malformed chunks and chunks without content', async () => {
    const body = createRawStream(
      'data: {broken\n\ndata: null\n\ndata: {"choices":[]}\n\ndata: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
    );
    expect(await collectStream(body)).toEqual(['Hi']);
  });

  it('throws when the API sends an error in the stream', async () => {
    const body = createRawStream('data: {"error":{"message":"rate limited"}}\n\n');
    await expect(collectStream(body)).rejects.toThrow('rate limited');
  });

  it('cancels the response body when the caller stops early', async () => {
    const onCancel = vi.fn();
    vi.mocked(http).mockResolvedValueOnce(
      createRawStream('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', onCancel),
    );
    for await (const _ of stream('gpt-4', [{ role: 'user', content: 'hi' }])) break;
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
