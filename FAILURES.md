# FAILURES

Every failure of the plugin that we saw in our runs, each matched to a scenario in [PREDICTIONS.md](PREDICTIONS.md) (as committed at the interim) where one fits. The predictions are scored with a Brier score (Brier 1950): the mean of (probability − outcome)². Lower is better, and always guessing 0.5 scores 0.25.

**How this file is produced:** `python scripts/check_predictions.py` computes every measurable outcome from `runs/` and `traces/` and writes `failures/outcomes.json`. The table below copies that output. Each failure listed links to the trace line that shows it.

> Status: *template. It is filled in from the held-out runs on Saturday.*

## Brier score

| Prediction | p | Happened? | (p − o)² | Evidence |
|---|---|---|---|---|
| *(from scripts/check_predictions.py)* | | | | |

**Brier score:** *(value)* over *(n)* scored predictions. Conditional predictions whose condition never came up (P1.1, P2.4, P3.4, P4.1) are not scored, and each one is listed with the reason.

## Failures seen, mapped to scenarios

| # | What failed | Where (trace / run file) | Scenario it matches | Predicted? |
|---|---|---|---|---|
| F1 | | | | |

## Misses explained

For each prediction that scored badly (|p − o| ≥ 0.5), why it went the other way:

- *(prediction id): what we expected, what happened, and which feature of the plugin made the difference.*

## Failures with no matching scenario

- *(any failure that none of the four scenarios covers, and what new scenario it suggests)*
