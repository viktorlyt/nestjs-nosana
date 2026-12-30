import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NosanaService } from '../src/nosana.service';
import { NosanaError } from '../src/errors';
import { ChatOptions, ChatResult, NosanaApiLike } from '../src/interfaces';
import { extractInvoice, INVOICE_SCHEMA, parseInvoice } from '../examples/invoice-extractor/src/invoice';
import { ExtractService } from '../examples/invoice-extractor/src/extract.service';

const fence = String.fromCharCode(96, 96, 96);
const receipt = {
  vendor: 'BLUE HERON CAFE',
  invoiceNumber: '7781',
  date: '2026-12-12',
  currency: 'USD',
  subtotal: null,
  tax: null,
  total: 19.25,
  lineItems: [
    { description: 'Latte', quantity: 2, unitPrice: 5.5, amount: 11 },
    { description: 'Blueberry muffin', quantity: 1, unitPrice: 3.75, amount: 3.75 },
    { description: 'Orange juice', quantity: 1, unitPrice: 4.5, amount: 4.5 },
  ],
};

function result(content: string, completionTokens = 100): ChatResult {
  return {
    content,
    model: 'qwen3.5:9b',
    usage: { promptTokens: 50, completionTokens, totalTokens: 50 + completionTokens },
    raw: {},
  };
}

function mockChat(...answers: string[]) {
  const chat = vi.fn<(id: string, opts: ChatOptions) => Promise<ChatResult>>();
  for (const a of answers) chat.mockResolvedValueOnce(result(a));
  return chat;
}

describe('invoice parsing', () => {
  it('parses JSON inside code fences after thinking blocks', () => {
    const json = JSON.stringify(receipt);
    expect(parseInvoice(json)).toEqual(receipt);
    expect(parseInvoice('<think>Let me check {the totals}.</think>\n' + fence + 'json\n' + json + '\n' + fence)).toEqual(receipt);
    expect(parseInvoice('The total is 19.25.</think>' + json)).toEqual(receipt);
    expect(parseInvoice('Here is the result: ' + json + ' Hope this helps.')).toEqual(receipt);
    expect(parseInvoice(fence + 'JSON\n' + json)).toEqual(receipt);
  });

  it('handles braces and escaped quotes inside string values', () => {
    const value = { ...receipt, vendor: 'A "quoted" {vendor} \\ shop' };
    expect(parseInvoice('Result: ' + JSON.stringify(value) + ' done').vendor).toBe(value.vendor);
  });

  it.each([
    ['', /not valid JSON/],
    ['I could not read this receipt.', /not valid JSON/],
    ['<think>' + JSON.stringify(receipt), /not valid JSON/],
    [JSON.stringify(receipt).slice(0, 80), /not valid invoice JSON|not valid JSON/],
    [JSON.stringify([receipt]), /expected one JSON object/],
    ['null', /expected one JSON object/],
    [JSON.stringify({ vendor: 'X' }), /missing field date/],
    [JSON.stringify({ ...receipt, total: 'unknown' }), /total must be a number/],
    [JSON.stringify({ ...receipt, lineItems: 'Latte' }), /lineItems must be an array/],
    [JSON.stringify({ ...receipt, currency: 'dollars' }), /currency must be/],
  ])('rejects invalid answer %#', (answer, error) => {
    expect(() => parseInvoice(answer)).toThrow(error);
  });

  it('normalizes currency and numeric strings', () => {
    const parsed = parseInvoice(JSON.stringify({ ...receipt, currency: 'usd', total: '19.25' }));
    expect(parsed.currency).toBe('USD');
    expect(parsed.total).toBe(19.25);
  });
});

