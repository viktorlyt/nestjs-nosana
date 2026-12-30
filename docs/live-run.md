# Live run on Nosana

Date: 2026-12-30, 08:34 to 08:40 (Calgary time, MST).

This is one end-to-end run of the example app `examples/invoice-extractor` against the real Nosana API, using the `NosanaService` from this repo.

## Setup

| Item | Value |
| --- | --- |
| Credit balance before | $5.00 |
| Template | `qwen-9b` (Nosana official template, Ollama `docker.io/ollama/ollama:0.35.1`) |
| Model | `qwen3.5:9b` |
| Market | NVIDIA 3080 (`7RepDm4Xt9k6qV5oiSHvi8oBoty4Q2tfBGnCYjFLj6vA`), $0.0873 per hour, 10 GB |
| Why this market | `auto` picks the cheapest premium market with enough GPU memory for the template (9 GB). The cheaper 3060, 4060 and 3070 markets have 8 GB. |
| Strategy | SIMPLE, timeout 60 minutes |
| Deployment | `42k167oyaKJV4y8TgoS9zVnoyMCSg8WHwYn2DLxxN9w2` |

## Timeline

| Time (MST) | Event |
| --- | --- |
| 08:34:40 | `POST /deployments` created and started the deployment |
| 08:36:54 | Deployment RUNNING, endpoint online, model answering. Startup took 135 seconds. |
| 08:36:57 | `POST /extract` with `sample-invoice-1`: HTTP 200 in 99.8 s (first request, includes model warm-up) |
| 08:38:37 | `POST /extract` with `sample-invoice-2`: HTTP 502 after 47.5 s, the model answer was not valid JSON |
| 08:39:25 | `POST /extract` with `sample-invoice-3`: HTTP 200 in 43.6 s |
| 08:40:08 | `POST /deployments/:id/stop` |
| 08:40:20 | Deployment status STOPPED, 0 active jobs |

## Results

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

This is the receipt from "Blue Heron Cafe". The model used about 2,600 to 3,500 completion tokens per document, most likely for reasoning, so this answer was probably cut off before the JSON was complete. This is a known limit of the prototype. Turning off model reasoning and setting a token limit is planned for milestone 1.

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

## Cost

Nosana recorded one debit of $0.088 for this deployment. That is about one hour of the 3080 market, although the deployment ran for about 5.5 minutes. After the stop, the balance showed $0.088 as reserved and $0.00 settled.

## What was learned

- Nosana rejected the first try with a 20 minute timeout: "Credit-paid jobs must have a timeout of at least 3000 seconds". That deployment (`91Eu9ADe7BMVxABRkKFDZGhivuBcUBqWNsMX9QAc3Zc6`) never got a GPU and was stopped. The module now uses a default timeout of 60 minutes and rejects anything below 50 minutes before calling Nosana.
- Startup from `POST /deployments` to a model that answers took about 2 minutes 15 seconds.
- Qwen 3.5 9B extracted every field correctly on 2 of the 3 samples.

## Cleanup

Both deployments are STOPPED with 0 active jobs (checked at 08:40 MST). Nothing is left running.
