import { BadRequestException, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { DeploymentInfo, extractJson, NosanaService } from 'nestjs-nosana';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';

export interface InvoiceLineItem {
  description: string | null;
  quantity: number | null;
  unitPrice: number | null;
  amount: number | null;
}

export interface InvoiceFields {
  vendor: string | null;
  invoiceNumber: string | null;
  date: string | null;
  currency: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  lineItems: InvoiceLineItem[];
}

const SYSTEM_PROMPT = `You extract data from invoices and receipts. Answer with one JSON object only, no explanation.
The JSON must have exactly these keys:
{"vendor": string|null, "invoiceNumber": string|null, "date": string|null, "currency": string|null, "subtotal": number|null, "tax": number|null, "total": number|null, "lineItems": [{"description": string, "quantity": number|null, "unitPrice": number|null, "amount": number|null}]}
Rules: date in YYYY-MM-DD format if possible. currency as a 3-letter code such as CAD, USD, EUR. Numbers as numbers, not strings. Use null when a value is not in the text.`;

const SAMPLES_DIR = join(__dirname, '..', 'samples');

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}
function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

export function normalizeInvoice(raw: any): InvoiceFields {
  const o = raw && typeof raw === 'object' ? raw : {};
  const items = Array.isArray(o.lineItems ?? o.line_items) ? (o.lineItems ?? o.line_items) : [];
  return {
    vendor: str(o.vendor),
    invoiceNumber: str(o.invoiceNumber ?? o.invoice_number),
    date: str(o.date),
    currency: str(o.currency)?.toUpperCase() ?? null,
    subtotal: num(o.subtotal),
    tax: num(o.tax),
    total: num(o.total),
    lineItems: items.map((it: any) => ({
      description: str(it?.description),
      quantity: num(it?.quantity),
      unitPrice: num(it?.unitPrice ?? it?.unit_price),
      amount: num(it?.amount),
    })),
  };
}

@Injectable()
export class ExtractService implements OnApplicationShutdown {
  private readonly logger = new Logger(ExtractService.name);
  private deploymentId: string | null = null;

  constructor(private readonly nosana: NosanaService) {}

  currentDeploymentId() {
    return this.deploymentId;
  }

  markets() {
    return this.nosana.listMarkets();
  }

  credits() {
    return this.nosana.getCreditBalance();
  }

  listSamples() {
    return readdirSync(SAMPLES_DIR)
      .filter((f) => f.endsWith('.txt'))
      .map((f) => f.replace(/\.txt$/, ''));
  }

  readSample(name: string): string {
    if (!/^[a-z0-9-]+$/i.test(name)) throw new BadRequestException('Invalid sample name');
    const file = join(SAMPLES_DIR, `${name}.txt`);
    if (!existsSync(file)) throw new BadRequestException(`Unknown sample ${name}. See GET /samples.`);
    return readFileSync(file, 'utf8');
  }

  async startDeployment(opts: { market?: string; template?: string; timeoutMinutes?: number }): Promise<DeploymentInfo & { readyAfterSeconds: number }> {
    if (this.deploymentId) {
      const current = await this.nosana.getDeployment(this.deploymentId);
      if (['STARTING', 'RUNNING'].includes(current.status)) {
        throw new BadRequestException(`Deployment ${current.id} is already ${current.status}. Stop it first.`);
      }
    }
    const envMarket = process.env.NOSANA_MARKET && process.env.NOSANA_MARKET !== 'auto' ? process.env.NOSANA_MARKET : undefined;
    const t0 = Date.now();
    const created = await this.nosana.createDeployment({
      market: opts.market ?? envMarket,
      template: opts.template ?? process.env.NOSANA_TEMPLATE ?? 'qwen-9b',
      timeoutMinutes: opts.timeoutMinutes ?? Number(process.env.NOSANA_TIMEOUT_MINUTES ?? 60),
    });
    this.deploymentId = created.id;
    try {
      const ready = await this.nosana.waitUntilReady(created.id);
      return { ...ready, readyAfterSeconds: Math.round((Date.now() - t0) / 1000) };
    } catch (err) {
      await this.stop(created.id).catch(() => undefined);
      throw err;
    }
  }

  status(id: string) {
    return this.nosana.getDeployment(id);
  }

  async stop(id: string) {
    const res = await this.nosana.stopDeployment(id);
    if (this.deploymentId === id) this.deploymentId = null;
    return res;
  }

  async extract(body: { text?: string; sample?: string; deploymentId?: string }) {
    const text = body.text ?? (body.sample ? this.readSample(body.sample) : undefined);
    if (!text || !text.trim()) throw new BadRequestException('Send { "text": "..." } or { "sample": "sample-invoice-1" }.');

    let deploymentId = body.deploymentId ?? this.deploymentId ?? undefined;
    let startedHere = false;
    let startupSeconds: number | null = null;
    if (deploymentId) {
      const d = await this.nosana.getDeployment(deploymentId);
      if (d.status !== 'RUNNING') deploymentId = undefined;
    }
    if (!deploymentId) {
      const started = await this.startDeployment({});
      deploymentId = started.id;
      startupSeconds = started.readyAfterSeconds;
      startedHere = true;
    }

    const t0 = Date.now();
    try {
      const answer = await this.nosana.chat(deploymentId, {
        json: true,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
      });
      const fields = normalizeInvoice(extractJson(answer.content));
      return {
        deploymentId,
        model: answer.model,
        startedDeploymentForThisRequest: startedHere,
        startupSeconds,
        inferenceMs: Date.now() - t0,
        usage: answer.usage,
        fields,
        rawAnswer: answer.content,
      };
    } finally {
      if (startedHere) {
        this.logger.log(`Stopping deployment ${deploymentId} started for this request`);
        await this.stop(deploymentId).catch((e) => this.logger.error(`Could not stop ${deploymentId}: ${e.message}`));
      }
    }
  }

  /** Stop the deployment this app started, if it is still running. */
  async onApplicationShutdown() {
    if (this.deploymentId) {
      const id = this.deploymentId;
      this.logger.log(`Shutdown: stopping deployment ${id}`);
      await this.stop(id).catch((e) => this.logger.error(`Could not stop ${id}: ${e.message}`));
    }
  }
}
