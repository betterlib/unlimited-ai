import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/models.js', () => ({
  models: vi.fn(async () => ['gpt-4', 'gpt-4-turbo', 'gemini-1.5-flash']),
}));

import { models } from '../src/models.js';
import { searchModels } from '../src/search.js';

describe('searchModels', () => {
  it('returns the closest model ID', async () => {
    expect(await searchModels('gpt-4')).toEqual(['gpt-4']);
    expect(await searchModels('gemini flash')).toEqual(['gemini-1.5-flash']);
  });

  it('returns every model ID tied for the closest', async () => {
    vi.mocked(models).mockResolvedValueOnce(['gpt-4a', 'gpt-4b', 'gemini-1.5-flash']);
    expect(await searchModels('gpt-4')).toEqual(['gpt-4a', 'gpt-4b']);
  });

  it('returns an empty array when no models are available', async () => {
    vi.mocked(models).mockResolvedValueOnce([]);
    expect(await searchModels('gpt-4')).toEqual([]);
  });

  it('throws TypeError for non-string word', async () => {
    await expect(searchModels(123 as never)).rejects.toThrow(TypeError);
  });
});
