"""Train and compare: Baseline, Linear Regression, MLP and LSTM.

Run from the ml-service folder:
    python -m app.train
"""

import json
import time
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")  # draw graphs into files, no window needed
import matplotlib.pyplot as plt
import numpy as np
import torch
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error
from torch import nn

from app.data import SEQ_LEN, Dataset, build_dataset, load_daily_kwh
from app.models import MLP, LSTMNet, count_parameters

MODELS_DIR = Path(__file__).resolve().parents[1] / "models"
FIGURES_DIR = MODELS_DIR / "figures"
SEED = 42


def fit(model, x_train, y_train, x_val, y_val, epochs=300, lr=1e-3, batch=64, patience=25):
    """Train with Adam + MSE. Stop early when validation loss stops improving."""
    optimizer = torch.optim.Adam(model.parameters(), lr=lr)
    loss_fn = nn.MSELoss()
    xt, yt = torch.from_numpy(x_train), torch.from_numpy(y_train)
    xv, yv = torch.from_numpy(x_val), torch.from_numpy(y_val)

    best_val, best_state, wait = float("inf"), None, 0
    history = {"train": [], "val": []}

    for epoch in range(epochs):
        model.train()
        order = torch.randperm(len(xt))
        total = 0.0
        for start in range(0, len(xt), batch):
            idx = order[start : start + batch]
            optimizer.zero_grad()
            loss = loss_fn(model(xt[idx]), yt[idx])
            loss.backward()  # backpropagation
            optimizer.step()
            total += loss.item() * len(idx)

        model.eval()
        with torch.no_grad():
            val_loss = loss_fn(model(xv), yv).item()
        history["train"].append(total / len(xt))
        history["val"].append(val_loss)

        if val_loss < best_val - 1e-5:
            best_val, wait = val_loss, 0
            best_state = {k: v.clone() for k, v in model.state_dict().items()}
        else:
            wait += 1
            if wait >= patience:
                break

    model.load_state_dict(best_state)
    history["best_epoch"] = int(np.argmin(history["val"])) + 1
    return history


def score(y_true, y_pred):
    """MAE and RMSE in kWh per day (lower is better)."""
    return {
        "MAE": float(mean_absolute_error(y_true, y_pred)),
        "RMSE": float(np.sqrt(mean_squared_error(y_true, y_pred))),
    }


def predict_torch(model, x, ds: Dataset):
    """Predict, convert back to kWh, and measure the speed per prediction."""
    model.eval()
    tensor = torch.from_numpy(x)
    start = time.perf_counter()
    with torch.no_grad():
        out = model(tensor).numpy()
    ms_each = (time.perf_counter() - start) * 1000 / len(x)
    return out * ds.sd + ds.mu, ms_each


def plot_all(ds: Dataset, preds: dict, histories: dict, results: dict):
    FIGURES_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Learning curves
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.5))
    for ax, name in zip(axes, ("MLP", "LSTM")):
        h = histories[name]
        ax.plot(h["train"], label="train")
        ax.plot(h["val"], label="validation")
        ax.axvline(h["best_epoch"] - 1, color="gray", linestyle="--", label="best epoch")
        ax.set_title(f"{name} learning curve")
        ax.set_xlabel("epoch")
        ax.set_ylabel("MSE loss")
        ax.legend()
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "learning_curves.png", dpi=150)
    plt.close(fig)

    # 2. Predictions vs real (last 60 test days)
    fig, ax = plt.subplots(figsize=(10, 4))
    dates = ds.dates["test"][-60:]
    ax.plot(dates, ds.y_kwh["test"][-60:], label="real", color="black", linewidth=2)
    for name in ("Baseline (yesterday)", "MLP", "LSTM"):
        ax.plot(dates, preds[name][-60:], label=name, alpha=0.8)
    ax.set_title("Daily electricity use: real vs predicted (last 60 test days)")
    ax.set_ylabel("kWh per day")
    ax.legend()
    fig.autofmt_xdate()
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "test_predictions.png", dpi=150)
    plt.close(fig)

    # 3. Error comparison
    names = list(results)
    fig, ax = plt.subplots(figsize=(8, 3.8))
    x = np.arange(len(names))
    ax.bar(x - 0.2, [results[n]["MAE"] for n in names], 0.4, label="MAE")
    ax.bar(x + 0.2, [results[n]["RMSE"] for n in names], 0.4, label="RMSE")
    ax.set_xticks(x)
    ax.set_xticklabels(names, rotation=15)
    ax.set_ylabel("error (kWh per day), lower is better")
    ax.set_title("Model comparison on the test set")
    ax.legend()
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "model_comparison.png", dpi=150)
    plt.close(fig)


