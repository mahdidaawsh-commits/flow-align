# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import hashlib
import json
import re
from datetime import date, datetime, timedelta, timezone

from genlayer import *


API = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/daily/items"
QUERY = "?f=json&monitoring_location_id={}&parameter_code=00060&statistic_id=00003&datetime={}%2F{}&limit=33"
SCALE = 1_000_000
MAX_DAYS = 32


def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _key(value) -> str:
    return hashlib.sha256(_canonical(value).encode("ascii")).hexdigest()


def _window(start: str, days: int) -> list[str]:
    if len(start) == 10 and 3 <= days <= MAX_DAYS:
        try:
            first = date.fromisoformat(start)
            last = first + timedelta(days=days - 1)
            if start == first.isoformat() and last < datetime.now(timezone.utc).date():
                return [(first + timedelta(days=index)).isoformat() for index in range(days)]
        except (ValueError, OverflowError):
            pass
    raise gl.vm.UserError("Expected 3 to 32 completed dates from an ISO start")


def _ucfs(value) -> int:
    if not isinstance(value, str) or len(value) > 15 or re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,6})?", value) is None:
        raise ValueError("Expected a nonnegative decimal discharge")
    whole, _, fraction = value.partition(".")
    normalized = int(whole) * SCALE + int(fraction.ljust(6, "0"))
    if normalized > 10_000_000 * SCALE:
        raise ValueError("Discharge exceeds bound")
    return normalized


def _fetch(station: str, dates: list[str]) -> dict:
    source = API + QUERY.format(station, dates[0], dates[-1])
    response = gl.nondet.web.get(source)
    if response.status != 200 or len(response.body) > 100_000:
        raise gl.vm.UserError("USGS daily feed unavailable")
    try:
        data = json.loads(response.body.decode("utf-8"))
        items = data["features"]
        if data["type"] != "FeatureCollection" or not isinstance(items, list) or len(items) != len(dates):
            raise ValueError("Incomplete date window")
        if any(link["rel"] == "next" for link in data.get("links", [])):
            raise ValueError("Unexpected pagination")
        values, series = {}, set()
        for item in items:
            row = item["properties"]
            day = row["time"]
            if (item["type"] != "Feature" or day not in dates or day in values or row["monitoring_location_id"] != station
                    or row["parameter_code"] != "00060" or row["statistic_id"] != "00003"
                    or row["approval_status"] != "Approved" or row["unit_of_measure"] not in ("ft^3/s", "ft3/s")):
                raise ValueError("Unexpected daily record")
            series_id = row["time_series_id"]
            if not isinstance(series_id, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,64}", series_id) is None:
                raise ValueError("Invalid series identifier")
            series.add(series_id)
            values[day] = _ucfs(row["value"])
        ordered = [values[day] for day in dates]
        if len(series) != 1 or sum(ordered) == 0:
            raise ValueError("Mixed series or zero total")
    except (KeyError, TypeError, ValueError, RecursionError):
        raise gl.vm.UserError("USGS readings must be a complete approved discharge series")
    return {"station": station, "series": next(iter(series)), "source": source, "values_ucfs": ordered, "total_ucfs": sum(ordered)}


def _alignment(first: dict, second: dict, dates: list[str]) -> dict:
    total_a, total_b = first["total_ucfs"], second["total_ucfs"]
    supply = [value * total_b for value in first["values_ucfs"]]
    demand = [value * total_a for value in second["values_ucfs"]]
    histogram = [0] * len(dates)
    moved, cost, signed = [], 0, 0
    row, column = 0, 0
    # Send the earliest remaining supply to the earliest remaining demand.
    while row < len(supply) and column < len(demand):
        quantity = min(supply[row], demand[column])
        if quantity:
            lag = column - row
            moved.append([row, column, str(quantity)])
            histogram[abs(lag)] += quantity
            cost += abs(lag) * quantity
            signed += lag * quantity
            supply[row] -= quantity
            demand[column] -= quantity
        if supply[row] == 0:
            row += 1
        if demand[column] == 0:
            column += 1
    return {"dates": dates, "first": first, "second": second, "mass_denominator": str(total_a * total_b),
            "lag_mass": [str(value) for value in histogram], "distance_day_numerator": str(cost),
            "signed_day_numerator": str(signed), "moves": moved}


class FlowAlign(gl.Contract):
    alignments: TreeMap[str, str]

    def __init__(self):
        pass

    @gl.public.write
    def compare(self, first: str, second: str, start: str, days: u32) -> dict:
        if first == second or any(len(station) != 13 or re.fullmatch(r"USGS-[0-9]{8}", station) is None for station in (first, second)):
            raise gl.vm.UserError("Expected two distinct USGS station identifiers")
        dates = _window(start, days)

        def observe():
            return _canonical(_alignment(_fetch(first, dates), _fetch(second, dates), dates))

        def validate(leader):
            if not isinstance(leader, gl.vm.Return):
                return False
            try:
                return observe() == leader.calldata
            except gl.vm.UserError:
                return False

        observed = gl.vm.run_nondet_unsafe(observe, validate)
        result = json.loads(observed)
        identifier = _key(result)
        result["id"] = identifier
        self.alignments[identifier] = _canonical(result)
        return result

    @gl.public.view
    def get_alignment(self, identifier: str) -> dict | None:
        return json.loads(self.alignments[identifier]) if len(identifier) == 64 and identifier in self.alignments else None

    @gl.public.view
    def lag_gate(self, identifier: str, max_days: u32, minimum_bps: u32) -> dict | None:
        alignment = self.get_alignment(identifier)
        if alignment is None or max_days > MAX_DAYS - 1 or minimum_bps > 10_000:
            return None
        denominator = int(alignment["mass_denominator"])
        target = denominator * minimum_bps
        running, within = 0, 0
        minimum_lag = None
        for day, mass in enumerate(alignment["lag_mass"]):
            running += int(mass)
            if day <= max_days:
                within = running
            if minimum_lag is None and running * 10_000 >= target:
                minimum_lag = day
        return {"accepted": within * 10_000 >= target, "mass_numerator": str(within), "mass_denominator": str(denominator),
                "minimum_lag": minimum_lag}
