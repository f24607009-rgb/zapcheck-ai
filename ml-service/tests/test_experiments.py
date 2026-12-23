import numpy as np

from app.experiments import confusion_counts, inject_anomalies, prf


def test_inject_anomalies_is_repeatable_and_makes_spikes():
    y = np.full(500, 10.0)
    observed_1, truth_1 = inject_anomalies(y, seed=1)
    observed_2, truth_2 = inject_anomalies(y, seed=1)
    assert np.array_equal(observed_1, observed_2)
    assert 0.05 < truth_1.mean() < 0.15
    assert (observed_1[truth_1] >= 15.0).all()  # spikes are at least 1.5 times higher
    assert (observed_1[~truth_1] == 10.0).all()  # normal days are not changed


def test_confusion_counts_and_scores():
    truth = np.array([True, True, False, False, False])
    flagged = np.array([True, False, True, False, False])
    counts = confusion_counts(truth, flagged)
    assert counts == {"TP": 1, "FP": 1, "FN": 1, "TN": 2}
    scores = prf(counts)
    assert scores["precision"] == 0.5
    assert scores["recall"] == 0.5
    assert scores["F1"] == 0.5


def test_prf_handles_no_detections():
    counts = {"TP": 0, "FP": 0, "FN": 3, "TN": 10}
    assert prf(counts)["F1"] == 0.0