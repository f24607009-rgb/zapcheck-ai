"""Experiments for the project report.

  1. Hyperparameter tuning (the best setting is chosen on VALIDATION data only)
  2. Scalability: training time and error vs data size, inference time vs batch size
     and vs window length
  3. Resource use: size, memory and speed of every model on the CPU
  4. Anomaly detection: spikes found with the forecast, shown as confusion matrices

Run from the ml-service folder (after python -m app.train):
    python -m app.experiments
"""

import json
import os
import time

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import psutil
import torch

from app.data import Dataset, build_dataset, load_daily_kwh
from app.forecast import load_models
from app.models import MLP, LSTMNet, count_parameters
from app.train import FIGURES_DIR, MODELS_DIR, SEED, fit, predict_torch, score

MLP_GRID = [(h, d) for h in [(16,), (32, 16), (64, 32), (128, 64)] for d in (0.0, 0.1, 0.3)]
LSTM_GRID = [(h, n) for h in (16, 32, 64) for n in (1, 2)]


# ── 1. Hyperparameter tuning ────────────────────────────────────────────────


def tune(ds: Dataset) -> dict:
    """Try several settings. Pick the best by VALIDATION MAE, then report the TEST score once."""
    runs = []

    def run(name, config, model, x_train, x_val, x_test):
        torch.manual_seed(SEED)
        t0 = time.perf_counter()
        fit(model, x_train, ds.y["train"], x_val, ds.y["val"])
        seconds = time.perf_counter() - t0
        val_pred, _ = predict_torch(model, x_val, ds)
        test_pred, _ = predict_torch(model, x_test, ds)
        val = score(ds.y_kwh["val"], val_pred)
        test = score(ds.y_kwh["test"], test_pred)
        runs.append(
            {
                "model": name,
                "config": config,
                "parameters": count_parameters(model),
                "val_MAE": val["MAE"],
                "val_RMSE": val["RMSE"],
                "test_MAE": test["MAE"],
                "test_RMSE": test["RMSE"],
                "train_seconds": seconds,
            }
        )

    for hidden, dropout in MLP_GRID:
        torch.manual_seed(SEED)
        model = MLP(ds.x_mlp["train"].shape[1], hidden=hidden, dropout=dropout)
        run("MLP", f"hidden={list(hidden)}, dropout={dropout}", model,
            ds.x_mlp["train"], ds.x_mlp["val"], ds.x_mlp["test"])

    for hidden, layers in LSTM_GRID:
        torch.manual_seed(SEED)
        model = LSTMNet(ds.x_seq["train"].shape[2], hidden=hidden, layers=layers)
        run("LSTM", f"hidden={hidden}, layers={layers}", model,
            ds.x_seq["train"], ds.x_seq["val"], ds.x_seq["test"])

    best = {}
    for name in ("MLP", "LSTM"):
        best[name] = min((r for r in runs if r["model"] == name), key=lambda r: r["val_MAE"])

    # Figure: model size vs validation error
    fig, ax = plt.subplots(figsize=(8, 4))
    for name, color in (("MLP", "#10b981"), ("LSTM", "#3b82f6")):
        pts = [r for r in runs if r["model"] == name]
        ax.scatter([r["parameters"] for r in pts], [r["val_MAE"] for r in pts], label=name, color=color)
        ax.scatter([best[name]["parameters"]], [best[name]["val_MAE"]], s=180,
                   facecolors="none", edgecolors="black")
    ax.set_xscale("log")
    ax.set_xlabel("number of weights (log scale)")
    ax.set_ylabel("validation MAE (kWh per day)")
    ax.set_title("Tuning: bigger is not always better (circles = chosen setting)")
    ax.legend()
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "tuning.png", dpi=150)
    plt.close(fig)

    return {"runs": runs, "best": best}


# ── 2. Scalability ──────────────────────────────────────────────────────────


def time_call(fn, repeats: int) -> float:
    """Average seconds per call."""
    fn()  # warm-up
    start = time.perf_counter()
    for _ in range(repeats):
        fn()
    return (time.perf_counter() - start) / repeats


