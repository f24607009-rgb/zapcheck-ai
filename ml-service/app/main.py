"""ZapCheck ML service.

Endpoints:
  GET  /health            - is the service alive?
  GET  /forecast/metrics  - test scores of all trained models
  POST /forecast/predict  - forecast the next days of electricity use
"""

import json
from datetime import date

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app import forecast as fc

app = FastAPI(
    title="ZapCheck ML Service",
    description="Neural network part of ZapCheck: forecasting and meter digit reading.",
    version="0.2.0",
)

# Let the website (port 3000) call this service (port 8000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ForecastRequest(BaseModel):
    daily_kwh: list[float] = Field(
        min_length=30, description="Units used per day, oldest first (at least 30 days)."
    )
    last_date: date = Field(description="The date of the LAST value in daily_kwh.")
    horizon: int = Field(30, ge=1, le=60, description="How many days to forecast.")


@app.get("/health")
def health() -> dict:
    """Return a simple message to show the service is alive."""
    return {"status": "ok", "service": "zapcheck-ml", "version": "0.2.0"}


@app.get("/forecast/metrics")
def forecast_metrics() -> dict:
    """Return the test scores saved by app.train."""
    path = fc.MODELS_DIR / "metrics.json"
    if not path.exists():
        raise HTTPException(status_code=503, detail="Run python -m app.train first.")
    return json.loads(path.read_text())


@app.post("/forecast/predict")
def forecast_predict(body: ForecastRequest) -> dict:
    """Forecast the next days with the MLP and the LSTM."""
    try:
        return fc.forecast_next_days(body.daily_kwh, body.last_date, body.horizon)
    except fc.ModelsNotTrainedError as error:
        raise HTTPException(status_code=503, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))