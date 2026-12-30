import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NosanaService, extractJson } from '../src/nosana.service';
import { NosanaConfigError, NosanaError } from '../src/errors';
import { NosanaApiLike } from '../src/interfaces';

type MockApi = {
  credits: { balance: ReturnType<typeof vi.fn> };
  markets: { list: ReturnType<typeof vi.fn> };
  templates: { get: ReturnType<typeof vi.fn> };
  deployments: { create: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn> };
};

function mockApi(): MockApi {
  return {
    credits: { balance: vi.fn() },
    markets: { list: vi.fn() },
    templates: { get: vi.fn() },
    deployments: { create: vi.fn(), get: vi.fn(), list: vi.fn() },
  };
}

function service(api: MockApi) {
  return new NosanaService({ client: api as unknown as NosanaApiLike });
}

const markets = [
  {
    address: 'M3090',
    name: 'NVIDIA 3090',
    slug: 'nvidia-3090',
    type: 'PREMIUM',
    usd_reward_per_hour: 0.1745,
    metadata: [{ key: 'vram', value: '24GB' }],
  },
  {
    address: 'M3060',
    name: 'NVIDIA 3060',
    slug: 'nvidia-3060',
    type: 'PREMIUM',
    usd_reward_per_hour: 0.0436,
    metadata: [{ key: 'vram', value: '8GB' }],
  },
  {
    address: 'MRES',
    name: '(Reserved)',
    type: 'PREMIUM',
    usd_reward_per_hour: 0.1,
    metadata: [{ key: 'vram', value: '999GB' }],
  },
  {
    address: 'M3080',
    name: 'NVIDIA 3080',
    slug: 'nvidia-3080',
    type: 'PREMIUM',
    usd_reward_per_hour: 0.0873,
    metadata: [{ key: 'vram', value: '10GB' }],
  },
  { address: 'MCOM', name: 'NVIDIA 3080 Community', type: 'COMMUNITY', metadata: [] },
];

const template = {
  id: 'qwen-9b',
  vram_requirement: 9216,
  jobDefinition: {
    version: '0.1',
    type: 'container',
    ops: [],
    global: { variables: { MODEL: 'qwen3.5:9b' } },
  },
};

