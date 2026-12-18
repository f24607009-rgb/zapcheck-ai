"""ZapCheck ML service.

This small server will later hold:
  - the electricity forecast models (baseline, MLP, LSTM)
  - the CNN that reads meter digits
For now it only has a health check, so we know the setup works.
"""

from fastapi import FastAPI

app = FastAPI(
    title="ZapCheck ML Service",
    description="Neural network part of ZapCheck: forecasting and meter digit reading.",
    version="0.1.0",
)


@app.get("/health")
def health() -> dict:
    """Return a simple message to show the service is alive."""
    return {"status": "ok", "service": "zapcheck-ml", "version": "0.1.0"}