def scalability(ds: Dataset) -> dict:
    out = {"training": [], "inference_batch": [], "lstm_window": []}
    n_train = len(ds.y["train"])

    # Training cost and error when we use 25%, 50%, 75%, 100% of the training days
    for fraction in (0.25, 0.5, 0.75, 1.0):
        k = int(n_train * fraction)
        for name in ("MLP", "LSTM"):
            torch.manual_seed(SEED)
            if name == "MLP":
                model = MLP(ds.x_mlp["train"].shape[1])
                xs = ds.x_mlp
            else:
                model = LSTMNet(ds.x_seq["train"].shape[2])
                xs = ds.x_seq
            t0 = time.perf_counter()
            history = fit(model, xs["train"][-k:], ds.y["train"][-k:], xs["val"], ds.y["val"])
            seconds = time.perf_counter() - t0
            pred, _ = predict_torch(model, xs["test"], ds)
            out["training"].append(
                {
                    "model": name,
                    "fraction": fraction,
                    "samples": k,
                    "train_seconds": seconds,
                    "epochs": len(history["train"]),
                    "test_MAE": score(ds.y_kwh["test"], pred)["MAE"],
                }
            )

    # Inference time for bigger and bigger batches (many users at once)
    mlp, lstm = load_models()
    n_mlp = ds.x_mlp["train"].shape[1]
    n_seq = ds.x_seq["train"].shape[2]
    seq_len = ds.x_seq["train"].shape[1]
    for batch in (1, 10, 100, 1000, 10000):
        repeats = 50 if batch <= 100 else 5
        x_mlp = torch.randn(batch, n_mlp)
        x_seq = torch.randn(batch, seq_len, n_seq)
        with torch.no_grad():
            t_mlp = time_call(lambda: mlp(x_mlp), repeats)
            t_lstm = time_call(lambda: lstm(x_seq), repeats)
        out["inference_batch"].append(
            {
                "batch": batch,
                "mlp_ms_total": t_mlp * 1000,
                "lstm_ms_total": t_lstm * 1000,
                "mlp_ms_each": t_mlp * 1000 / batch,
                "lstm_ms_each": t_lstm * 1000 / batch,
            }
        )

    # Higher input complexity: longer windows for the LSTM (1000 samples each)
    for length in (7, 14, 28, 56, 112):
        x = torch.randn(1000, length, n_seq)
        with torch.no_grad():
            t = time_call(lambda: lstm(x), 5)
        out["lstm_window"].append({"window_days": length, "ms_per_1000_predictions": t * 1000})

    # Figure
    fig, axes = plt.subplots(1, 3, figsize=(14, 3.8))
    for name, color in (("MLP", "#10b981"), ("LSTM", "#3b82f6")):
        rows = [r for r in out["training"] if r["model"] == name]
        axes[0].plot([r["samples"] for r in rows], [r["train_seconds"] for r in rows], "o-", label=name, color=color)
    axes[0].set_xlabel("training days used")
    axes[0].set_ylabel("training time (seconds)")
    axes[0].set_title("Training cost grows with data")
    axes[0].legend()

    axes[1].loglog([r["batch"] for r in out["inference_batch"]], [r["mlp_ms_each"] for r in out["inference_batch"]], "o-", label="MLP", color="#10b981")
    axes[1].loglog([r["batch"] for r in out["inference_batch"]], [r["lstm_ms_each"] for r in out["inference_batch"]], "o-", label="LSTM", color="#3b82f6")
    axes[1].set_xlabel("batch size (predictions at once)")
    axes[1].set_ylabel("ms per prediction")
    axes[1].set_title("Batching makes each prediction cheaper")
    axes[1].legend()

    axes[2].plot([r["window_days"] for r in out["lstm_window"]], [r["ms_per_1000_predictions"] for r in out["lstm_window"]], "o-", color="#3b82f6")
    axes[2].set_xlabel("LSTM window length (days)")
    axes[2].set_ylabel("ms for 1000 predictions")
    axes[2].set_title("Longer input costs more time")
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "scalability.png", dpi=150)
    plt.close(fig)
    return out


# ── 3. Resource use ─────────────────────────────────────────────────────────


