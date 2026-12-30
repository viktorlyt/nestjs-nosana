import { ChatMessage, ChatOptions, ChatResult, extractJson, NosanaError, NosanaService } from 'nestjs-nosana';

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

const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };

const lineItemProps = {
  description: nullableString,
  quantity: nullableNumber,
  unitPrice: nullableNumber,
  amount: nullableNumber,
};

const invoiceProps = {
  vendor: nullableString,
  invoiceNumber: nullableString,
  date: nullableString,
  currency: nullableString,
  subtotal: nullableNumber,
  tax: nullableNumber,
  total: nullableNumber,
  lineItems: {
    type: 'array',
    items: {
      type: 'object',
      properties: lineItemProps,
      required: Object.keys(lineItemProps),
      additionalProperties: false,
    },
  },
};

export const INVOICE_SCHEMA = {
  type: 'object',
  properties: invoiceProps,
  required: Object.keys(invoiceProps),
  additionalProperties: false,
};

export const SYSTEM_PROMPT = [
  'You extract data from invoices and receipts. Answer with one JSON object only, no explanation.',
  'The JSON must have exactly these keys:',
  '{"vendor": string|null, "invoiceNumber": string|null, "date": string|null, "currency": string|null, "subtotal": number|null, "tax": number|null, "total": number|null, "lineItems": [{"description": string, "quantity": number|null, "unitPrice": number|null, "amount": number|null}]}',
  'Rules: date in YYYY-MM-DD format if possible. currency as a 3-letter code such as CAD, USD, EUR. Numbers as numbers, not strings. Use null when a value is not in the text.',
].join('\n');

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function bad(message: string): never {
  throw new NosanaError('The model answer is not valid invoice JSON: ' + message);
}

function str(v: unknown, field: string): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v.trim() || null;
  // Some receipts use numeric invoice numbers.
  if (field === 'invoiceNumber' && typeof v === 'number' && Number.isFinite(v)) return String(v);
  return bad(field + ' must be a string or null');
}

function num(v: unknown, field: string): number | null {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return bad(field + ' must be a number or null');
}

/** Parse and validate a model answer. Throws NosanaError if the answer cannot be used. */
export function parseInvoice(text: string): InvoiceFields {
  const raw = extractJson(text);
  if (!isObject(raw)) return bad('expected one JSON object');
  for (const key of ['vendor', 'date', 'total', 'currency', 'lineItems']) {
    if (!(key in raw)) return bad('missing field ' + key);
  }
  const currency = str(raw.currency, 'currency');
  if (currency !== null && !/^[A-Za-z]{3}$/.test(currency)) return bad('currency must be a 3-letter code');
  if (!Array.isArray(raw.lineItems)) return bad('lineItems must be an array');
  const lineItems = raw.lineItems.map((item, i) => {
    if (!isObject(item)) return bad('lineItems[' + i + '] must be an object');
    return {
      description: str(item.description ?? null, 'lineItems[' + i + '].description'),
      quantity: num(item.quantity ?? null, 'lineItems[' + i + '].quantity'),
      unitPrice: num(item.unitPrice ?? null, 'lineItems[' + i + '].unitPrice'),
      amount: num(item.amount ?? null, 'lineItems[' + i + '].amount'),
    };
  });
  return {
    vendor: str(raw.vendor, 'vendor'),
    invoiceNumber: str(raw.invoiceNumber ?? null, 'invoiceNumber'),
    date: str(raw.date, 'date'),
    currency: currency?.toUpperCase() ?? null,
    subtotal: num(raw.subtotal ?? null, 'subtotal'),
    tax: num(raw.tax ?? null, 'tax'),
    total: num(raw.total, 'total'),
    lineItems,
  };
}

function addUsage(a: ChatResult['usage'], b: ChatResult['usage']): ChatResult['usage'] {
  if (!a) return b;
  if (!b) return a;
  return {
    promptTokens: (a.promptTokens ?? 0) + (b.promptTokens ?? 0),
    completionTokens: (a.completionTokens ?? 0) + (b.completionTokens ?? 0),
    totalTokens: (a.totalTokens ?? 0) + (b.totalTokens ?? 0),
  };
}

/** Ask the model for invoice fields. If the answer is invalid, retry once with a correction. */
export async function extractInvoice(nosana: Pick<NosanaService, 'chat'>, deploymentId: string, text: string) {
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: text },
  ];
  const request: ChatOptions = {
    jsonSchema: INVOICE_SCHEMA,
    think: false,
    temperature: 0,
    maxTokens: 1500,
    messages,
  };

  let answer = await nosana.chat(deploymentId, request);
  try {
    return {
      fields: parseInvoice(answer.content),
      answer,
      attempts: 1,
      usage: answer.usage,
      retryReason: null as string | null,
    };
  } catch (err) {
    if (!(err instanceof NosanaError)) throw err;
    const retryReason = err.message;
    const correction: ChatMessage = {
      role: 'user',
      content:
        'Your previous answer could not be used. ' +
        retryReason +
        '. Extract the same document again. Return only one complete JSON object that matches the requested schema, with no explanation and no code fences.',
    };
    const retryMessages: ChatMessage[] = [...messages];
    if (answer.content.trim()) {
      retryMessages.push({ role: 'assistant', content: answer.content.slice(0, 4000) });
    }
    retryMessages.push(correction);
    const firstUsage = answer.usage;
    answer = await nosana.chat(deploymentId, {
      ...request,
      messages: retryMessages,
      // Use the OpenAI-compatible endpoint for the second try, in case the first mode failed.
      openaiCompatible: true,
    });
    const fields = parseInvoice(answer.content);
    return { fields, answer, attempts: 2, usage: addUsage(firstUsage, answer.usage), retryReason };
  }
}
