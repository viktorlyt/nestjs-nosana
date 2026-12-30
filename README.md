# nestjs-nosana

A NestJS module for running open AI models on [Nosana](https://nosana.com) GPUs.

**Status: prototype for a Nosana grant application.** This is milestone 0. It shows that the idea works. It is not the full grant scope yet (see the roadmap below).

## What it is

`nestjs-nosana` lets a NestJS backend use Nosana GPUs with a few lines of code. It wraps the official Nosana API client (`@nosana/api`, the API part of `@nosana/kit`).

`NosanaService` can:

- list GPU markets with prices and GPU memory;
- read the credit balance;
- create a deployment of an open LLM from a Nosana template (default: `qwen-9b`, Ollama with Qwen 3.5 9B);
- get the deployment status and endpoint, and wait until the model is ready;
- send chat requests to the model (OpenAI-compatible `/v1/chat/completions`), or request structured JSON through Ollama's native `/api/chat`;
- stop the deployment.

Every deployment uses the SIMPLE strategy with a timeout (default 60 minutes, minimum 50). If the app forgets to stop the GPU, Nosana stops it when the timeout is reached.

The example app in [`examples/invoice-extractor`](examples/invoice-extractor) reads invoice or receipt text and returns the fields as JSON (vendor, date, total, currency, line items), using a model that runs on a Nosana GPU.

## Quick start

Requirements: Node.js 20.18 or newer, and a Nosana API key with credits.

```bash
git clone https://github.com/viktorlyt/nestjs-nosana.git
cd nestjs-nosana
npm install
npm run build

cd examples/invoice-extractor
npm install
cp ../../.env.example .env   # then put your key in NOSANA_API_KEY
export NOSANA_API_KEY=nos_xxx_your_api_key
npm start
```

The app listens on http://localhost:3000.

### Environment variables

| Name | Required | Default | Meaning |
| --- | --- | --- | --- |
| `NOSANA_API_KEY` | yes | | Nosana API key. A custom-scoped key is enough: Credits read, Jobs read/write, Deployments read/write. |
| `PORT` | no | `3000` | Port of the example app. |
| `NOSANA_MARKET` | no | `auto` | Market address. `auto` picks the cheapest premium market with enough GPU memory for the template. |
| `NOSANA_TEMPLATE` | no | `qwen-9b` | Nosana template to deploy. |
| `NOSANA_TIMEOUT_MINUTES` | no | `60` | Deployment timeout. Nosana stops the GPU after this time. Minimum 50, because Nosana requires at least 3000 seconds for jobs paid with credits. |

Never commit your API key. `.env` is in `.gitignore`.

## Example app endpoints

| Method and path | What it does |
| --- | --- |
| `GET /health` | Health check and the current deployment id. |
| `GET /markets` | GPU markets with prices, cheapest first. |
| `GET /credits` | Credit balance. |
| `GET /samples` | Names of the sample invoices. |
| `POST /deployments` | Start a model on a Nosana GPU and wait until it is ready. |
| `GET /deployments/:id` | Deployment status and endpoint. |
| `POST /deployments/:id/stop` | Stop a deployment. |
| `POST /extract` | Extract fields from `{ "text": "..." }` or `{ "sample": "sample-invoice-1" }`. |

The sample invoices are fake data written for this example. They are marked "SAMPLE DATA".

```bash
# read-only checks
curl localhost:3000/markets
curl localhost:3000/credits

# start a GPU, extract one sample, stop the GPU
curl -X POST localhost:3000/deployments
curl -X POST localhost:3000/extract -H "Content-Type: application/json" \
  -d '{"sample":"sample-invoice-1","deploymentId":"<id from the previous call>"}'
curl -X POST localhost:3000/deployments/<id>/stop
```

If you call `POST /extract` without a running deployment, the app starts one, runs the extraction, and stops it again.

## Use it in your own NestJS app

```bash
npm install github:viktorlyt/nestjs-nosana
```

```ts
import { Module } from '@nestjs/common';
import { NosanaModule } from 'nestjs-nosana';

@Module({
  imports: [NosanaModule.forRoot({ apiKey: process.env.NOSANA_API_KEY })],
})
export class AppModule {}
```

```ts
import { Injectable } from '@nestjs/common';
import { NosanaService } from 'nestjs-nosana';

@Injectable()
export class AiService {
  constructor(private readonly nosana: NosanaService) {}

  async ask(question: string) {
    const dep = await this.nosana.createDeployment({ template: 'qwen-9b', timeoutMinutes: 20 });
    try {
      await this.nosana.waitUntilReady(dep.id);
      const answer = await this.nosana.chat(dep.id, {
        messages: [{ role: 'user', content: question }],
      });
      return answer.content;
    } finally {
      await this.nosana.stopDeployment(dep.id);
    }
  }
}
```

## Docker

From the repository root:

```bash
cp .env.example .env   # then put your key in NOSANA_API_KEY
docker compose up --build
```

## Development

```bash
npm run lint
npm run build
npm test
```

The unit tests mock the Nosana API and HTTP calls. They do not spend credits.

## Live run

Latest run on 2026-12-30, on a real Nosana GPU, with structured JSON output. Details, full output, and the earlier first run: [docs/live-run.md](docs/live-run.md).

- GPU: NVIDIA 3080 market, $0.0873 per hour, chosen automatically as the cheapest premium market with enough GPU memory.
- Model: `qwen3.5:9b` from the Nosana `qwen-9b` template (Ollama).
- Startup: 202 seconds from `POST /deployments` until the model answered.
- `POST /extract`: all 3 sample documents returned valid JSON on the first attempt. The first request took 79.5 s; the next two took 5.3 s each.
- Cost: Nosana reserved $0.088 at the start and refunds the unused part later. The estimated cost for about 5 minutes is $0.007.
- The deployment was stopped right after the test. All deployments are STOPPED with 0 active jobs.

| Sample | HTTP status | Result | Request time | Model time | Attempts | Prompt / completion tokens |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| sample-invoice-1 | 200 | All main fields and line items correct | 79.5 s | 79.2 s | 1 | 342 / 254 |
| sample-invoice-2 | 200 | All main fields and line items correct | 5.3 s | 4.5 s | 1 | 258 / 232 |
| sample-invoice-3 | 200 | All main fields and line items correct | 5.3 s | 4.4 s | 1 | 294 / 236 |

`POST /extract` with `{ "sample": "sample-invoice-2" }` returned:

```json
{
  "vendor": "BLUE HERON CAFE",
  "invoiceNumber": "7781",
  "date": "2026-12-12",
  "currency": "USD",
  "subtotal": 19.25,
  "tax": null,
  "total": 19.25,
  "lineItems": [
    {
      "description": "Latte",
      "quantity": 2,
      "unitPrice": 5.5,
      "amount": 11
    },
    {
      "description": "Blueberry muffin",
      "quantity": 1,
      "unitPrice": 3.75,
      "amount": 3.75
    },
    {
      "description": "Orange juice",
      "quantity": 1,
      "unitPrice": 4.5,
      "amount": 4.5
    }
  ]
}
```

## Roadmap

The grant plan has three milestones over 8 weeks:

- **Milestone 1 (weeks 1 to 3): NestJS module core.** Module for GPU markets, deployments, credits, templates, and sending requests to models, with tests, CI, and a README. At the end, a NestJS app starts an open model on a Nosana GPU and gets an answer.
- **Milestone 2 (weeks 4 to 6): batch queue and example app.** A queue that starts a GPU when work arrives and stops it after an idle period, with retries, timeouts, and cost tracking in PostgreSQL. The invoice and receipt example app, plus a short benchmark.
- **Milestone 3 (weeks 7 to 8): demo, docs, and release.** A public demo, a tutorial, the package on npm, and an MIT v1.0 release, with a short report of GPU hours and credits used.

This prototype covers the basic parts of milestone 1: the module, tests, CI, README, and the example app.

## License

[MIT](LICENSE)
