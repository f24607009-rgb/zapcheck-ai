# Changelog

All notable changes to ZapCheck are written here.

## [0.4.0] - 2026-12-24
### Added
- Experiments: hyperparameter tuning, scalability tests, resource measurements, anomaly detection with confusion matrices
- Unit tests for the bill calculator (9 tests)
- Root README, architecture notes and `.env.example`

## [0.3.0] - 2026-12-22
### Added
- Smart Meter page: photo reading, saved dated readings, units per day, high-use warning, 30-day projection, history chart
- Table and API routes for meter readings
- Forecast page can use saved meter readings and shows the estimated bill
### Changed
- Bill estimator rewritten to follow a real IESCO bill (fixed charge per kW, fuel surcharge, quarterly adjustment, electricity duty, GST)
- Tariff data replaced with the 2026 unprotected domestic tariff
- Groq model names can be set in `.env` (old models were retired)
- Meter photo instructions now keep decimal digits

## [0.2.0] - 2026-12-19
### Added
- ML service: data preparation, baseline, linear regression, MLP and LSTM, training and evaluation
- Forecast API and Forecast page

## [0.1.0] - 2026-12-17
### Added
- Project uploaded to a new repository
- `ml-service` folder with a health check and the first test