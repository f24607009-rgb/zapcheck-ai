# Architecture

ZapCheck has three parts that talk through HTTP. Each part can be changed or replaced without touching the others.

| Part | Technology | Job |
|---|---|---|
| Website | React, Vite, Tailwind | Pages, forms, charts |
| API | Node, Express, Drizzle, PostgreSQL | Users, bills, saved meter readings, tariffs, bill calculator, photo reading |
| ML service | Python, FastAPI, PyTorch | Trained forecasting models and their API |

## Data flow

1. The user uploads a meter photo. The API sends it to a vision model (Groq) and returns the number.
2. The user checks the number and saves it. The API stores it in `meter_readings` with the date, the units since the last reading and the days between.
3. The bill is estimated by `iescoBill.ts` (a pure function with no database). The tariff numbers come from the database, so they can be edited.
4. On the Forecast page, the saved readings are turned into a daily series and sent to the ML service. The service returns 30 days of predictions from the MLP and the LSTM. The website then asks the API for the estimated bill of those units.

## ML pipeline (`ml-service/app`)

| File | Job |
|---|---|
| `data.py` | Reads the UCI file, makes one value per day (kWh), builds features, splits by time (70% train, 15% validation, 15% test), scales with the training days only |
| `models.py` | `MLP` and `LSTMNet` (PyTorch) |
| `train.py` | Trains with Adam and MSE loss, stops early on validation loss, compares with the baselines, saves models and graphs |
| `forecast.py` | Loads the saved models and forecasts day by day (each prediction is fed back as input) |
| `experiments.py` | Tuning, scalability, resource use and anomaly detection |
| `main.py` | FastAPI endpoints `/health`, `/forecast/metrics`, `/forecast/predict` |

Features of one day: the previous 7 days, the 7-day and 30-day averages, and day of week and month as sin and cos. The LSTM reads the previous 14 days.

## Design decisions

| Decision | Reason |
|---|---|
| Train on **daily** data, not monthly | The dataset has about 47 months but about 1,400 days. Too few months for a neural network |
| **Per-household scaling** at forecast time | The training home uses much more power than a Pakistani home. Each user's days are scaled with their own average and spread, then the answer is scaled back |
| Split by **time**, scale with **training days only** | Stops information from the future leaking into training |
| Keep the **small** MLP (3,009 weights) | Tuning a bigger network gave no better test error, and costs 3 times more |
| Bill calculation is **plain maths**, not a neural network | It is a fixed rule. A network would only add error |
| A test checks that forecast inputs equal training inputs | Prevents a silent mismatch between training and use |

## API of the ML service

| Method and path | Body | Answer |
|---|---|---|
| GET `/health` | none | Service status |
| GET `/forecast/metrics` | none | Test scores of all models |
| POST `/forecast/predict` | `daily_kwh` (at least 30 values), `last_date`, `horizon` (1 to 60) | Dates, MLP and LSTM daily values, totals, time taken |

## How to extend it

- **New tariff or new rates:** change the rows in the `tariffs` and `fixed_charges` tables (the Tariffs page lists them). No code change is needed for new numbers.
- **New forecasting model:** add a class in `models.py`, train it in `train.py`, and add it to `forecast.py`.
- **New experiment:** add a function in `experiments.py` and call it from `main()`.