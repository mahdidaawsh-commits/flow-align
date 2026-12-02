# FlowAlign

**Exact timing comparisons for two independently retrieved streamflow records.**

[![GenVM checks](https://github.com/mahdidaawsh-commits/flow-align/actions/workflows/checks.yml/badge.svg)](https://github.com/mahdidaawsh-commits/flow-align/actions/workflows/checks.yml)
[Contract](contracts/flow_align.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

[StudioNet contract](https://explorer-studio.genlayer.com/address/0xe1EFCA2058082107C4966a549b955053830d7631) · [Proof journal](proofs/studionet.json) · [Hosted verification](https://github.com/mahdidaawsh-commits/flow-align/actions/runs/46977917366)

Two gauges on the same river can record different amounts of flow and different timing. FlowAlign divides each daily sequence by its own total, then finds the exact minimum average number of days needed to align those normalized distributions. It stores the ordered transport plan and exposes a lag gate other contracts can read.

```mermaid
flowchart LR
    U[USGS approved daily values for two gauges] --> L[Leader normalizes readings]
    U --> V[Validators fetch and normalize independently]
    L --> P[Compute exact transport plan]
    V --> Q[Rebuild exact transport plan]
    P --> E{Full agreement}
    Q --> E
    E --> S[Store alignment and lag masses]
    S --> G[Evaluate exact lag threshold]
```

## Evidence and consensus

Callers choose two USGS station IDs and 3–32 completed dates. The contract builds the official URLs and requests daily mean discharge in cubic feet per second. Each node independently requires exactly one approved reading from one time series per date and station, with the expected unit and parameter. It parses the values as integer millionths of a cubic foot per second and rebuilds the normalized alignment. The validator compares both input vectors and the complete result with the leader. A changed daily value can invalidate agreement even when the station total is unchanged. [USGS Daily Values API](https://api.waterdata.usgs.gov/ogcapi/v1/collections/daily?f=html) · [GenLayer equivalence](https://docs.genlayer.com/developers/intelligent-contracts/equivalence-principle)

## Exact transport

For station totals `A` and `B`, scale the first vector by `B` and the second by `A`. Every movement shares denominator `A × B`. Match the earliest remaining mass on each side. The cost of a movement is its mass multiplied by the absolute day difference.

At each boundary between dates, the absolute imbalance of the two prefixes is a lower bound on the mass that must cross that boundary. The ordered plan has no opposing movements across any boundary, so it attains that lower bound. The proof runner independently reconstructs the plan using overlaps on the cumulative mass axis and checks the sum-of-prefix-imbalances identity.

| Method | Result |
| --- | --- |
| `compare(first, second, start, days)` | Fetch and store the two series, the exact normalized cost, and a plan of `[first_date_index, second_date_index, mass_numerator]` entries. |
| `get_alignment(id)` | Read the complete normalized evidence and plan. |
| `lag_gate(id, max_days, minimum_bps)` | Report whether the ordered plan moves at least the requested percentage of mass within the lag limit. Also return the smallest lag that meets the target. |

`lag_gate` uses integer cross-multiplication, including at a one-basis-point boundary. Signed average displacement is positive when the mass in the second distribution is centered later. Each movement pairs timestamps in normalized records. USGS may revise approved records, so a later comparison can have a new ID.

## StudioNet proof

The comparison uses 14 approved readings per gauge from January 5–18, 2024. The finalized plan has 27 movements and an exact mean absolute displacement of `18466742000000000000000 / 160108944000000000000000` days, about 0.11534 days. [Montague gauge](https://waterdata.usgs.gov/monitoring-location/USGS-01438500/) · [Trenton gauge](https://waterdata.usgs.gov/monitoring-location/USGS-01463500/)

| Maximum lag | Required mass | Contract result |
| --- | ---: | --- |
| 0 days | 88.46% | Passed |
| 0 days | 88.47% | Failed. Minimum lag is one day. |
| 31 days | 100% | Passed. Minimum lag is one day. |

The deployment finalized with 4 of 5 agree votes. The comparison finalized with 3 of 5. Replay checks the exact deployed source, both receipts, both USGS series, all movements, and the three onchain gate decisions. [Deployment transaction](https://explorer-studio.genlayer.com/tx/0x2d8f4ab68fa45a760fe5d7f39c5492efcf509c3c35d0c65384ecfd965a9a437a) · [Comparison transaction](https://explorer-studio.genlayer.com/tx/0x8ca04088f5a0210c9bc2b5e1451274beda549e23d5526af99ed8ff87bb881096)

```sh
npm ci
npm run verify
```

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/flow_align.py
python -m pytest tests/direct -q
```
