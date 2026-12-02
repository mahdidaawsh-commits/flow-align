import json
import re

import pytest


DATES = ["2024-01-05", "2024-01-06", "2024-01-07"]
FIRST = "USGS-01438500"
SECOND = "USGS-01463500"
API = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/daily/items"


@pytest.fixture
def contract(direct_deploy):
    return direct_deploy("contracts/flow_align.py", sdk_version="v0.2.16")


def feed(station, readings):
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"time": day, "monitoring_location_id": station, "time_series_id": station + "-dv",
         "parameter_code": "00060", "statistic_id": "00003", "unit_of_measure": "ft^3/s", "approval_status": "Approved", "value": value}}
        for day, value in zip(DATES, readings)
    ], "links": []}


def provide(vm, first, second):
    vm.clear_mocks()
    for station, data in ((FIRST, first), (SECOND, second)):
        url = f"{API}?f=json&monitoring_location_id={station}&parameter_code=00060&statistic_id=00003&datetime={DATES[0]}%2F{DATES[-1]}&limit=33"
        vm.mock_web(re.escape(url), {"status": 200, "body": json.dumps(data).encode()})


def test_exact_coupling_and_lag_threshold(direct_vm, contract, direct_bob):
    provide(direct_vm, feed(FIRST, ["1", "1", "2"]), feed(SECOND, ["0", "2", "4"]))
    with direct_vm.prank(direct_bob):
        result = contract.compare(FIRST, SECOND, DATES[0], 3)
    assert direct_vm.run_validator() is True
    one = 10**12
    denominator = 24 * one
    assert result["mass_denominator"] == str(denominator)
    assert result["moves"] == [[0, 1, str(6 * one)], [1, 1, str(2 * one)], [1, 2, str(4 * one)], [2, 2, str(12 * one)]]
    assert result["lag_mass"] == [str(14 * one), str(10 * one), "0"]
    assert result["distance_day_numerator"] == str(10 * one)
    assert result["signed_day_numerator"] == str(10 * one)
    key = result["id"]
    assert contract.get_alignment(key) == result
    assert contract.lag_gate(key, 0, 5833) == {"accepted": True, "mass_numerator": str(14 * one),
                                               "mass_denominator": str(denominator), "minimum_lag": 0}
    assert contract.lag_gate(key, 0, 5834)["accepted"] is False
    assert contract.lag_gate(key, 0, 5834)["minimum_lag"] == 1
    assert contract.lag_gate(key, 1, 10000)["accepted"] is True


def test_normalization_is_order_and_decimal_format_independent(direct_vm, contract):
    first = feed(FIRST, ["0.250", "1.50", "0.5"])
    second = feed(SECOND, ["1", "6", "2"])
    provide(direct_vm, first, second)
    data = contract.compare(FIRST, SECOND, DATES[0], 3)
    assert data["distance_day_numerator"] == "0"
    assert data["first"]["values_ucfs"] == [250000, 1500000, 500000]
    reformatted = feed(FIRST, ["0.25", "1.5", "0.5000"])
    reformatted["features"].reverse()
    provide(direct_vm, reformatted, second)
    assert direct_vm.run_validator() is True
    assert contract.compare(FIRST, SECOND, DATES[0], 3)["id"] == data["id"]


def test_changed_daily_value_is_rejected_despite_unchanged_total(direct_vm, contract):
    first = feed(FIRST, ["1", "1", "2"])
    second = feed(SECOND, ["0", "2", "4"])
    provide(direct_vm, first, second)
    original = contract.compare(FIRST, SECOND, DATES[0], 3)
    provide(direct_vm, first, feed(SECOND, ["0", "3", "3"]))
    assert direct_vm.run_validator() is False
    changed = contract.compare(FIRST, SECOND, DATES[0], 3)
    assert changed["mass_denominator"] == original["mass_denominator"]
    assert changed["id"] != original["id"]


def test_reverse_preserves_distance_and_flips_direction(direct_vm, contract):
    provide(direct_vm, feed(FIRST, ["0", "1", "5"]), feed(SECOND, ["3", "2", "0"]))
    forward = contract.compare(FIRST, SECOND, DATES[0], 3)
    reverse = contract.compare(SECOND, FIRST, DATES[0], 3)
    assert forward["distance_day_numerator"] == reverse["distance_day_numerator"]
    assert forward["lag_mass"] == reverse["lag_mass"]
    assert int(forward["signed_day_numerator"]) == -int(reverse["signed_day_numerator"])
    assert contract.lag_gate(reverse["id"], 32, 1) is None
    assert contract.lag_gate(reverse["id"], 0, 10001) is None


@pytest.mark.parametrize("fault", ["missing", "duplicate", "provisional", "wrong station", "wrong unit", "changed series", "zero total", "next page"])
def test_incomplete_or_invalid_feed_fails_closed(direct_vm, contract, fault):
    bad = feed(FIRST, ["0", "0", "0"] if fault == "zero total" else ["1", "2", "3"])
    if fault == "missing":
        bad["features"].pop()
    if fault == "next page":
        bad["links"] = [{"rel": "next"}]
    changes = {"duplicate": ("time", DATES[1]), "provisional": ("approval_status", "Provisional"), "wrong station": ("monitoring_location_id", SECOND),
               "wrong unit": ("unit_of_measure", "m3/s"), "changed series": ("time_series_id", "other")}
    if fault in changes:
        key, value = changes[fault]
        bad["features"][0]["properties"][key] = value
    provide(direct_vm, bad, feed(SECOND, ["1", "2", "3"]))
    with direct_vm.expect_revert("USGS readings must be a complete approved discharge series"):
        contract.compare(FIRST, SECOND, DATES[0], 3)


def test_rejects_invalid_request_before_reading(direct_vm, contract):
    with direct_vm.expect_revert("Expected two distinct USGS station identifiers"):
        contract.compare(FIRST, FIRST, DATES[0], 3)
    with direct_vm.expect_revert("Expected 3 to 32 completed dates from an ISO start"):
        contract.compare(FIRST, SECOND, "2099-01-01", 3)
