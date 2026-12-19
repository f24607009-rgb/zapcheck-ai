"""Data preparation for the ZapCheck forecast models.

Steps:
  1. Read the UCI household power file (one row per minute).
  2. Turn it into one number per day: kWh (units) used that day.
  3. Build input features for the MLP and input windows for the LSTM.
  4. Split the days in time order: train, validation, test.
"""

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

RAW_FILE = (
    Path(__file__).resolve().parents[1] / "data" / "raw" / "household_power_consumption.txt"
)

HISTORY = 30  # we need 30 earlier days to build the features of one day
SEQ_LEN = 14  # the LSTM looks at the last 14 days
TRAIN_FRACTION = 0.70
VAL_FRACTION = 0.15  # the rest (15%) is the test set


def load_daily_kwh(path: Path = RAW_FILE, min_minutes: int = 1000) -> pd.Series:
    """Read the UCI file and return a Series: date -> kWh used that day.

    The file has one row per minute and some values are '?' (missing).
    Average power (kW) x 24 hours = kWh for the day. Using the average
    of the minutes we have keeps missing minutes from lowering the total.
    """
    df = pd.read_csv(
        path,
        sep=";",
        usecols=["Date", "Global_active_power"],
        na_values=["?"],
        dtype={"Date": str},
    )
    df["Date"] = pd.to_datetime(df["Date"], format="%d/%m/%Y")

    grouped = df.groupby("Date")["Global_active_power"]
    daily = grouped.mean() * 24.0
    minutes_seen = grouped.count()

    daily = daily[minutes_seen >= min_minutes]  # drop days with too much missing data
    daily = daily.asfreq("D")  # make every calendar day appear (missing = NaN)
    daily = daily.interpolate(limit=10, limit_area="inside")  # fill short gaps only
    daily.name = "kwh"
    return daily


def calendar_features(dates: pd.DatetimeIndex) -> np.ndarray:
    """Day of week and month as sin/cos pairs, so Sunday is close to Monday."""
    dow = dates.day_of_week.to_numpy()
    month = dates.month.to_numpy() - 1
    return np.stack(
        [
            np.sin(2 * np.pi * dow / 7),
            np.cos(2 * np.pi * dow / 7),
            np.sin(2 * np.pi * month / 12),
            np.cos(2 * np.pi * month / 12),
        ],
        axis=1,
    )


@dataclass
class Dataset:
    """Everything the training code needs, already split by time."""

    mu: float  # mean of the training days (used for scaling)
    sd: float  # standard deviation of the training days
    dates: dict  # split name -> array of target dates
    y_kwh: dict  # split name -> real kWh (not scaled)
    prev_kwh: dict  # split name -> kWh of the day before (for the baseline)
    x_mlp: dict  # split name -> table features for the MLP
    x_seq: dict  # split name -> windows for the LSTM
    y: dict  # split name -> scaled target


def build_dataset(daily: pd.Series) -> Dataset:
    """Turn the daily series into train / validation / test arrays."""
    values = daily.to_numpy(dtype=float)
    n = len(values)
    cal = calendar_features(daily.index)

    split_train = int(n * TRAIN_FRACTION)
    split_val = int(n * (TRAIN_FRACTION + VAL_FRACTION))

    # Scale using the TRAIN days only, so the test days cannot leak into training.
    mu = float(np.nanmean(values[:split_train]))
    sd = float(np.nanstd(values[:split_train]))
    scaled = (values - mu) / sd

    names = ("train", "val", "test")
    store = {k: {"d": [], "y_kwh": [], "prev": [], "xm": [], "xs": [], "y": []} for k in names}

    for i in range(HISTORY, n):
        window = scaled[i - HISTORY : i]
        if np.isnan(window).any() or np.isnan(scaled[i]):
            continue  # skip days that touch a long gap

        part = "train" if i < split_train else "val" if i < split_val else "test"

        last7 = window[-7:]
        mlp_row = np.concatenate([last7, [last7.mean(), window.mean()], cal[i]])
        seq = np.concatenate(
            [window[-SEQ_LEN:, None], cal[i - SEQ_LEN : i]], axis=1
        )  # shape (SEQ_LEN, 5)

        s = store[part]
        s["d"].append(daily.index[i])
        s["y_kwh"].append(values[i])
        s["prev"].append(values[i - 1])
        s["xm"].append(mlp_row)
        s["xs"].append(seq)
        s["y"].append(scaled[i])

    def pack(key, dtype=np.float32):
        return {k: np.asarray(store[k][key], dtype=dtype) for k in names}

    return Dataset(
        mu=mu,
        sd=sd,
        dates={k: np.asarray(store[k]["d"]) for k in names},
        y_kwh=pack("y_kwh", np.float64),
        prev_kwh=pack("prev", np.float64),
        x_mlp=pack("xm"),
        x_seq=pack("xs"),
        y=pack("y"),
    )