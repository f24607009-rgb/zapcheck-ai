import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.data import build_dataset
from app.forecast import MODELS_DIR, build_inputs
from app.main import app

client = TestClient(app)
models_ready = (MODELS_DIR / "mlp.pt").exists() and (MODELS_DIR / "lstm.pt").exists()


def test_inference_features_match_training_features():
    """The forecast code must build the SAME inputs as the training code."""
    index = pd.date_range("2008-01-01", periods=220, freq="D")
    rng = np.random.default_rng(1)
    series = pd.Series(10 + np.sin(np.arange(220) / 3) + rng.normal(0, 0.2, 220), index=index)

    ds = build_dataset(series)
    scaled = (series.to_numpy() - ds.mu) / ds.sd
    target_date = pd.Timestamp(ds.dates["test"][-1])
    i = series.index.get_loc(target_date)

    row, seq = build_inputs(scaled[:i], series.index[:i], target_date)
    assert np.allclose(row, ds.x_mlp["test"][-1], atol=1e-5)
    assert np.allclose(seq, ds.x_seq["test"][-1], atol=1e-5)


@pytest.mark.skipif(not models_ready, reason="train the models first")
def test_predict_returns_requested_number_of_days():
    body = {"daily_kwh": [5.0 + (i % 7) * 0.3 for i in range(60)], "last_date": "2026-11-28", "horizon": 30}
    response = client.post("/forecast/predict", json=body)
    assert response.status_code == 200
    data = response.json()
    assert len(data["dates"]) == 30
    assert len(data["mlp_daily_kwh"]) == 30
    assert data["mlp_total_units"] > 0


def test_predict_rejects_short_history():
    body = {"daily_kwh": [1.0] * 10, "last_date": "2026-11-28"}
    assert client.post("/forecast/predict", json=body).status_code == 422