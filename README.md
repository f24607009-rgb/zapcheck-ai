# ZapCheck

An electricity monitoring web app for Pakistani households. It reads the meter, saves dated readings, estimates the bill like an IESCO bill, and **forecasts the next 30 days of use with neural networks (MLP and LSTM)**. Semester project for *Artificial Neural Networks and Deep Learning (CS380)*.

## Features

| Feature | What it does |
|---|---|
| Smart Meter Reading | Photo of the meter, the AI reads the number, you confirm it, and it is saved with a date. Shows units, days, units per day, a high-use warning and a 30-day projection |
| Bill estimator | Itemized estimate for an unprotected IESCO domestic bill (energy, fixed charge per kW, fuel surcharge, quarterly adjustment, duty, GST). Checked against a real bill within Rs 1 |
| Forecast | MLP and LSTM neural networks (PyTorch) predict the next 30 days of units, and the page shows the estimated bill |
| Bill analysis | Compare a bill with the expected amount. Upload a bill photo or type the numbers |
| Tariffs | The tariff slabs and charges are stored in the database and can be edited |
| Chatbot | Ask questions about your bill |

## Architecture

```mermaid
flowchart LR
  U[User browser] --> W["Website (React, port 3000)"]
  W --> A["API (Node + Express, port 8080)"]
  W --> M["ML service (FastAPI + PyTorch, port 8000)"]
  A --> D[("PostgreSQL")]
  A --> G["Groq API (photo reading, chatbot)"]
  M --> F[("Trained models: models/*.pt")]
  UCI[("UCI household dataset")] -. training .-> M
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## How the project meets the course requirements

| Requirement | Where to look |
|---|---|
| 1. Multiple data sources | UCI sensor data (training), meter and bill photos, tariff database, saved readings, Groq API |
| 1. Deep learning models | `ml-service/app/models.py` (MLP and LSTM in PyTorch), `ml-service/app/train.py` |
| 1. Scales with data and input size | `ml-service/app/experiments.py`, figure `ml-service/models/figures/scalability.png` |
| 1. Output shown with minimal delay | The Forecast page answers in about 50 ms |
| 2. Trade-offs (speed, accuracy, memory) | `experiments.py`: tuning, resource use, `models/experiments.json`, `models/figures/tuning.png` |
| 2. Accuracy and anomaly detection | `models/metrics.json`, `models/figures/confusion_matrices.png` |
| 3. Modular and maintainable | Separate website, API and ML service. Small files with one job each |
| 3. Customized outputs | Forecast page, Smart Meter page, itemized bill |
| 4. Version control | This GitHub repository and its commit history |
| 4. Deep learning framework | PyTorch |
| 4. Testing and documentation | `pytest` (11 tests), Node tests (9 tests), this README, CHANGELOG, docs |

## Results

Forecast of the next day's units on the **test days** (the UCI household, units per day). Lower is better.

| Model | MAE | RMSE |
|---|---|---|
| Baseline (yesterday) | 4.356 | 6.326 |
| Linear Regression | 4.108 | 5.435 |
| **MLP** | **3.835** | **5.157** |
| LSTM | 3.965 | 5.184 |

Spike detection (10% injected spikes in the test days): the MLP forecast finds 10 of 19 spikes (F1 0.62), the baseline finds 7 of 19 (F1 0.48).

## Setup

You need: **Node.js 20 or newer**, **pnpm 9**, **Python 3.13**, a **PostgreSQL** database (a free Neon database works), and a **Groq API key**.

### 1. Install the website and API

```powershell
pnpm install
```

### 2. Settings

Copy `artifacts/api-server/.env.example` to `artifacts/api-server/.env` and fill in your values.

### 3. Create the database tables and tariff data

```powershell
$line = Get-Content artifacts\api-server\.env | Where-Object { $_ -like "DATABASE_URL=*" }
$env:DATABASE_URL = $line.Substring(13)
pnpm --filter @workspace/db run push
pnpm --filter @workspace/scripts exec tsx ./src/seed-tariffs.ts
```

### 4. Set up the ML service

```powershell
cd ml-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Download the dataset from https://archive.ics.uci.edu/dataset/235 and extract `household_power_consumption.txt` into `ml-service/data/raw/`. Then train the models and run the experiments:

```powershell
python -m app.train
python -m app.experiments
```

(The trained models are already included in `ml-service/models`, so this step is only needed to reproduce the results.)

### 5. Run all three servers (three terminals)

| Terminal | Folder | Command |
|---|---|---|
| 1 | `artifacts/api-server` | `pnpm run dev` |
| 2 | `artifacts/billsmart` | `pnpm run dev` |
| 3 | `ml-service` (with `.venv` active) | `uvicorn app.main:app --reload --port 8000` |

Open http://localhost:3000

## Tests

```powershell
cd ml-service
pytest
```

```powershell
pnpm --filter @workspace/api-server test
```

## Project structure

```text
artifacts/
  billsmart/     React website
  api-server/    Node API: login, bills, meter readings, tariffs, bill calculator
lib/
  db/            Database tables (Drizzle)
  api-*/         Shared API types
ml-service/
  app/           data.py, models.py, train.py, forecast.py, experiments.py, main.py
  tests/         pytest tests
  models/        Trained models, scores and figures
scripts/         Tariff seed script
docs/            Architecture notes
```

## Limitations

- The networks were trained on one French household (UCI data). Each forecast is scaled to the user's own average use, but this is not the same as training on Pakistani homes.
- Daily use of one home is very random, so the forecast error cannot become small. More training data did not reduce the error in our tests.
- The bill estimator supports **unprotected** IESCO domestic consumers only. FFCA and arrears are not predicted. The user can type them in.
- Reading a meter from a photo uses a ready-made vision AI model. It was not evaluated separately, and the user must confirm the number.
- Tariff rates came from tariff websites that repeat the NEPRA notification and were checked against one real bill. They can be edited in the database.

## Dataset and references

- Dua, D. and Graff, C. (2019). UCI Machine Learning Repository, *Individual household electric power consumption*. https://doi.org/10.24432/C58K54
- Hochreiter, S. and Schmidhuber, J. (1997). Long Short-Term Memory. *Neural Computation* 9(8).
- Paszke, A. et al. (2019). PyTorch: An Imperative Style, High-Performance Deep Learning Library. NeurIPS.