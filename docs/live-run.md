# Live run on Nosana

## Latest run: structured output (2026-12-30, 08:56 to 09:01)

Times are Calgary time (MT). The example app now sends a JSON schema to Ollama's native `/api/chat` endpoint, with temperature 0 and model thinking turned off. It removes code fences and thinking tags, checks the parsed fields, and retries once with a corrective message if the answer is invalid.

| Item | Value |
| --- | --- |
| GPU market | NVIDIA 3080 (`7RepDm4Xt9k6qV5oiSHvi8oBoty4Q2tfBGnCYjFLj6vA`), $0.0873 per hour, 10 GB. Chosen automatically. |
| Model | `qwen3.5:9b`, Nosana template `qwen-9b` (Ollama) |
| Deployment | `2ztuz6frYwkoZnf2QRQ1aKi2NxjbPHUeEHNYFCbPsEjm` |
| Strategy | SIMPLE, timeout 60 minutes |
| Startup | 202 seconds |
| Start | 08:56:56 |
| Stop requested | 09:01:47 |
| Confirmed stopped | 09:01:55, all 3 deployments on the account STOPPED with 0 active jobs |

All 3 sample documents returned valid JSON on the first attempt.

| Sample | HTTP status | Result | Request time | Model time | Attempts | Prompt / completion tokens |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| sample-invoice-1 | 200 | All main fields and line items correct | 79.5 s | 79.2 s | 1 | 342 / 254 |
| sample-invoice-2 | 200 | All main fields and line items correct | 5.3 s | 4.5 s | 1 | 258 / 232 |
| sample-invoice-3 | 200 | All main fields and line items correct | 5.3 s | 4.4 s | 1 | 294 / 236 |

The first request was slower, most likely because the model had to load into memory. The second and third requests took about 5 seconds each. In the first live run, the same model generated 2,607 and 3,467 completion tokens for the two successful documents.

For `sample-invoice-2`, the receipt itself has no subtotal line, but the model returned `subtotal: 19.25`, the sum of the line items. The amount is numerically correct, although the field could also be `null`.

### Cost

Nosana initially reserved $0.088 for this deployment. Right after the stop, that amount was still shown as reserved. The deployment ran for about 5 minutes. Estimated cost at the listed price: 291 seconds × $0.0873 / 3600 ≈ $0.007.

### Output

#### sample-invoice-1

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
    {
      "description": "A4 copy paper, box of 5",
      "quantity": 3,
      "unitPrice": 24.5,
      "amount": 73.5
    },
    {
      "description": "Black ink cartridge",
      "quantity": 2,
      "unitPrice": 31,
      "amount": 62
    },
    {
      "description": "Sticky notes, pack of 12",
      "quantity": 4,
      "unitPrice": 6.25,
      "amount": 25
    }
  ]
}
```

#### sample-invoice-2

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

#### sample-invoice-3

```json
{
  "vendor": "Maple Leaf Bike Repair",
  "invoiceNumber": "ML-309",
  "date": "2026-10-21",
  "currency": "EUR",
  "subtotal": 113.5,
  "tax": null,
  "total": 113.5,
  "lineItems": [
    {
      "description": "Tune-up, city bike",
      "quantity": 1,
      "unitPrice": 65,
      "amount": 65
    },
    {
      "description": "Brake pads replacement",
      "quantity": 2,
      "unitPrice": 18,
      "amount": 36
    },
    {
      "description": "Inner tube",
      "quantity": 1,
      "unitPrice": 12.5,
      "amount": 12.5
    }
  ]
}
```

## First run (before the structured output change)

Date: 2026-12-30, 08:34 to 08:40 (Calgary time, MST).

This is one end-to-end run of the example app `examples/invoice-extractor` against the real Nosana API, using the `NosanaService` from this repo.

### Setup

| Item | Value |
| --- | --- |
| Credit balance before | $5.00 |
| Template | `qwen-9b` (Nosana official template, Ollama `docker.io/ollama/ollama:0.35.1`) |
| Model | `qwen3.5:9b` |
| Market | NVIDIA 3080 (`7RepDm4Xt9k6qV5oiSHvi8oBoty4Q2tfBGnCYjFLj6vA`), $0.0873 per hour, 10 GB |
| Why this market | `auto` picks the cheapest premium market with enough GPU memory for the template (9 GB). The cheaper 3060, 4060 and 3070 markets have 8 GB. |
| Strategy | SIMPLE, timeout 60 minutes |
| Deployment | `42k167oyaKJV4y8TgoS9zVnoyMCSg8WHwYn2DLxxN9w2` |

### Timeline

| Time (MST) | Event |
| --- | --- |
| 08:34:40 | `POST /deployments` created and started the deployment |
| 08:36:54 | Deployment RUNNING, endpoint online, model answering. Startup took 135 seconds. |
| 08:36:57 | `POST /extract` with `sample-invoice-1`: HTTP 200 in 99.8 s (first request, includes model warm-up) |
| 08:38:37 | `POST /extract` with `sample-invoice-2`: HTTP 502 after 47.5 s, the model answer was not valid JSON |
| 08:39:25 | `POST /extract` with `sample-invoice-3`: HTTP 200 in 43.6 s |
| 08:40:08 | `POST /deployments/:id/stop` |
| 08:40:20 | Deployment status STOPPED, 0 active jobs |

### Results

### sample-invoice-1 (HTTP 200, 98.8 s model time)

All fields are correct.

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

Tokens: 340 prompt, 2607 completion.

### sample-invoice-2 (HTTP 502, 47.5 s)

```json
{ "error": "The model answer is not valid JSON" }
```

This is the receipt from "Blue Heron Cafe". The model used about 2,600 to 3,500 completion tokens per document, most likely for reasoning, so this answer was probably cut off before the JSON was complete. This was a known limit of the first prototype. The later run above fixed it with structured output.

### sample-invoice-3 (HTTP 200, 42.5 s model time)

All fields are correct.

```json
{
  "vendor": "Maple Leaf Bike Repair",
  "invoiceNumber": "ML-309",
  "date": "2026-10-21",
  "currency": "EUR",
  "subtotal": 113.5,
  "tax": null,
  "total": 113.5,
  "lineItems": [
    { "description": "Tune-up, city bike", "quantity": 1, "unitPrice": 65, "amount": 65 },
    { "description": "Brake pads replacement", "quantity": 2, "unitPrice": 18, "amount": 36 },
    { "description": "Inner tube", "quantity": 1, "unitPrice": 12.5, "amount": 12.5 }
  ]
}
```

Tokens: 292 prompt, 3467 completion.

### Cost

Nosana recorded one debit of $0.088 for this deployment. That is about one hour of the 3080 market, although the deployment ran for about 5.5 minutes. After the stop, the balance showed $0.088 as reserved and $0.00 settled. Later, at 08:45, Nosana refunded $0.078, so the final cost of this first run was $0.01.

### What was learned

- Nosana rejected the first try with a 20 minute timeout: "Credit-paid jobs must have a timeout of at least 3000 seconds". That deployment (`91Eu9ADe7BMVxABRkKFDZGhivuBcUBqWNsMX9QAc3Zc6`) never got a GPU and was stopped. The module now uses a default timeout of 60 minutes and rejects anything below 50 minutes before calling Nosana.
- Startup from `POST /deployments` to a model that answers took about 2 minutes 15 seconds.
- Qwen 3.5 9B extracted every field correctly on 2 of the 3 samples.

### Cleanup

Both deployments are STOPPED with 0 active jobs (checked at 08:40 MST). Nothing is left running.
