import type { NosanaApiWithApiKey } from '@nosana/api';

export const NOSANA_OPTIONS = 'NOSANA_OPTIONS';

/** Options for `NosanaModule.forRoot()`. */
export interface NosanaModuleOptions {
  /** Nosana API key. Defaults to `process.env.NOSANA_API_KEY`. */
  apiKey?: string;
  /** Nosana network. Default: `mainnet`. */
  network?: 'mainnet' | 'devnet';
  /** Default deployment timeout in minutes (safety stop). Default: 60. Minimum: 50, because Nosana requires at least 3000 seconds for jobs paid with credits. */
  defaultTimeoutMinutes?: number;
  /** Override the API client (used in tests). */
  client?: NosanaApiLike;
}

export interface NosanaModuleAsyncOptions {
  imports?: any[];
  inject?: any[];
  useFactory: (...args: any[]) => Promise<NosanaModuleOptions> | NosanaModuleOptions;
}

/** The part of the official Nosana API client that this module uses. */
export type NosanaApiLike = Pick<NosanaApiWithApiKey, 'credits' | 'markets' | 'deployments' | 'templates'>;

export interface GpuMarket {
  address: string;
  name: string;
  slug: string | null;
  /** PREMIUM, COMMUNITY or OTHER. */
  type: string | null;
  /** Price in USD per hour, as listed on the market. */
  usdPerHour: number | null;
  /** GPU memory, for example "24GB". */
  vram: string | null;
  vramGb: number | null;
}

export interface CreditBalance {
  assignedCredits: number;
  reservedCredits: number;
  settledCredits: number;
  /** assignedCredits - reservedCredits - settledCredits */
  availableCredits: number;
}

export type DeploymentStatus =
  | 'DRAFT'
  | 'ERROR'
  | 'STARTING'
  | 'RUNNING'
  | 'STOPPING'
  | 'STOPPED'
  | 'INSUFFICIENT_FUNDS'
  | 'ARCHIVED'
  | string;

export interface DeploymentEndpoint {
  opId: string;
  port: number | string;
  url: string;
  online: boolean;
}

export interface DeploymentInfo {
  id: string;
  name: string;
  status: DeploymentStatus;
  market: string | null;
  endpoints: DeploymentEndpoint[];
  /** First endpoint that is online, or the first endpoint if none is online yet. */
  endpointUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CreateDeploymentOptions {
  name?: string;
  /** Market address. If omitted, Nosana picks the cheapest premium market that fits `requirements`. */
  market?: string;
  /** Node requirements, for example `{ vram_total_mb: 9216 }`. */
  requirements?: Record<string, number | string | boolean | Array<number | string | boolean>>;
  /**
   * Nosana template id, for example `qwen-9b` (Ollama, Qwen 3.5 9B).
   * Default: `qwen-9b`. Ignored when `jobDefinition` is given.
   */
  template?: string;
  /** Custom job definition. */
  jobDefinition?: Record<string, unknown>;
  /**
   * Timeout in minutes. With the SIMPLE strategy Nosana stops the deployment
   * after this time, so a GPU is never left running by accident. Default: 30.
   */
  timeoutMinutes?: number;
  strategy?: 'SIMPLE' | 'SIMPLE-EXTEND';
  /** Start right away. Default: true. */
  autostart?: boolean;
}

export interface WaitOptions {
  /** Give up after this many milliseconds. Default: 15 minutes. */
  timeoutMs?: number;
  /** Time between status checks. Default: 10 seconds. */
  intervalMs?: number;
  /** Also wait until the model answers on its endpoint. Default: true. */
  checkModel?: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  messages: ChatMessage[];
  /** Model name. Default: the model served by the deployment, if it can be detected. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask the model to answer with a JSON object. */
  json?: boolean;
  /** Ask for JSON that matches this schema. Uses Ollama native /api/chat, with an OpenAI-compatible fallback. */
  jsonSchema?: Record<string, unknown>;
  /** With jsonSchema, use the OpenAI-compatible endpoint instead of Ollama native /api/chat. */
  openaiCompatible?: boolean;
  /** Turn model thinking on or off for models that support it. */
  think?: boolean;
  /** Request timeout in milliseconds. Default: 120 seconds. */
  timeoutMs?: number;
}

export interface ChatResult {
  content: string;
  model: string | null;
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null;
  raw: unknown;
}