def main():
    torch.manual_seed(SEED)
    np.random.seed(SEED)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    print("Loading data (this can take about 30 seconds)...")
    daily = load_daily_kwh()
    ds = build_dataset(daily)
    print(
        f"Days: {len(daily)} | train {len(ds.y['train'])}, "
        f"val {len(ds.y['val'])}, test {len(ds.y['test'])}"
    )

    results, preds, histories = {}, {}, {}

    # --- Baseline 1: tomorrow = today ---
    preds["Baseline (yesterday)"] = ds.prev_kwh["test"]
    results["Baseline (yesterday)"] = score(ds.y_kwh["test"], preds["Baseline (yesterday)"])

    # --- Baseline 2: Linear Regression ---
    linear = LinearRegression().fit(ds.x_mlp["train"], ds.y["train"])
    start = time.perf_counter()
    lin_out = linear.predict(ds.x_mlp["test"]) * ds.sd + ds.mu
    lin_ms = (time.perf_counter() - start) * 1000 / len(lin_out)
    preds["Linear Regression"] = lin_out
    results["Linear Regression"] = score(ds.y_kwh["test"], lin_out)
    results["Linear Regression"].update(ms_per_prediction=lin_ms, parameters=ds.x_mlp["train"].shape[1] + 1)
    joblib.dump(linear, MODELS_DIR / "linear.joblib")

    # --- MLP ---
    print("Training MLP...")
    mlp = MLP(n_inputs=ds.x_mlp["train"].shape[1])
    t0 = time.perf_counter()
    histories["MLP"] = fit(mlp, ds.x_mlp["train"], ds.y["train"], ds.x_mlp["val"], ds.y["val"])
    train_s = time.perf_counter() - t0
    preds["MLP"], ms = predict_torch(mlp, ds.x_mlp["test"], ds)
    results["MLP"] = score(ds.y_kwh["test"], preds["MLP"])
    results["MLP"].update(ms_per_prediction=ms, parameters=count_parameters(mlp), train_seconds=train_s)
    torch.save(mlp.state_dict(), MODELS_DIR / "mlp.pt")

    # --- LSTM ---
    print("Training LSTM...")
    lstm = LSTMNet(n_inputs=ds.x_seq["train"].shape[2])
    t0 = time.perf_counter()
    histories["LSTM"] = fit(lstm, ds.x_seq["train"], ds.y["train"], ds.x_seq["val"], ds.y["val"])
    train_s = time.perf_counter() - t0
    preds["LSTM"], ms = predict_torch(lstm, ds.x_seq["test"], ds)
    results["LSTM"] = score(ds.y_kwh["test"], preds["LSTM"])
    results["LSTM"].update(ms_per_prediction=ms, parameters=count_parameters(lstm), train_seconds=train_s)
    torch.save(lstm.state_dict(), MODELS_DIR / "lstm.pt")

    # --- Save everything the API will need later ---
    meta = {
        "mu": ds.mu,
        "sd": ds.sd,
        "seq_len": SEQ_LEN,
        "n_mlp_inputs": int(ds.x_mlp["train"].shape[1]),
        "n_seq_inputs": int(ds.x_seq["train"].shape[2]),
        "best_epoch": {k: histories[k]["best_epoch"] for k in histories},
    }
    (MODELS_DIR / "meta.json").write_text(json.dumps(meta, indent=2))
    (MODELS_DIR / "metrics.json").write_text(json.dumps(results, indent=2))
    plot_all(ds, preds, histories, results)

    print("\nTEST RESULTS (kWh per day, lower is better)")
    print(f"{'Model':<22}{'MAE':>8}{'RMSE':>8}")
    for name, r in results.items():
        print(f"{name:<22}{r['MAE']:>8.3f}{r['RMSE']:>8.3f}")
    print(f"\nGraphs saved in: {FIGURES_DIR}")


if __name__ == "__main__":
    main()