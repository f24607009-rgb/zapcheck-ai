"""The two neural networks used for forecasting (PyTorch)."""

import torch
from torch import nn


class MLP(nn.Module):
    """Feed-forward network: input -> hidden layers with ReLU -> 1 output."""

    def __init__(self, n_inputs: int, hidden: tuple = (64, 32), dropout: float = 0.1):
        super().__init__()
        layers = []
        previous = n_inputs
        for size in hidden:
            layers += [nn.Linear(previous, size), nn.ReLU(), nn.Dropout(dropout)]
            previous = size
        layers.append(nn.Linear(previous, 1))
        self.net = nn.Sequential(*layers)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x).squeeze(-1)


class LSTMNet(nn.Module):
    """LSTM reads the last days one by one, then a Linear layer gives the answer."""

    def __init__(self, n_inputs: int, hidden: int = 32, layers: int = 1):
        super().__init__()
        self.lstm = nn.LSTM(n_inputs, hidden, num_layers=layers, batch_first=True)
        self.head = nn.Linear(hidden, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out, _ = self.lstm(x)
        return self.head(out[:, -1, :]).squeeze(-1)


def count_parameters(model: nn.Module) -> int:
    """Number of weights the model has (a simple measure of its size)."""
    return sum(p.numel() for p in model.parameters())