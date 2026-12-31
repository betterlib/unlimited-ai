import { config } from './config.js';
import { http, toFetchOptions } from './http.js';
import { validateMessages, validateRequestOptions } from './utils.js';
import type { CompletionResponse, Message, RequestOptions, StreamChunk } from './types.js';

export async function generate(
  model: string,
  messages: Message[],
  raw: true,
  options?: RequestOptions,
): Promise<CompletionResponse>;
export async function generate(
  model: string,
  messages: Message[],
  raw?: false,
  options?: RequestOptions,
): Promise<string>;
export async function generate(
  model: string,
  messages: Message[],
  raw = false,
  options?: RequestOptions,
): Promise<string | CompletionResponse> {
  if (typeof model !== 'string' || model.length === 0) {
    throw new TypeError('model must be a non-empty string.');
  }
  validateMessages(messages);
  validateRequestOptions(options);

  const data = await http<CompletionResponse>(config.API_URL, {
    method: 'POST',
    body: { model, messages },
    // Fails loudly on a non-JSON body (e.g. an HTML error page) instead of returning it as a string.
    parseResponse: JSON.parse,
    ...toFetchOptions(options),
  });
  return raw ? data : (data.choices[0]?.message.content ?? '');
}

type StreamData = Partial<StreamChunk> & { error?: unknown };

function parseStreamData(data: string): StreamData | null {
  try {
    return JSON.parse(data) as StreamData | null;
  } catch {
    // One malformed chunk should not discard the rest of the reply.
    return null;
  }
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  // Leaving this loop early cancels the body, which closes the connection.
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    yield* lines;
  }
  buffer += decoder.decode();
  if (buffer) yield buffer;
}

export async function* stream(
  model: string,
  messages: Message[],
  options?: RequestOptions,
): AsyncGenerator<string> {
  if (typeof model !== 'string' || model.length === 0) {
    throw new TypeError('model must be a non-empty string.');
  }
  validateMessages(messages);
  validateRequestOptions(options);

  const body = await http(config.API_URL, {
    method: 'POST',
    body: { model, messages, stream: true },
    responseType: 'stream',
    ...toFetchOptions(options),
  });
  if (!body) throw new Error('Response body is null.');

  for await (const line of readLines(body)) {
    const data = /^data: ?(.*)$/s.exec(line.trimEnd())?.[1];
    if (data === undefined) continue;
    if (data === '[DONE]') return;

    const chunk = parseStreamData(data);
    if (chunk?.error) {
      throw new Error(`The API returned an error: ${JSON.stringify(chunk.error)}`);
    }
    const content = chunk?.choices?.[0]?.delta?.content;
    if (content) yield content;
  }
}

export async function ask(
  model: string,
  prompt: string,
  system?: string,
  options?: RequestOptions,
): Promise<string> {
  const messages: Message[] = [];
  if (system !== undefined) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  return generate(model, messages, false, options);
}
