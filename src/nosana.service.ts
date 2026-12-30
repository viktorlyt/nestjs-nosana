import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ChatOptions,
  ChatResult,
  CreateDeploymentOptions,
  CreditBalance,
  DeploymentInfo,
  GpuMarket,
  NOSANA_OPTIONS,
  NosanaApiLike,
  NosanaModuleOptions,
  WaitOptions,
} from './interfaces';
import { NosanaConfigError, NosanaError, NosanaTimeoutError } from './errors';

export const DEFAULT_TEMPLATE = 'qwen-9b';
/** Nosana requires credit-paid jobs to have a timeout of at least 3000 seconds (50 minutes). */
export const MIN_TIMEOUT_MINUTES = 50;
export const DEFAULT_TIMEOUT_MINUTES = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function parseVramGb(v: string | null): number | null {
  if (!v) return null;
  const m = /([\d.]+)\s*(GB|MB)?/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return (m[2] || 'GB').toUpperCase() === 'MB' ? n / 1024 : n;
}

/** Find the first complete JSON object in a text. Braces inside strings are ignored. */
function findJsonObject(t: string): string | null {
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          const candidate = t.slice(i, j + 1);
          try {
            JSON.parse(candidate);
            return candidate;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

/** Pull a JSON value out of a model answer (handles code fences and <think> blocks). */
export function extractJson(text: string): unknown {
  let t = String(text ?? '');
  t = t.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Some chat templates omit the opening <think> tag but keep the closing one.
  const close = t.toLowerCase().lastIndexOf('</think>');
  if (close >= 0) t = t.slice(close + '</think>'.length);
  // An unclosed <think> block means the model stopped while still reasoning.
  const open = t.toLowerCase().indexOf('<think>');
  if (open >= 0) t = t.slice(0, open);
  t = t.trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(t);
  if (fence) t = fence[1].trim();
  else t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    // Do not turn a JSON array into its first element.
    if (!t.startsWith('[')) {
      const found = findJsonObject(t);
      if (found) return JSON.parse(found);
    }
    throw new NosanaError('The model answer is not valid JSON');
  }
}

@Injectable()
export class NosanaService {
  private readonly logger = new Logger(NosanaService.name);
  private clientPromise?: Promise<NosanaApiLike>;
  private readonly modelCache = new Map<string, string>();

  constructor(@Optional() @Inject(NOSANA_OPTIONS) private readonly options: NosanaModuleOptions = {}) {}

  /** Lazily create the official Nosana API client (@nosana/api). */
  private async api(): Promise<NosanaApiLike> {
    if (this.options.client) return this.options.client;
    if (!this.clientPromise) {
      const apiKey = this.options.apiKey ?? process.env.NOSANA_API_KEY;
      if (!apiKey) {
        throw new NosanaConfigError('Nosana API key is missing. Set NOSANA_API_KEY or pass apiKey to NosanaModule.forRoot().');
      }
      this.clientPromise = import('@nosana/api').then((m) =>
        m.createNosanaApi(this.options.network ?? 'mainnet', apiKey),
      );
    }
    return this.clientPromise;
  }

  private wrap(action: string, err: unknown): NosanaError {
    if (err instanceof NosanaError) return err;
    const anyErr = err as { status?: number; statusCode?: number; message?: string };
    const status = anyErr?.status ?? anyErr?.statusCode;
    const msg = anyErr?.message ?? String(err);
    return new NosanaError(`Nosana: ${action} failed${status ? ` (HTTP ${status})` : ''}: ${msg}`, status, err);
  }

  /** List GPU markets with prices, cheapest first. */
  async listMarkets(): Promise<GpuMarket[]> {
    try {
      const api = await this.api();
      const markets = (await api.markets.list()) as Array<Record<string, any>>;
      return markets
        .map((m) => {
          const vram = (m.metadata ?? []).find((x: any) => x?.key === 'vram')?.value ?? null;
          return {
            address: String(m.address),
            name: String(m.name ?? ''),
            slug: m.slug ?? null,
            type: m.type ?? null,
            usdPerHour: typeof m.usd_reward_per_hour === 'number' ? m.usd_reward_per_hour : null,
            vram: vram ? String(vram) : null,
            vramGb: parseVramGb(vram ? String(vram) : null),
          };
        })
        .sort((a, b) => (a.usdPerHour ?? Infinity) - (b.usdPerHour ?? Infinity));
    } catch (err) {
      throw this.wrap('listing markets', err);
    }
  }

  /**
   * Find the cheapest premium market with enough GPU memory for a template.
   * Markets named "(Reserved)" are skipped.
   */
  async findCheapestMarket(minVramGb: number): Promise<GpuMarket | null> {
    const markets = await this.listMarkets();
    return (
      markets.find(
        (m) =>
          m.type === 'PREMIUM' &&
          m.usdPerHour !== null &&
          m.usdPerHour > 0 &&
          !/reserved/i.test(m.name) &&
          m.vramGb !== null &&
          m.vramGb < 900 &&
          m.vramGb >= minVramGb,
      ) ?? null
    );
  }

  /** Get the credit balance of the account that owns the API key. */
  async getCreditBalance(): Promise<CreditBalance> {
    try {
      const api = await this.api();
      const b = (await api.credits.balance()) as Record<string, number>;
      const assigned = Number(b.assignedCredits ?? 0);
      const reserved = Number(b.reservedCredits ?? 0);
      const settled = Number(b.settledCredits ?? 0);
      return {
        assignedCredits: assigned,
        reservedCredits: reserved,
        settledCredits: settled,
        availableCredits: Math.round((assigned - reserved - settled) * 1e6) / 1e6,
      };
    } catch (err) {
      throw this.wrap('reading credit balance', err);
    }
  }

  /** Get a Nosana deployment template (job definition, model, VRAM requirement). */
  async getTemplate(id: string): Promise<Record<string, any>> {
    try {
      const api = await this.api();
      return (await api.templates.get(id)) as Record<string, any>;
    } catch (err) {
      throw this.wrap(`reading template ${id}`, err);
    }
  }

  /**
   * Create a deployment of an open LLM from a Nosana template (default `qwen-9b`,
   * Ollama with Qwen 3.5 9B) or from a custom job definition.
   * Uses the SIMPLE strategy with a timeout, so Nosana stops the GPU by itself.
   */
  async createDeployment(opts: CreateDeploymentOptions = {}): Promise<DeploymentInfo> {
    const timeout = opts.timeoutMinutes ?? this.options.defaultTimeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES;
    if (timeout < MIN_TIMEOUT_MINUTES) {
      throw new NosanaError(
        'Timeout must be at least ' + MIN_TIMEOUT_MINUTES + ' minutes: Nosana requires at least 3000 seconds for jobs paid with credits.',
      );
    }
    const api = await this.api();
    let jobDefinition = opts.jobDefinition;
    let templateName = 'custom';
    let minVramMb: number | undefined;
    if (!jobDefinition) {
      const tpl = await this.getTemplate(opts.template ?? DEFAULT_TEMPLATE);
      jobDefinition = tpl.jobDefinition;
      templateName = tpl.id;
      minVramMb = typeof tpl.vram_requirement === 'number' ? tpl.vram_requirement : undefined;
      const model = tpl.jobDefinition?.global?.variables?.MODEL;
      if (model) this.pendingModel = String(model);
    }
    if (!jobDefinition) throw new NosanaError(`Template ${opts.template} has no job definition`);

    let market = opts.market;
    if (!market && !opts.requirements && minVramMb) {
      const cheapest = await this.findCheapestMarket(minVramMb / 1024);
      if (cheapest) market = cheapest.address;
    }

    const body: Record<string, unknown> = {
      name: opts.name ?? `nestjs-nosana-${templateName}-${Date.now()}`,
      replicas: 1,
      timeout,
      strategy: opts.strategy ?? 'SIMPLE',
      autostart: opts.autostart ?? true,
      job_definition: jobDefinition,
    };
    if (market) body.market = market;
    if (opts.requirements) body.requirements = opts.requirements;

    try {
      const created = await api.deployments.create(body as any);
      const info = this.toInfo(created);
      if (this.pendingModel) {
        this.modelCache.set(info.id, this.pendingModel);
        this.pendingModel = undefined;
      }
      this.logger.log(`Created deployment ${info.id} (${info.status}) on market ${info.market ?? 'auto'}`);
      return info;
    } catch (err) {
      throw this.wrap('creating deployment', err);
    }
  }
  private pendingModel?: string;

  /** Get deployment status and endpoints. */
  async getDeployment(id: string): Promise<DeploymentInfo> {
    try {
      const api = await this.api();
      return this.toInfo(await api.deployments.get(id));
    } catch (err) {
      throw this.wrap(`reading deployment ${id}`, err);
    }
  }

  /** List deployments of this account. */
  async listDeployments(): Promise<DeploymentInfo[]> {
    try {
      const api = await this.api();
      const res = await api.deployments.list();
      return (res.deployments ?? []).map((d: unknown) => this.toInfo(d));
    } catch (err) {
      throw this.wrap('listing deployments', err);
    }
  }

  /** Stop a deployment. Returns the status after the stop request. */
  async stopDeployment(id: string): Promise<DeploymentInfo> {
    try {
      const api = await this.api();
      const d = await api.deployments.get(id);
      if (!['STOPPED', 'ARCHIVED', 'DRAFT'].includes(String((d as any).status))) {
        await d.stop();
      }
      return this.toInfo(await api.deployments.get(id));
    } catch (err) {
      throw this.wrap(`stopping deployment ${id}`, err);
    }
  }

  /**
   * Wait until the deployment is RUNNING and has an online endpoint, and
   * (by default) until the model answers on that endpoint.
   */
  async waitUntilReady(id: string, opts: WaitOptions = {}): Promise<DeploymentInfo> {
    const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
    const intervalMs = opts.intervalMs ?? 10_000;
    const checkModel = opts.checkModel ?? true;
    const started = Date.now();
    let last: DeploymentInfo | undefined;
    while (Date.now() - started < timeoutMs) {
      last = await this.getDeployment(id);
      if (['ERROR', 'STOPPED', 'INSUFFICIENT_FUNDS', 'ARCHIVED'].includes(last.status)) {
        throw new NosanaError(`Deployment ${id} is ${last.status} before it became ready`);
      }
      const online = last.endpoints.find((e) => e.online) ?? null;
      if (last.status === 'RUNNING' && online) {
        if (!checkModel || (await this.isModelReady(online.url))) return { ...last, endpointUrl: online.url };
      }
      await sleep(intervalMs);
    }
    throw new NosanaTimeoutError(
      `Deployment ${id} was not ready after ${Math.round(timeoutMs / 1000)} s (last status: ${last?.status ?? 'unknown'})`,
    );
  }

  /** True when the model server on the endpoint answers GET /api/tags (Ollama) or GET /v1/models. */
  async isModelReady(endpointUrl: string): Promise<boolean> {
    for (const path of ['/api/tags', '/v1/models']) {
      try {
        const res = await fetch(endpointUrl.replace(/\/$/, '') + path, { signal: AbortSignal.timeout(10_000) });
        if (res.ok) {
          const data: any = await res.json().catch(() => null);
          if (path === '/api/tags' && Array.isArray(data?.models) && data.models.length === 0) return false;
          return true;
        }
      } catch {
        // not ready yet
      }
    }
    return false;
  }

  /** Model name served by an endpoint (first model from Ollama /api/tags or /v1/models). */
  async detectModel(endpointUrl: string): Promise<string | null> {
    const base = endpointUrl.replace(/\/$/, '');
    try {
      const res = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const data: any = await res.json();
        const name = data?.models?.[0]?.name ?? data?.models?.[0]?.model;
        if (name) return String(name);
      }
    } catch {
      /* try next */
    }
    try {
      const res = await fetch(base + '/v1/models', { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const data: any = await res.json();
        const name = data?.data?.[0]?.id;
        if (name) return String(name);
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  /**
   * Send a chat request to a running deployment, by deployment id or by endpoint URL.
   * Uses the OpenAI-compatible `POST /v1/chat/completions` that Ollama and vLLM serve.
   */
  async chat(deploymentIdOrUrl: string, opts: ChatOptions): Promise<ChatResult> {
    let url = deploymentIdOrUrl;
    let model = opts.model ?? this.modelCache.get(deploymentIdOrUrl) ?? undefined;
    if (!/^https?:\/\//i.test(url)) {
      const d = await this.getDeployment(url);
      const ep = d.endpoints.find((e) => e.online) ?? d.endpoints[0];
      if (!ep) throw new NosanaError(`Deployment ${url} has no endpoint yet (status ${d.status})`);
      url = ep.url;
    }
    const base = url.replace(/\/$/, '');
    if (!model) {
      model = (await this.detectModel(base)) ?? undefined;
      if (model) this.modelCache.set(deploymentIdOrUrl, model);
    }
    const body: Record<string, unknown> = {
      model: model ?? 'default',
      messages: opts.messages,
      stream: false,
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (opts.json) body.response_format = { type: 'json_object' };
    if (opts.jsonSchema) {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: 'extraction', schema: opts.jsonSchema, strict: true },
      };
    }
    if (opts.think !== undefined) body.reasoning_effort = opts.think ? 'medium' : 'none';

    const post = async (path: string, payload: Record<string, unknown>): Promise<{ res: Response; text: string }> => {
      try {
        const res = await fetch(base + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
        });
        return { res, text: await res.text() };
      } catch (err) {
        throw this.wrap('chat request', err);
      }
    };

    let response: { res: Response; text: string } | undefined;
    let native = false;
    if (opts.jsonSchema && !opts.openaiCompatible) {
      const options: Record<string, unknown> = {};
      if (opts.temperature !== undefined) options.temperature = opts.temperature;
      if (opts.maxTokens !== undefined) options.num_predict = opts.maxTokens;
      const nativeBody: Record<string, unknown> = {
        model: body.model,
        messages: opts.messages,
        stream: false,
        format: opts.jsonSchema,
        options,
      };
      if (opts.think !== undefined) nativeBody.think = opts.think;
      response = await post('/api/chat', nativeBody);
      native = true;
      // vLLM and other OpenAI-compatible servers have no /api/chat.
      // Ollama also returns 400 if the model does not support the thinking option.
      if ([400, 404, 405, 501].includes(response.res.status)) {
        native = false;
        response = undefined;
        if (opts.think !== undefined) delete body.reasoning_effort;
      }
    }
    if (!response) response = await post('/v1/chat/completions', body);

    const { res, text } = response;
    if (!res.ok) throw new NosanaError('Chat request failed (HTTP ' + res.status + '): ' + text.slice(0, 300), res.status);
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new NosanaError('Chat response is not JSON');
    }
    const content = data?.choices?.[0]?.message?.content ?? data?.message?.content ?? '';
    const u = data?.usage;
    let usage: ChatResult['usage'] = u
      ? { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, totalTokens: u.total_tokens }
      : null;
    if (native && (data?.prompt_eval_count !== undefined || data?.eval_count !== undefined)) {
      const promptTokens = Number(data.prompt_eval_count ?? 0);
      const completionTokens = Number(data.eval_count ?? 0);
      usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
    }
    return {
      content: String(content),
      model: data?.model ?? model ?? null,
      usage,
      raw: data,
    };
  }

  private toInfo(d: any): DeploymentInfo {
    const endpoints = (d?.endpoints ?? []).map((e: any) => ({
      opId: String(e.opId ?? ''),
      port: e.port,
      url: String(e.url ?? ''),
      online: Boolean(e.online),
    }));
    const online = endpoints.find((e: any) => e.online);
    return {
      id: String(d?.id ?? ''),
      name: String(d?.name ?? ''),
      status: String(d?.status ?? 'UNKNOWN'),
      market: d?.market ?? null,
      endpoints,
      endpointUrl: online?.url ?? endpoints[0]?.url ?? null,
      createdAt: toIso(d?.created_at),
      updatedAt: toIso(d?.updated_at),
    };
  }
}