function deployment(over: Record<string, unknown> = {}) {
  return {
    id: 'DEP1',
    name: 'test',
    status: 'RUNNING',
    market: 'M3080',
    endpoints: [{ opId: 'server', port: 11434, url: 'https://dep1.node.example', online: true }],
    created_at: new Date('2026-12-30T14:00:00Z'),
    updated_at: new Date('2026-12-30T14:01:00Z'),
    start: vi.fn(),
    stop: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

describe('NosanaService', () => {
  const realFetch = global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('lists GPU markets with prices and VRAM, cheapest first', async () => {
    const api = mockApi();
    api.markets.list.mockResolvedValue(markets);
    const list = await service(api).listMarkets();
    expect(list.map((m) => m.address)).toEqual(['M3060', 'M3080', 'MRES', 'M3090', 'MCOM']);
    expect(list[0]).toMatchObject({ name: 'NVIDIA 3060', usdPerHour: 0.0436, vram: '8GB', vramGb: 8 });
    expect(list[4].usdPerHour).toBeNull();
  });

  it('finds the cheapest premium market with enough VRAM and skips reserved markets', async () => {
    const api = mockApi();
    api.markets.list.mockResolvedValue(markets);
    const svc = service(api);
    expect((await svc.findCheapestMarket(9))?.address).toBe('M3080');
    expect((await svc.findCheapestMarket(8))?.address).toBe('M3060');
    expect(await svc.findCheapestMarket(100)).toBeNull();
  });

  it('reads the credit balance and computes available credits', async () => {
    const api = mockApi();
    api.credits.balance.mockResolvedValue({ assignedCredits: 10, reservedCredits: 2.5, settledCredits: 1.25 });
    await expect(service(api).getCreditBalance()).resolves.toEqual({
      assignedCredits: 10,
      reservedCredits: 2.5,
      settledCredits: 1.25,
      availableCredits: 6.25,
    });
  });

  it('wraps API errors', async () => {
    const api = mockApi();
    api.credits.balance.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
    await expect(service(api).getCreditBalance()).rejects.toThrow(/HTTP 401.*Unauthorized/);
  });

  it('fails clearly when no API key is set', async () => {
    const old = process.env.NOSANA_API_KEY;
    delete process.env.NOSANA_API_KEY;
    try {
      await expect(new NosanaService({}).getCreditBalance()).rejects.toBeInstanceOf(NosanaConfigError);
    } finally {
      if (old !== undefined) process.env.NOSANA_API_KEY = old;
    }
  });

  it('creates a deployment from a template on the cheapest suitable market', async () => {
    const api = mockApi();
    api.markets.list.mockResolvedValue(markets);
    api.templates.get.mockResolvedValue(template);
    api.deployments.create.mockResolvedValue(deployment({ status: 'STARTING', endpoints: [] }));
    const info = await service(api).createDeployment({ timeoutMinutes: 60 });
    expect(api.templates.get).toHaveBeenCalledWith('qwen-9b');
    expect(api.deployments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        market: 'M3080',
        replicas: 1,
        timeout: 60,
        strategy: 'SIMPLE',
        autostart: true,
        job_definition: template.jobDefinition,
      }),
    );
    expect(info).toMatchObject({ id: 'DEP1', status: 'STARTING', endpointUrl: null });
  });

  it('rejects a timeout below 50 minutes before calling Nosana', async () => {
    const api = mockApi();
    await expect(service(api).createDeployment({ timeoutMinutes: 20 })).rejects.toThrow(/at least 50 minutes/);
    expect(api.deployments.create).not.toHaveBeenCalled();
  });

  it('uses the market given by the caller', async () => {
    const api = mockApi();
    api.templates.get.mockResolvedValue(template);
    api.deployments.create.mockResolvedValue(deployment());
    await service(api).createDeployment({ market: 'M3090' });
    expect(api.markets.list).not.toHaveBeenCalled();
    expect(api.deployments.create.mock.calls[0][0].market).toBe('M3090');
  });

  it('returns deployment status and endpoint', async () => {
    const api = mockApi();
    api.deployments.get.mockResolvedValue(deployment());
    const info = await service(api).getDeployment('DEP1');
    expect(info).toMatchObject({
      id: 'DEP1',
      status: 'RUNNING',
      endpointUrl: 'https://dep1.node.example',
      createdAt: '2026-12-30T14:00:00.000Z',
    });
  });

  it('stops a running deployment and does not stop an already stopped one', async () => {
    const api = mockApi();
    const running = deployment();
    api.deployments.get.mockResolvedValueOnce(running).mockResolvedValueOnce(deployment({ status: 'STOPPING' }));
    const res = await service(api).stopDeployment('DEP1');
    expect(running.stop).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('STOPPING');

    const stopped = deployment({ status: 'STOPPED' });
    api.deployments.get.mockResolvedValue(stopped);
    await service(api).stopDeployment('DEP1');
    expect(stopped.stop).not.toHaveBeenCalled();
  });

  it('waits until the deployment is running and the model answers', async () => {
    const api = mockApi();
    api.deployments.get
      .mockResolvedValueOnce(deployment({ status: 'STARTING', endpoints: [] }))
      .mockResolvedValue(deployment());
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ models: [{ name: 'qwen3.5:9b' }] }) });
    const info = await service(api).waitUntilReady('DEP1', { intervalMs: 1 });
    expect(info.status).toBe('RUNNING');
    expect(fetchMock.mock.calls[0][0]).toBe('https://dep1.node.example/api/tags');
  });

  it('fails fast when the deployment ends before it is ready', async () => {
    const api = mockApi();
    api.deployments.get.mockResolvedValue(deployment({ status: 'INSUFFICIENT_FUNDS', endpoints: [] }));
    await expect(service(api).waitUntilReady('DEP1', { intervalMs: 1 })).rejects.toThrow(/INSUFFICIENT_FUNDS/);
  });

  it('sends a chat request to the deployment endpoint', async () => {
    const api = mockApi();
    api.deployments.get.mockResolvedValue(deployment());
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ models: [{ name: 'qwen3.5:9b' }] }) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            model: 'qwen3.5:9b',
            choices: [{ message: { content: '{"vendor":"Sample"}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
      });
    const res = await service(api).chat('DEP1', {
      json: true,
      temperature: 0,
      messages: [{ role: 'user', content: 'hi' }],
    });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://dep1.node.example/v1/chat/completions');
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'qwen3.5:9b',
      stream: false,
      temperature: 0,
      response_format: { type: 'json_object' },
    });
    expect(res.content).toBe('{"vendor":"Sample"}');
    expect(res.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  });

  it('reports chat errors', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, text: async () => 'loading' });
    await expect(
      service(mockApi()).chat('https://dep1.node.example', { model: 'm', messages: [] }),
    ).rejects.toBeInstanceOf(NosanaError);
  });
});

describe('extractJson', () => {
  it('parses plain JSON, fenced JSON, and JSON after a think block', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('<think>hmm</think>Here: {"a":3}')).toEqual({ a: 3 });
  });
  it('throws on non-JSON', () => {
    expect(() => extractJson('no json here')).toThrow(NosanaError);
  });
});