def resources(ds: Dataset) -> dict:
    mlp, lstm = load_models()
    linear = joblib.load(MODELS_DIR / "linear.joblib")
    process = psutil.Process(os.getpid())

    n_mlp = ds.x_mlp["train"].shape[1]
    n_seq = ds.x_seq["train"].shape[2]
    seq_len = ds.x_seq["train"].shape[1]

    out = {
        "environment": {
            "device": "cuda" if torch.cuda.is_available() else "cpu",
            "cpu_threads": torch.get_num_threads(),
            "torch_version": torch.__version__,
        },
        "models": {},
    }

    def measure(name, parameters, file_name, single_fn, batch_fn):
        t_single = time_call(single_fn, 200) * 1000
        before = process.memory_info().rss
        t_batch = time_call(batch_fn, 3) * 1000
        after = process.memory_info().rss
        out["models"][name] = {
            "parameters": parameters,
            "file_kb": os.path.getsize(MODELS_DIR / file_name) / 1024,
            "ms_single_prediction": t_single,
            "ms_each_in_batch_of_5000": t_batch / 5000,
            "memory_change_mb_batch_5000": (after - before) / 1024 / 1024,
        }

    x1 = torch.randn(1, n_mlp)
    x5k = torch.randn(5000, n_mlp)
    with torch.no_grad():
        measure("MLP", count_parameters(mlp), "mlp.pt", lambda: mlp(x1), lambda: mlp(x5k))

    s1 = torch.randn(1, seq_len, n_seq)
    s5k = torch.randn(5000, seq_len, n_seq)
    with torch.no_grad():
        measure("LSTM", count_parameters(lstm), "lstm.pt", lambda: lstm(s1), lambda: lstm(s5k))

    l1 = np.random.randn(1, n_mlp)
    l5k = np.random.randn(5000, n_mlp)
    measure("Linear Regression", n_mlp + 1, "linear.joblib", lambda: linear.predict(l1), lambda: linear.predict(l5k))
    return out


# ── 4. Anomaly detection ────────────────────────────────────────────────────


def inject_anomalies(y_kwh: np.ndarray, rate: float = 0.10, seed: int = SEED):
    """Make 10% of the days spikes (1.5 to 2.5 times higher). Returns (observed, truth)."""
    rng = np.random.default_rng(seed)
    truth = rng.random(len(y_kwh)) < rate
    factor = rng.uniform(1.5, 2.5, size=len(y_kwh))
    observed = np.where(truth, y_kwh * factor, y_kwh)
    return observed, truth


def confusion_counts(truth: np.ndarray, flagged: np.ndarray) -> dict:
    return {
        "TP": int((truth & flagged).sum()),
        "FP": int((~truth & flagged).sum()),
        "FN": int((truth & ~flagged).sum()),
        "TN": int((~truth & ~flagged).sum()),
    }


def prf(c: dict) -> dict:
    precision = c["TP"] / (c["TP"] + c["FP"]) if c["TP"] + c["FP"] else 0.0
    recall = c["TP"] / (c["TP"] + c["FN"]) if c["TP"] + c["FN"] else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"precision": precision, "recall": recall, "F1": f1}


