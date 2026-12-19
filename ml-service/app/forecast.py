"""Use the trained MLP and LSTM to forecast the next days of electricity use.

The networks were trained on the UCI household, which uses far more power
than a typical home in Pakistan. To make the forecast fit ANY household,
we scale each user's days with the user's OWN average and spread first,
ask the network, and then scale the answer back to the user's units.
"""

import json
import time
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
import torch

from app.data import HISTORY, SEQ_LEN, calendar_features
from app.models import MLP, LSTMNet

MODELS_DIR = Path(__file__).resolve().parents[1] / "models"


class ModelsNotTrainedError(RuntimeError):
    """Raised when the trained model files are missing."""


@lru_cache(maxsize=1)
def load_models():
    """Load the saved networks once, then reuse them (fast later calls)."""
    meta_file = MODELS_DIR / "meta.json"
    mlp_file = MODELS_DIR / "mlp.pt"
    lstm_file = MODELS_DIR / "lstm.pt"
    if not (meta_file.exists() and mlp_file.exists() and lstm_file.exists()):
        raise ModelsNotTrainedError("Trained models not found. Run: python -m app.train")

    meta = json.loads(meta_file.read_text())
    mlp = MLP(n_inputs=meta["n_mlp_inputs"])
    mlp.load_state_dict(torch.load(mlp_file, weights_only=True))
    lstm = LSTMNet(n_inputs=meta["n_seq_inputs"])
    lstm.load_state_dict(torch.load(lstm_file, weights_only=True))
    mlp.eval()
    lstm.eval()
    return mlp, lstm


def build_inputs(z_history: np.ndarray, dates: pd.DatetimeIndex, target_date: pd.Timestamp):
    """Make the MLP row and the LSTM window for ONE day.

    This must match app.data.build_dataset exactly (a test checks it).
    """
    window = z_history[-HISTORY:]
    cal_window = calendar_features(dates[-HISTORY:])
    cal_target = calendar_features(pd.DatetimeIndex([target_date]))[0]

    last7 = window[-7:]
    mlp_row = np.concatenate([last7, [last7.mean(), window.mean()], cal_target])
    seq = np.concatenate([window[-SEQ_LEN:, None], cal_window[-SEQ_LEN:]], axis=1)
    return mlp_row.astype(np.float32), seq.astype(np.float32)


def forecast_next_days(daily_kwh: list, last_date, horizon: int = 30) -> dict:
    """Predict the next `horizon` days with both networks (day by day)."""
    started = time.perf_counter()
    mlp, lstm = load_models()

    values = np.asarray(daily_kwh, dtype=float)
    if len(values) < HISTORY:
        raise ValueError(f"Need at least {HISTORY} days of history.")

    recent = values[-90:]
    level = float(recent.mean())
    spread = max(float(recent.std()), 0.1 * level, 1e-6)  # never divide by ~0
    z = (values - level) / spread

    end = pd.Timestamp(last_date)
    past_dates = pd.date_range(end=end, periods=len(values), freq="D")
    future_dates = pd.date_range(end + pd.Timedelta(days=1), periods=horizon, freq="D")

    result = {}
    for name, model in (("mlp", mlp), ("lstm", lstm)):
        history = z.copy()
        history_dates = past_dates
        predictions = []
        for day in future_dates:
            row, seq = build_inputs(history, history_dates, day)
            x = torch.from_numpy(row if name == "mlp" else seq).unsqueeze(0)
            with torch.no_grad():
                p = model(x).item()
            predictions.append(p)
            history = np.append(history, p)  # feed the prediction back in
            history_dates = history_dates.append(pd.DatetimeIndex([day]))
        result[name] = np.clip(np.array(predictions) * spread + level, 0, None)

    return {
        "dates": [d.strftime("%Y-%m-%d") for d in future_dates],
        "mlp_daily_kwh": [round(float(v), 3) for v in result["mlp"]],
        "lstm_daily_kwh": [round(float(v), 3) for v in result["lstm"]],
        "mlp_total_units": round(float(result["mlp"].sum()), 1),
        "lstm_total_units": round(float(result["lstm"].sum()), 1),
        "recent_average_kwh_per_day": round(level, 3),
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
    }