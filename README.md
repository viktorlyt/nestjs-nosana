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
- send chat requests to the model (OpenAI-compatible `/v1/chat/completions`);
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

Ran on 2026-12-30 on a real Nosana GPU. Details and full output: [docs/live-run.md](docs/live-run.md).

- GPU: NVIDIA 3080 market, $0.0873 per hour, chosen automatically as the cheapest premium market with enough GPU memory.
- Model: `qwen3.5:9b` from the Nosana `qwen-9b` template (Ollama).
- Startup: 135 seconds from `POST /deployments` until the model answered.
- `POST /extract`: 2 of 3 sample documents returned correct JSON. `sample-invoice-1` took 98.8 s (first request), `sample-invoice-3` took 42.5 s. `sample-invoice-2` failed because the model answer was not valid JSON.
- Cost: $0.088 in credits.
- The deployment was stopped right after the test. Status STOPPED, 0 active jobs.

`POST /extract` with `{ "sample": "sample-invoice-1" }` returned:

```json
{
  "vendor": "NORTHWIND PAPER SUPPLY",
  "invoiceNumber": "NW-1042",
  "date": "2026-11-03",
  "currency": "CAD",
  "subtotal": 160.5,
  "tax": 8.03,
  "total": 168.53,
  "lineItems": [
    { "description": "A4 copy paper, box of 5", "quantity": 3, "unitPrice": 24.5, "amount": 73.5 },
    { "description": "Black ink cartridge", "quantity": 2, "unitPrice": 31, "amount": 62 },
    { "description": "Sticky notes, pack of 12", "quantity": 4, "unitPrice": 6.25, "amount": 25 }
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