def anomaly_detection(ds: Dataset) -> dict:
    """Flag a day as unusual when it is much HIGHER than the forecast made from the days before.

    The threshold is k x (spread of normal forecast errors). k is chosen on the validation
    days (with spikes injected there), then used once on the test days.
    """
    mlp, _ = load_models()
    forecasters = {
        "MLP forecast": {
            "val": predict_torch(mlp, ds.x_mlp["val"], ds)[0],
            "test": predict_torch(mlp, ds.x_mlp["test"], ds)[0],
        },
        "Baseline (yesterday)": {"val": ds.prev_kwh["val"], "test": ds.prev_kwh["test"]},
    }

    result = {}
    for name, preds in forecasters.items():
        spread = float(np.std(ds.y_kwh["val"] - preds["val"]))

        # choose k on validation
        obs_val, truth_val = inject_anomalies(ds.y_kwh["val"], seed=SEED + 1)
        best_k, best_f1 = 2.0, -1.0
        for k in (1.0, 1.5, 2.0, 2.5, 3.0):
            flagged = (obs_val - preds["val"]) > k * spread
            f1 = prf(confusion_counts(truth_val, flagged))["F1"]
            if f1 > best_f1:
                best_k, best_f1 = k, f1

        # one test run
        obs_test, truth_test = inject_anomalies(ds.y_kwh["test"], seed=SEED)
        flagged = (obs_test - preds["test"]) > best_k * spread
        counts = confusion_counts(truth_test, flagged)
        result[name] = {"k": best_k, "validation_F1": best_f1, "counts": counts, **prf(counts)}

    fig, axes = plt.subplots(1, 2, figsize=(9, 3.8))
    for ax, (name, r) in zip(axes, result.items()):
        c = r["counts"]
        matrix = np.array([[c["TN"], c["FP"]], [c["FN"], c["TP"]]])
        ax.imshow(matrix, cmap="Greens")
        for i in range(2):
            for j in range(2):
                ax.text(j, i, str(matrix[i, j]), ha="center", va="center", fontsize=16)
        ax.set_xticks([0, 1])
        ax.set_xticklabels(["predicted normal", "predicted spike"])
        ax.set_yticks([0, 1])
        ax.set_yticklabels(["really normal", "really spike"])
        ax.set_title(f"{name}\nprecision {r['precision']:.2f}, recall {r['recall']:.2f}, F1 {r['F1']:.2f}", fontsize=10)
    fig.tight_layout()
    fig.savefig(FIGURES_DIR / "confusion_matrices.png", dpi=150)
    plt.close(fig)
    return result


# ── Main ────────────────────────────────────────────────────────────────────


def main():
    FIGURES_DIR.mkdir(parents=True, exist_ok=True)
    print("Loading data...")
    ds = build_dataset(load_daily_kwh())

    print("1/4 Tuning (a few minutes)...")
    tuning = tune(ds)
    print("2/4 Scalability...")
    scale = scalability(ds)
    print("3/4 Resource use...")
    res = resources(ds)
    print("4/4 Anomaly detection...")
    anomaly = anomaly_detection(ds)

    (MODELS_DIR / "experiments.json").write_text(
        json.dumps({"tuning": tuning, "scalability": scale, "resources": res, "anomaly": anomaly}, indent=2)
    )

    print("\n=== 1. TUNING: best setting per model (chosen on validation) ===")
    for name, r in tuning["best"].items():
        print(f"{name}: {r['config']} | weights {r['parameters']} | val MAE {r['val_MAE']:.3f} | test MAE {r['test_MAE']:.3f} | test RMSE {r['test_RMSE']:.3f}")

    print("\n=== 2. SCALABILITY: training ===")
    for r in scale["training"]:
        print(f"{r['model']:<5} {int(r['fraction'] * 100):>3}% data ({r['samples']:>4} days): {r['train_seconds']:6.1f} s, {r['epochs']:>3} epochs, test MAE {r['test_MAE']:.3f}")
    print("--- inference per prediction (ms)")
    for r in scale["inference_batch"]:
        print(f"batch {r['batch']:>5}: MLP {r['mlp_ms_each']:.5f}   LSTM {r['lstm_ms_each']:.5f}")
    print("--- LSTM window length (ms for 1000 predictions)")
    for r in scale["lstm_window"]:
        print(f"{r['window_days']:>3} days: {r['ms_per_1000_predictions']:.1f}")

    print("\n=== 3. RESOURCES ===")
    print(res["environment"])
    for name, r in res["models"].items():
        print(f"{name:<18} weights {r['parameters']:>6} | file {r['file_kb']:.1f} KB | 1 prediction {r['ms_single_prediction']:.3f} ms | memory change {r['memory_change_mb_batch_5000']:.1f} MB")

    print("\n=== 4. ANOMALY DETECTION (test days, 10% spikes) ===")
    for name, r in anomaly.items():
        print(f"{name:<22} k={r['k']} {r['counts']} precision {r['precision']:.2f} recall {r['recall']:.2f} F1 {r['F1']:.2f}")
    print(f"\nGraphs saved in {FIGURES_DIR}")


if __name__ == "__main__":
    main()