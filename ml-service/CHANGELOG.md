# Changelog

All notable changes to the ML service are written here.

## [0.3.0] - 2026-12-24
### Added
- `app/experiments.py`: tuning, scalability, resource use, anomaly detection
- Tests for the anomaly detection helpers

## [0.2.0] - 2026-12-19
### Added
- `app/data.py`, `app/models.py`, `app/train.py`: daily data, MLP, LSTM, baselines, graphs
- `app/forecast.py` and the `/forecast/predict` and `/forecast/metrics` endpoints
- Tests for data preparation and for matching training and forecast inputs

## [0.1.0] - 2026-12-17
### Added
- ml-service folder structure
- FastAPI app with /health endpoint
- First automatic test
- README and CHANGELOG