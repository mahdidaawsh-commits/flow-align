# FlowAlign

**Category** · Intelligent Contracts

FlowAlign compares when discharge occurred at two USGS gauges. It normalizes each daily series to unit mass and computes the minimum average day displacement needed to align them. Downstream contracts can read the full transport plan or enforce an exact lag threshold.

The leader and validators independently fetch approved USGS daily mean discharge. The contract checks station, dates, series, units, approval status, and complete coverage, then normalizes readings with integer precision. Validators independently rebuild the transport plan and compare the full canonical output, including the normalized evidence and each allocated movement.

The verifier checks optimality using cumulative mass across day boundaries. Tests cover changed observations with unchanged totals, malformed or provisional data, reversal symmetry, and opposite outcomes at adjacent basis-point thresholds.