describe('invoice extraction retry', () => {
  it('uses structured output, temperature 0, and no reasoning, without retrying a valid answer', async () => {
    const chat = mockChat(JSON.stringify(receipt));
    const res = await extractInvoice({ chat }, 'DEP1', 'receipt text');
    expect(res.fields).toEqual(receipt);
    expect(res.attempts).toBe(1);
    expect(res.retryReason).toBeNull();
    expect(chat).toHaveBeenCalledTimes(1);
    expect(chat.mock.calls[0][1]).toMatchObject({
      jsonSchema: INVOICE_SCHEMA,
      think: false,
      temperature: 0,
      maxTokens: 1500,
    });
  });

  it.each([
    ['{"vendor": "BLUE HERON CAFE", "lineItems": ['],
    ['{"vendor": "BLUE HERON CAFE"}'],
  ])('retries once with a corrective message after an invalid answer', async (first) => {
    const chat = mockChat(first, JSON.stringify(receipt));
    const res = await extractInvoice({ chat }, 'DEP1', 'receipt text');
    expect(res.fields).toEqual(receipt);
    expect(res.attempts).toBe(2);
    expect(res.retryReason).toMatch(/not valid/);
    expect(chat).toHaveBeenCalledTimes(2);
    const retry = chat.mock.calls[1][1];
    expect(retry.messages[1]).toEqual({ role: 'user', content: 'receipt text' });
    expect(retry.messages[2]).toEqual({ role: 'assistant', content: first });
    expect(retry.messages[3].role).toBe('user');
    expect(retry.messages[3].content).toContain('Return only one complete JSON object');
    expect(retry.jsonSchema).toEqual(INVOICE_SCHEMA);
    expect(res.usage).toEqual({ promptTokens: 100, completionTokens: 200, totalTokens: 300 });
  });

  it('fails after two invalid answers and does not try a third time', async () => {
    const chat = mockChat('', 'still not json', JSON.stringify(receipt));
    await expect(extractInvoice({ chat }, 'DEP1', 'receipt text')).rejects.toThrow('The model answer is not valid JSON');
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[1][1].messages.map((m) => m.role)).toEqual(['system', 'user', 'user']);
  });

  it('does not retry network or API errors as parsing errors', async () => {
    const chat = vi.fn().mockRejectedValue(new NosanaError('Chat request failed (HTTP 503)', 503));
    await expect(extractInvoice({ chat }, 'DEP1', 'receipt text')).rejects.toThrow('HTTP 503');
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

describe('structured extraction through the service', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function setup() {
    const api = {
      deployments: {
        get: vi.fn().mockResolvedValue({
          id: 'DEP1',
          name: 'test',
          status: 'RUNNING',
          endpoints: [{ opId: 'server', port: 11434, url: 'https://dep1.node.example', online: true }],
        }),
      },
    };
    const nosana = new NosanaService({ client: api as unknown as NosanaApiLike });
    vi.spyOn(nosana, 'detectModel').mockResolvedValue('qwen3.5:9b');
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    return { nosana, fetchMock };
  }

  const http = (data: unknown, status = 200) =>
    new Response(typeof data === 'string' ? data : JSON.stringify(data), { status });

  it('sends the schema to Ollama and retries the receipt over the OpenAI-compatible API', async () => {
    const { nosana, fetchMock } = setup();
    fetchMock
      .mockResolvedValueOnce(http({ model: 'qwen3.5:9b', message: { content: 'invalid' }, prompt_eval_count: 40, eval_count: 10 }))
      .mockResolvedValueOnce(
        http({
          model: 'qwen3.5:9b',
          choices: [{ message: { content: JSON.stringify(receipt) } }],
          usage: { prompt_tokens: 60, completion_tokens: 120, total_tokens: 180 },
        }),
      );

    const res = await new ExtractService(nosana).extract({ sample: 'sample-invoice-2', deploymentId: 'DEP1' });
    expect(res.fields).toEqual(receipt);
    expect(res.attempts).toBe(2);
    expect(res.usage).toEqual({ promptTokens: 100, completionTokens: 130, totalTokens: 230 });

    expect(fetchMock.mock.calls[0][0]).toBe('https://dep1.node.example/api/chat');
    const first = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(first).toMatchObject({
      model: 'qwen3.5:9b',
      stream: false,
      think: false,
      format: INVOICE_SCHEMA,
      options: { temperature: 0, num_predict: 1500 },
    });
    expect(first.messages[1].content).toContain('BLUE HERON CAFE');

    expect(fetchMock.mock.calls[1][0]).toBe('https://dep1.node.example/v1/chat/completions');
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second).toMatchObject({
      temperature: 0,
      reasoning_effort: 'none',
      response_format: { type: 'json_schema', json_schema: { schema: INVOICE_SCHEMA, strict: true } },
    });
  });

  it('falls back to the OpenAI-compatible API when the server has no Ollama endpoint', async () => {
    const { nosana, fetchMock } = setup();
    fetchMock
      .mockResolvedValueOnce(http('Not Found', 404))
      .mockResolvedValueOnce(http({ choices: [{ message: { content: JSON.stringify(receipt) } }] }));
    const res = await extractInvoice(nosana, 'DEP1', 'receipt text');
    expect(res.fields).toEqual(receipt);
    expect(res.attempts).toBe(1);
    expect(fetchMock.mock.calls[1][0]).toBe('https://dep1.node.example/v1/chat/completions');
  });
});
