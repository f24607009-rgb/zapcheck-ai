import numpy as np
import pandas as pd

from app.data import HISTORY, SEQ_LEN, build_dataset


def make_series(days: int = 200) -> pd.Series:
    """A fake daily series with a weekly pattern."""
    index = pd.date_range("2008-01-01", periods=days, freq="D")
    values = 10 + 2 * np.sin(2 * np.pi * np.arange(days) / 7)
    return pd.Series(values, index=index, name="kwh")


def test_shapes_are_correct():
    ds = build_dataset(make_series())
    assert ds.x_mlp["train"].shape[1] == 13  # 7 lags + 2 averages + 4 calendar
    assert ds.x_seq["train"].shape[1:] == (SEQ_LEN, 5)
    assert len(ds.x_mlp["train"]) == len(ds.y["train"])


def test_split_is_in_time_order_without_leakage():
    ds = build_dataset(make_series())
    assert ds.dates["train"].max() < ds.dates["val"].min()
    assert ds.dates["val"].max() < ds.dates["test"].min()


def test_first_sample_starts_after_history():
    series = make_series()
    ds = build_dataset(series)
    assert ds.dates["train"].min() == series.index[HISTORY]


def test_days_after_a_long_gap_are_skipped():
    series = make_series()
    series.iloc[100:120] = np.nan  # a 20-day hole
    ds = build_dataset(series)
    all_dates = np.concatenate([ds.dates["train"], ds.dates["val"], ds.dates["test"]])
    hole_start, hole_end = series.index[100], series.index[120 + HISTORY - 1]
    assert not ((all_dates >= np.datetime64(hole_start)) & (all_dates <= np.datetime64(hole_end))).any()