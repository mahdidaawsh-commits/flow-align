# FlowAlign

**Category** · Intelligent Contracts

FlowAlign compares when discharge occurred at two USGS gauges. It normalizes each daily series to unit mass and computes the minimum average day displacement needed to align them. Downstream contracts can read the full transport plan or enforce an exact lag threshold.

The leader and validators independently fetch approved USGS daily mean discharge. The contract checks station, dates, series, units, approval status, and complete coverage, then normalizes readings with integer precision. Validators independently rebuild the transport plan and compare the full canonical output, including the normalized evidence and each allocated movement.

The verifier checks optimality using cumulative mass across day boundaries. Tests cover changed observations with unchanged totals, malformed or provisional data, reversal symmetry, and opposite outcomes at adjacent basis-point thresholds.

On StudioNet, the finalized Montague–Trenton comparison aligned 14 approved dates in 27 movements. The onchain same-day gate passed an 88.46% threshold and failed 88.47%. The certified plan needed a one-day lag to cover 100% of mass.

- [Repository](https://github.com/mahdidaawsh-commits/flow-align) · [GenVM checks](https://github.com/mahdidaawsh-commits/flow-align/actions/runs/46976880792)
- [StudioNet contract](https://explorer-studio.genlayer.com/address/0xe1EFCA2058082107C4966a549b955053830d7631) · [Deployment](https://explorer-studio.genlayer.com/tx/0x2d8f4ab68fa45a760fe5d7f39c5492efcf509c3c35d0c65384ecfd965a9a437a) · [USGS comparison](https://explorer-studio.genlayer.com/tx/0x8ca04088f5a0210c9bc2b5e1451274beda549e23d5526af99ed8ff87bb881096)
- [Proof journal](https://github.com/mahdidaawsh-commits/flow-align/blob/main/proofs/studionet.json) · [Hosted verification](https://github.com/mahdidaawsh-commits/flow-align/actions/runs/46977917366)
