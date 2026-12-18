# ZapCheck ML Service

Python service for the neural network part of ZapCheck, our Neural Networks and Deep Learning course project.

## What it will do
- Forecast next month's electricity units (Baseline, MLP, LSTM)
- Read meter digits with a CNN trained by us
- Compare our models with a ready-made vision model

## Setup
```powershell
cd ml-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

## Run the server
```powershell
uvicorn app.main:app --reload --port 8000
```
Then open http://localhost:8000/docs

## Run the tests
```powershell
pytest
```

## Folder guide
| Folder | Purpose |
|---|---|
| app/ | API code and model code |
| tests/ | Automatic tests |
| data/raw/ | Downloaded datasets (not saved in Git) |
| notebooks/ | Experiments and graphs |
| models/ | Saved trained models |