"""BROOM BROOM pilot prototype: back end.

Python standard library only. All state is in memory and resets on restart.
Run:  python3 server.py            (http://127.0.0.1:8000)
      python3 server.py --lan      (reachable from a phone on the same Wi-Fi)
      python3 server.py --port 8100

Customer app:   /
Ops and City:   /ops

Real data: district boundaries and car-park free spaces come from the City of
Luxembourg open data (CC BY 4.0). Everything else (cars, trips, demand history,
users, payments) is simulated and labelled as such.
"""
import copy
import gzip
import re
import unicodedata
from decimal import ROUND_HALF_UP, Decimal
import json
import math
import os
import socket
import sys
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
DATA = os.path.join(STATIC, "data")

# ---------------------------------------------------------------- settings ---
LIVE_FEED_URL = "https://feed.vdl.lu/circulation/parking/feed.json"

PRICING = {
    "per_minute_km": {"label": "€0.20 a minute + €0.35 a km", "per_min": 0.20, "per_km": 0.35},
    "flat": {"label": "€9 a trip", "flat": 9.00},
}
PAYMENT_FEE = (0.015, 0.25)          # card fee: 1.5% + €0.25 (standard EU card)^A
CREDIT_BANDS = [(2.0, 5.00), (1.5, 3.00), (1.2, 1.50)]  # R >= threshold -> credit (Part 1)
CREDIT_CAP_SHARE = 0.5               # a credit pays at most half of the next trip
WALK_LIMIT_MIN = 12                  # drop-off options shown within this walk of the destination
SPOT_RADIUS_M = 150                  # the car must end within this distance of the chosen spot
MIN_FREE_SPACES = 5                  # car parks with fewer free spaces are not offered
HOLD_MIN = 15                        # free reservation time

WALK_M_PER_MIN = 80                  # 4.8 km/h
WALK_DETOUR = 1.25
ROAD_DETOUR = 1.35
CITY_KMH = 24
TRANSIT_WALK_TO_STOP = 5             # minutes
TRANSIT_WALK_FROM_STOP = 4
TRANSIT_WAIT_DAY = 5                 # half of a 10-minute service interval
TRANSIT_WAIT_EVENING = 10            # half of a 20-minute interval, 20:00 to 06:30
TRANSIT_CHANGE_KM = 3.5              # cross-city trips longer than this need one change
TRANSIT_CHANGE_MIN = 6
TRANSIT_KMH = 16                     # average riding speed with stops
TRANSIT_ROUTE_FACTOR = 1.4           # routes are longer than the straight line

# ------------------------------------------------------------- geography -----
with open(os.path.join(DATA, "districts.json"), encoding="utf-8") as f:
    DISTRICTS = json.load(f)["districts"]
DISTRICT_BY_ID = {d["id"]: d for d in DISTRICTS}
with open(os.path.join(DATA, "carparks_snapshot.json"), encoding="utf-8") as f:
    SNAPSHOT = json.load(f)


def haversine_m(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(h))


def inside(pt, ring):
    x, y = pt
    res = False
    for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]):
        if (y0 > y) != (y1 > y) and x < (x1 - x0) * (y - y0) / (y1 - y0) + x0:
            res = not res
    return res


def district_of(pt):
    for d in DISTRICTS:
        if inside(pt, d["ring"]):
            return d["id"]
    return None


def walk_min(a, b):
    return max(1, math.ceil(haversine_m(a, b) * WALK_DETOUR / WALK_M_PER_MIN))


def drive(a, b):
    km = round(haversine_m(a, b) / 1000 * ROAD_DETOUR, 1)
    return km, round(km / CITY_KMH * 60 + 2)


def transit(a, b, minute_of_day):
    """Door-to-door estimate by bus or tram, part by part."""
    km = haversine_m(a, b) / 1000
    evening = minute_of_day >= 20 * 60 or minute_of_day < 6 * 60 + 30
    parts = [
        ["Walk to the stop", TRANSIT_WALK_TO_STOP],
        ["Wait" + (" (evening service)" if evening else ""), TRANSIT_WAIT_EVENING if evening else TRANSIT_WAIT_DAY],
        ["Ride", max(2, round(km * TRANSIT_ROUTE_FACTOR / TRANSIT_KMH * 60))],
    ]
    if km > TRANSIT_CHANGE_KM:
        parts.append(["Change of bus or tram", TRANSIT_CHANGE_MIN])
    parts.append(["Walk from the stop", TRANSIT_WALK_FROM_STOP])
    return {"minutes": sum(p[1] for p in parts), "parts": parts}


# Places people pick as a destination (real places, approximate points).
PLACES = [
    ("cloche-dor", "Cloche d'Or", "Offices and shopping centre", 6.1220, 49.5800),
    ("glacis", "Glacis", "Allée Scheffer", 6.1240, 49.6166),
    ("hamilius", "Hamilius", "Tram stop, city centre", 6.1268, 49.6107),
    ("place-guillaume", "Place Guillaume II", "Old town", 6.1312, 49.6106),
    ("gare", "Gare centrale", "Train station", 6.1335, 49.5997),
    ("kirchberg-campus", "Kirchberg campus", "University of Luxembourg", 6.1593, 49.6263),
    ("limpertsberg-campus", "Limpertsberg campus", "University of Luxembourg", 6.1197, 49.6203),
    ("place-europe", "Place de l'Europe", "Kirchberg financial district", 6.1435, 49.6185),
    ("chl", "CHL hospital", "Centre Hospitalier de Luxembourg", 6.1000, 49.6187),
    ("bonnevoie", "Bonnevoie", "Rue de Bonnevoie", 6.1420, 49.6010),
    ("clausen", "Rives de Clausen", "Restaurants and bars", 6.1455, 49.6150),
    ("belair", "Belair", "Val Sainte-Croix", 6.1130, 49.6110),
    ("cents", "Cents", "Rue de Trèves", 6.1660, 49.6160),
    ("luxexpo", "Luxexpo", "Kirchberg east", 6.1720, 49.6360),
]
PLACE_BY_ID = {}
for pid, name, sub, lon, lat in PLACES:
    PLACE_BY_ID[pid] = {"id": pid, "name": name, "sub": sub, "lon": lon, "lat": lat,
                        "district": district_of((lon, lat))}

# ------------------------------------------------- address search ------------
# Every address in Luxembourg: BD-Adresses, Administration du cadastre et de la
# topographie (data.public.lu, CC0). Trips can be booked to any address inside
# Luxembourg City; elsewhere the app says it is outside the zone.
def norm(text):
    t = unicodedata.normalize("NFKD", text.lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", t).split()


def city_district(pt):
    """District of a point the register places in Luxembourg City (nearest district on the border)."""
    d = district_of(pt)
    if d:
        return d
    return min(DISTRICTS, key=lambda x: (x["centroid"][0] - pt[0]) ** 2 + (x["centroid"][1] - pt[1]) ** 2)["id"]


ADDR = []        # (street, number, locality, commune, lon, lat, postcode)
STREETS = []     # one entry per street and locality
POSTCODES = {}   # postcode -> indexes of the streets that use it
try:
    with gzip.open(os.path.join(HERE, "data", "addresses.tsv.gz"), "rt", encoding="utf-8") as f:
        groups = {}
        for line in f:
            st, no, loc, com, lon, lat, pc = line.rstrip("\n").split("\t")
            ADDR.append((st, no, loc, com, float(lon), float(lat), pc))
            groups.setdefault((st, loc, com), []).append(len(ADDR) - 1)
    for (st, loc, com), idx in groups.items():
        j = len(STREETS)
        codes = sorted({ADDR[i][6] for i in idx})
        STREETS.append({"street": st, "locality": loc, "commune": com, "addr": idx, "codes": codes,
                        "street_tokens": norm(st), "tokens": None, "district": None, "mid": None})
        for c in codes:
            POSTCODES.setdefault(c, []).append(j)
except FileNotFoundError:
    pass


def middle(idx):
    """The address closest to the middle of a set of addresses (a point that is on the street)."""
    mx = sum(ADDR[i][4] for i in idx) / len(idx)
    my = sum(ADDR[i][5] for i in idx) / len(idx)
    return min(idx, key=lambda i: (ADDR[i][4] - mx) ** 2 + (ADDR[i][5] - my) ** 2)


for _s in STREETS:
    _s["mid"] = middle(_s["addr"])
    _s["district"] = city_district((ADDR[_s["mid"]][4], ADDR[_s["mid"]][5])) if _s["commune"] == "Luxembourg" else None
    _extra = DISTRICT_BY_ID[_s["district"]]["name"] if _s["district"] else ""
    _s["tokens"] = norm(f"{_s['street']} {_s['locality']} {_s['commune']} {_extra}")


def address_place(i, label=None):
    st, no, loc, com, lon, lat, pc = ADDR[i]
    d = city_district((lon, lat)) if com == "Luxembourg" else None
    name = label or (f"{no}, {st}" if no else st)
    sub = (f"L-{pc} {DISTRICT_BY_ID[d]['name'].split(' /')[0]}, Luxembourg" if d
           else f"L-{pc} {loc}" + ("" if loc == com else f" ({com})") + ", outside our zone")
    return {"id": f"a:{i}", "name": name, "sub": sub, "lon": lon, "lat": lat, "district": d, "postcode": pc}


def street_place(j, pc=None):
    s = STREETS[j]
    idx = [i for i in s["addr"] if ADDR[i][6] == pc] if pc else s["addr"]
    return {**address_place(middle(idx or s["addr"]), s["street"]), "id": f"s:{j}:{pc}" if pc else f"s:{j}"}


def get_place(pid):
    if pid in PLACE_BY_ID:
        return PLACE_BY_ID[pid]
    try:
        kind, *rest = pid.split(":")
        n = int(rest[0])
        if kind == "a" and 0 <= n < len(ADDR):
            return address_place(n)
        if kind == "s" and 0 <= n < len(STREETS):
            return street_place(n, rest[1] if len(rest) > 1 and rest[1] else None)
    except (ValueError, IndexError):
        pass
    return None


def search(q, limit=8):
    # "L2449" (no dash) is a postcode too
    toks = [t[1:] if re.fullmatch(r"l\d{1,4}", t) else t for t in norm(q)]
    digits = [t for t in toks if t.isdigit()]
    # "L-2449" splits into "l" and "2449": the "l" is the country letter, not a word
    words = [t for t in toks if not t[0].isdigit() and not (t == "l" and digits)]
    full = next((t for t in digits if len(t) == 4 and t in POSTCODES), None)
    prefix = None
    if not full and not words and digits and len(digits[0]) < 4:
        prefix = digits[0]          # typing a postcode: "2", "24", "244"
    nums = [t for t in toks if t[0].isdigit() and t != full and t != prefix]
    if not words and not full and not prefix:
        return []

    out = []
    if words and not full:
        for pl in PLACE_BY_ID.values():
            pt = norm(f"{pl['name']} {pl['sub']}")
            if all(any(x.startswith(w) for x in pt) for w in words):
                out.append({**pl, "kind": "place", "in_zone": pl["district"] is not None})

    if full:
        pool = [(j, full) for j in POSTCODES[full]]
    elif prefix:
        pool = [(j, c) for c in sorted(POSTCODES) if c.startswith(prefix) for j in POSTCODES[c]]
    else:
        pool = [(j, None) for j in range(len(STREETS))]

    hits = []
    for j, c in pool:
        st = STREETS[j]
        if words and not all(any(x.startswith(w) for x in st["tokens"]) for w in words):
            continue
        starts = 0 if not words or any(x.startswith(words[0]) for x in st["street_tokens"][-2:]) else 1
        # a street whose own name matches beats a street that only lies in a matching district
        named = 0 if all(any(x.startswith(w) for x in st["street_tokens"]) for w in words) else 1
        hits.append((st["commune"] != "Luxembourg", named, starts, c or "", len(st["street"]), j, c))
    hits.sort()

    for *_, j, c in hits[: limit * 3]:
        st = STREETS[j]
        if nums:
            idx = [i for i in st["addr"] if not c or ADDR[i][6] == c]
            i = next((i for i in idx if ADDR[i][1].lower() == nums[0]), None)
            if i is None:
                i = next((i for i in idx if ADDR[i][1].lower().startswith(nums[0])), None)
            pl = address_place(i) if i is not None else street_place(j, c)
        else:
            pl = street_place(j, c)
        out.append({**pl, "kind": "address", "in_zone": pl["district"] is not None})
        if len(out) >= limit:
            break
    return out[:limit]


# ------------------------------------------- simulated demand history --------
# Expected trip starts per hour on a weekday, per district (simulated; in the
# pilot this comes from our own trip log and missed searches).
SHAPES = {
    "office":      [0, 0, 0, 0, 0, 0, 0.2, 0.4, 0.4, 0.3, 0.4, 0.6, 1.0, 0.8, 0.5, 0.6, 0.9, 1.6, 1.5, 0.9, 0.4, 0.2, 0.1, 0],
    "residential": [0.1, 0, 0, 0, 0, 0.2, 0.8, 1.6, 1.4, 0.7, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.6, 0.7, 0.8, 0.9, 0.8, 0.6, 0.4, 0.2],
    "campus":      [0, 0, 0, 0, 0, 0, 0.1, 0.3, 0.6, 0.7, 0.8, 0.9, 1.2, 1.0, 0.9, 0.9, 1.1, 1.4, 1.2, 0.8, 0.5, 0.3, 0.1, 0],
    "centre":      [0.4, 0.2, 0.1, 0, 0, 0, 0.2, 0.4, 0.6, 0.7, 0.9, 1.1, 1.2, 1.1, 1.0, 1.0, 1.1, 1.2, 1.2, 1.1, 1.1, 1.0, 0.9, 0.6],
    "station":     [0.2, 0.1, 0, 0, 0, 0.3, 0.9, 1.4, 1.3, 0.8, 0.7, 0.7, 0.8, 0.7, 0.7, 0.8, 1.0, 1.4, 1.5, 1.1, 0.8, 0.6, 0.4, 0.3],
}
# district -> (type, expected trip starts per weekday)
DEMAND_PROFILE = {
    "beggen": ("residential", 0.8), "belair": ("residential", 2.6), "bonnevoie-nord": ("residential", 2.4),
    "bonnevoie-sud": ("residential", 1.6), "cents": ("residential", 1.2), "cessange": ("residential", 1.0),
    "clausen": ("centre", 1.2), "dommeldange": ("residential", 0.7), "eich": ("residential", 0.8),
    "gare": ("station", 4.5), "gasperich": ("office", 4.0), "grund": ("centre", 0.8),
    "hamm": ("residential", 0.5), "hollerich": ("office", 2.0), "kirchberg": ("office", 5.5),
    "limpertsberg": ("campus", 2.6), "merl": ("residential", 1.4), "muhlenbach": ("residential", 0.6),
    "neudorf": ("residential", 0.9), "pfaffenthal": ("residential", 0.5), "pulvermuhl": ("residential", 0.3),
    "rollingergrund": ("residential", 1.3), "ville-haute": ("centre", 4.4), "weimerskirch": ("residential", 0.8),
}


def _hourly():
    table = {}
    for did, (shape, per_day) in DEMAND_PROFILE.items():
        s = SHAPES[shape]
        total = sum(s)
        table[did] = [round(per_day * v / total, 1) for v in s]
    return table


HOURLY = _hourly()

# ------------------------------------------------------------------ state ----
SCENARIO_TIME = 17 * 60 + 40   # the worked example: Monday, 17:40


def lux_now():
    """Luxembourg time, wherever the server runs (hosting services use UTC)."""
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("Europe/Luxembourg"))
    except Exception:
        from datetime import datetime
        return datetime.now()


def real_minutes():
    """Minutes since midnight, Luxembourg time."""
    t = lux_now()
    return t.hour * 60 + t.minute
START_POINT = (6.1220, 49.5810)  # the user, near Cloche d'Or

# 12 cars: the starting fleet (see the report, "How many cars to start with").
# Each morning they are placed in the core zone; at 17:40 some have ended trips elsewhere.
FLEET = [
    {"id": "c1", "name": "Car 1", "plate": "BB 4101", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 72, "lon": 6.1229, "lat": 49.5818},
    {"id": "c2", "name": "Car 2", "plate": "BB 4102", "model": "Renault Zoe", "energy": "electric", "level": 64, "lon": 6.1262, "lat": 49.6101},
    {"id": "c3", "name": "Car 3", "plate": "BB 4103", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 41, "lon": 6.1301, "lat": 49.6103},
    {"id": "c4", "name": "Car 4", "plate": "BB 4104", "model": "Renault Zoe", "energy": "electric", "level": 18, "lon": 6.1427, "lat": 49.6190},
    {"id": "c5", "name": "Car 5", "plate": "BB 4105", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 55, "lon": 6.1390, "lat": 49.6045},
    {"id": "c6", "name": "Car 6", "plate": "BB 4106", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 83, "lon": 6.1318, "lat": 49.6122},
    {"id": "c7", "name": "Car 7", "plate": "BB 4107", "model": "Renault Zoe", "energy": "electric", "level": 47, "lon": 6.1340, "lat": 49.5995},
    {"id": "c8", "name": "Car 8", "plate": "BB 4108", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 61, "lon": 6.1285, "lat": 49.6012},
    {"id": "c9", "name": "Car 9", "plate": "BB 4109", "model": "Renault Zoe", "energy": "electric", "level": 76, "lon": 6.1585, "lat": 49.6258},
    {"id": "c10", "name": "Car 10", "plate": "BB 4110", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 38, "lon": 6.1140, "lat": 49.6000},
    {"id": "c11", "name": "Car 11", "plate": "BB 4111", "model": "Renault Zoe", "energy": "electric", "level": 69, "lon": 6.1120, "lat": 49.6115},
    {"id": "c12", "name": "Car 12", "plate": "BB 4112", "model": "Toyota Yaris Hybrid", "energy": "petrol", "level": 58, "lon": 6.1452, "lat": 49.6140},
]

LOCK = threading.RLock()
LIVE = {"carparks": None, "fetched": None, "time": None, "error": None}


def fresh_state(clock="real"):
    cars = []
    for c in copy.deepcopy(FLEET):
        c.update(state="available", district=district_of((c["lon"], c["lat"])), doors="locked",
                 engine="off", trips_since_clean=9 if c["id"] == "c7" else 3)
        cars.append(c)
    return {
        "clock": clock,  # "real": follows the computer's clock; "fixed": set by the demo controls
        "time": real_minutes() if clock == "real" else SCENARIO_TIME,
        "settings": {"signal": True, "door_open": False, "live_parking": True, "pricing": "per_minute_km"},
        "user": None,
        "me": {"lon": START_POINT[0], "lat": START_POINT[1]},
        "cars": cars,
        "trip": None,
        "receipts": [],
        "wallet": {"credits": [], "balance": 0.0},
        # 15 minutes ago, a student at Limpertsberg campus opened the app and found no car within 500 m
        "missed": [{"district": "limpertsberg",
                    "time": (real_minutes() if clock == "real" else SCENARIO_TIME) - 15}],
        "events": [],
        "queue": [],           # messages waiting for 4G
        "city_log": [],        # parking events shared with the City
        "seq": 0,
    }


S = fresh_state()


def now_label(t=None):
    t = S["time"] if t is None else t
    return f"{(t // 60) % 24:02d}:{t % 60:02d}"


def log(source, channel, kind, text):
    S["seq"] += 1
    ev = {"n": S["seq"], "t": now_label(), "source": source, "channel": channel, "kind": kind, "text": text}
    S["events"].append(ev)
    S["events"] = S["events"][-80:]
    return ev


def box_report(kind, text):
    """A box event goes to the phone over Bluetooth and to the back end over 4G (or waits)."""
    if S["settings"]["signal"]:
        log("box", "Bluetooth + 4G", kind, text)
    else:
        ev = log("box", "Bluetooth, 4G queued", kind, text)
        S["queue"].append({"type": "event", "n": ev["n"]})


# ---------------------------------------------------- forecast and credits ---
def carparks():
    if S["settings"]["live_parking"] and LIVE["carparks"]:
        return LIVE["carparks"], "live"
    return SNAPSHOT["carparks"], "snapshot"


def supply_by_district(exclude_trip=False):
    sup = {d["id"]: 0 for d in DISTRICTS}
    for c in S["cars"]:
        if c["state"] == "available" and c["district"]:
            sup[c["district"]] += 1
    trip = S["trip"]
    if trip and not exclude_trip and trip["status"] in ("booked", "driving", "parked"):
        sup[trip["spot"]["district"]] += 1
    return sup


def credit_for(r):
    for threshold, credit in CREDIT_BANDS:
        if r >= threshold:
            return credit
    return 0.0


def forecast(exclude_trip=False):
    """R = demand / supply per district for the three hourly slots starting now."""
    h = (S["time"] // 60) % 24
    hours = [h, (h + 1) % 24, (h + 2) % 24]
    sup = supply_by_district(exclude_trip)
    out = {}
    for d in DISTRICTS:
        did = d["id"]
        expected = round(sum(HOURLY[did][x] for x in hours), 1)
        missed = sum(1 for m in S["missed"] if m["district"] == did and (S["time"] - m["time"]) % 1440 <= 60)
        demand = round(expected + missed, 1)
        supply = sup[did]
        r = round(demand / max(supply, 1), 2)
        out[did] = {"district": did, "name": d["name"], "slots": [HOURLY[did][x] for x in hours],
                    "hours": [f"{x:02d}:00" for x in hours], "expected": expected, "missed": missed,
                    "demand": demand, "supply": supply, "r": r, "credit": credit_for(r)}
    return out


# ------------------------------------------------------------------ pricing --
def money(x):
    """Round to the cent, half up, as a person with a calculator would."""
    return float(Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def price(minutes, km):
    p = S["settings"]["pricing"]
    if p == "flat":
        return money(PRICING["flat"]["flat"])
    cfg = PRICING["per_minute_km"]
    return money(Decimal(str(minutes)) * Decimal(str(cfg["per_min"])) + Decimal(str(km)) * Decimal(str(cfg["per_km"])))


def fee(amount):
    return money(Decimal(str(amount)) * Decimal(str(PAYMENT_FEE[0])) + Decimal(str(PAYMENT_FEE[1])))


def discount_for(amount):
    return money(min(S["wallet"]["balance"], amount * CREDIT_CAP_SHARE))


# -------------------------------------------------------------- the plan -----
def nearest_cars(point):
    cars = [c for c in S["cars"] if c["state"] == "available"]
    return sorted(cars, key=lambda c: haversine_m(point, (c["lon"], c["lat"])))


with open(os.path.join(DATA, "surface_parking.json"), encoding="utf-8") as _f:
    SURFACE = json.load(_f)["spots"]
for _sp in SURFACE:
    _sp["district"] = city_district((_sp["lon"], _sp["lat"]))


def plan(dest_id, car_id=None):
    dest = get_place(dest_id)
    if dest is None:
        return {"error": "We could not find that place."}
    if dest["district"] is None:
        return {"error": f"{dest['name']} is outside our zone. Trips start and end in Luxembourg City.", "outside": True, "dest": dest}
    me = (S["me"]["lon"], S["me"]["lat"])
    cars = nearest_cars(me)
    if not cars:
        return {"error": "No car is free right now. We have logged your search so the next car comes here."}
    car = next((c for c in cars if c["id"] == car_id), cars[0])
    car_pt = (car["lon"], car["lat"])
    dpt = (dest["lon"], dest["lat"])
    fc = forecast(exclude_trip=True)
    parks, source = carparks()

    # the City's real open-air parking sites, plus its car parks with live free spaces
    spots = [{"id": f"surface-{sp['id']}", "kind": "surface", "name": f"{sp['name']} (open-air)",
              "district": sp["district"], "lon": sp["lon"], "lat": sp["lat"], "free": None,
              "note": "Open-air public parking, no live count"} for sp in SURFACE]
    for p in parks:
        if not p["open"] or p["sensor_fault"] or p["free"] < MIN_FREE_SPACES:
            continue
        spots.append({"id": f"carpark-{p['id']}", "kind": "carpark", "name": f"{p['name']} car park",
                      "district": p["district"], "lon": p["lon"], "lat": p["lat"], "free": p["free"], "total": p["total"],
                      "entrance": p.get("entrance") or [p["lon"], p["lat"]],
                      "note": f"{p['free']:,} of {p['total']:,} spaces free" + (", live" if source == "live" else ", saved 30 Nov 12:02")})

    # car parks with a live count come first. Open-air sites (no live count) are only offered
    # where fewer than two live car parks are within the walk limit, mostly outside the centre.
    walks = sorted(((walk_min((sp["lon"], sp["lat"]), dpt), k) for k, sp in enumerate(spots)))
    near = [(w, k) for w, k in walks if w <= WALK_LIMIT_MIN]
    live = [(w, k) for w, k in near if spots[k]["kind"] == "carpark"]
    if len(live) >= 2:
        near = live
    near = near or walks[:3]
    options, names = [], set()
    for w, k in near:
        sp = spots[k]
        if sp["name"] in names:  # the register lists some sites twice
            continue
        names.add(sp["name"])
        km, mins = drive(car_pt, (sp["lon"], sp["lat"]))
        f = fc[sp["district"]]
        cost = price(mins, km)
        options.append({**sp, "walk": w, "km": km, "minutes": mins, "price": cost,
                        "district_name": DISTRICT_BY_ID[sp["district"]]["name"],
                        "r": f["r"], "demand": f["demand"], "supply": f["supply"], "credit": f["credit"],
                        "fc": f, "door_to_door": walk_min(me, car_pt) + mins + w})
    # the closest option first, then the best credits
    options.sort(key=lambda o: o["walk"])
    closest = options[:1]
    rest = sorted(options[1:], key=lambda o: (-o["credit"], o["walk"]))
    picked = closest + [o for o in rest if o["credit"] > 0][:2]
    if len(picked) < 3:
        picked += [o for o in rest if o not in picked][: 3 - len(picked)]

    km, mins = drive(car_pt, dpt)
    base = price(mins, km)
    return {
        "dest": dest, "car": car, "walk_to_car": walk_min(me, car_pt),
        "estimate": {"km": km, "minutes": mins, "price": base, "discount": discount_for(base),
                     "pricing": PRICING[S["settings"]["pricing"]]["label"]},
        "transit": transit(me, dpt, S["time"]),
        "options": picked, "parking_source": source, "other_cars": len(cars) - 1,
    }


# ------------------------------------------------------------- trip steps ----
def need_signal():
    if not S["settings"]["signal"]:
        return {"error": "Booking needs mobile data. Step outside or to a window, then try again."}
    return None


def act_signup(body):
    lic = body.get("licence", "eu")
    years = float(body.get("years_in_lux", 0) or 0)
    if lic == "eu":
        result, msg = "approved", "EU licence accepted."
    elif lic == "non-eu-converted":
        result, msg = "approved", "Converted Luxembourg licence accepted."
    elif lic == "non-eu" and years < 1:
        left = max(1, round((1 - years) * 12))
        result, msg = "approved", f"Accepted. Convert your licence within {left} months; we will remind you."
    elif lic == "non-eu":
        result, msg = "rejected", "A non-EU licence must be converted within one year of moving to Luxembourg. Convert it at the SNCA, then add it again."
    else:
        result, msg = "rejected", "This licence has expired. Add a valid licence to drive."
    S["user"] = {"name": body.get("name") or "Lina", "licence": lic, "result": result, "message": msg}
    log("app", "HTTPS", "licence_checked", f"Licence check: {result}. Photo and selfie deleted after the check; result and expiry date kept.")
    if result == "approved":
        log("payment", "HTTPS", "card_saved", "Card saved by the payment provider. We keep a token, never the card number.")
    return {"user": S["user"]}


def act_book(body):
    err = need_signal()
    if err:
        return err
    if S["trip"] and S["trip"]["status"] in ("booked", "driving", "parked"):
        return {"error": "You already have a trip."}
    p = plan(body["dest"], body.get("car"))
    if "error" in p:
        return p
    spot = next((o for o in p["options"] if o["id"] == body.get("spot")), p["options"][0])
    car = next(c for c in S["cars"] if c["id"] == p["car"]["id"])
    if car["state"] != "available":
        return {"error": f"{car['name']} was just booked by someone else. Pick another car."}
    car["state"] = "booked"
    hold = round(spot["price"] + 10, 2)
    S["trip"] = {
        "id": f"T{len(S['receipts']) + 1:04d}", "status": "booked", "car": car["id"], "dest": p["dest"], "spot": spot,
        "booked_at": S["time"], "start": None, "km": 0.0, "minutes": 0,
        "credit_promised": spot["credit"], "r_at_booking": spot["r"], "hold": hold,
        "start_point": [car["lon"], car["lat"]],
    }
    log("server", "HTTPS", "trip_booked", f"{car['name']} held for {HOLD_MIN} min. Drop-off: {spot['name']} ({spot['district_name']}), credit €{spot['credit']:.2f} promised (R = {spot['r']}).")
    log("payment", "HTTPS", "preauth", f"€{hold:.2f} reserved on the card (estimate + €10). Released at the end.")
    log("server", "HTTPS", "key_issued", f"One-trip digital key sent to the phone, valid for {car['plate']} until the trip ends.")
    r = trip_route()
    log("server", "HTTPS", "route_saved", f"Directions saved to the phone: {r['distance'] / 1000:.1f} km, {len(r['steps'])} steps.")
    return {"trip": S["trip"]}


def act_unlock(body):
    t = S["trip"]
    if not t or t["status"] != "booked":
        return {"error": "Book a car first."}
    car = next(c for c in S["cars"] if c["id"] == t["car"])
    car["state"] = "in_use"
    car["doors"] = "unlocked"
    t["status"] = "driving"
    t["start"] = S["time"]
    log("app", "Bluetooth", "key_presented", f"Phone sent the one-trip key to {car['name']} over Bluetooth.")
    box_report("doors_unlocked", "Key checked inside the car. Doors unlocked, engine enabled.")
    return {"trip": t}


def act_arrive(body):
    t = S["trip"]
    if not t or t["status"] != "driving":
        return {"error": "Unlock the car first."}
    car = next(c for c in S["cars"] if c["id"] == t["car"])
    sp = t["spot"]
    km, mins = drive(tuple(t["start_point"]), (sp["lon"], sp["lat"]))
    car["lon"], car["lat"] = sp["lon"] + 0.00012, sp["lat"] + 0.00008
    car["district"] = district_of((car["lon"], car["lat"]))
    car["engine"] = "off"
    used = max(1, round(km * (6 if car["energy"] == "petrol" else 2)))
    car["level"] = max(0, car["level"] - used)
    t.update(status="parked", km=km, minutes=mins)
    if S["clock"] == "fixed":
        S["time"] += mins  # demo clock: jump to the arrival time
    box_report("engine_off", f"Engine off at {sp['name']}. {km} km, {mins} min. "
               + ("GPS fix taken." if S["settings"]["signal"] else "Last GPS fix at the car-park entrance."))
    if S["settings"]["door_open"]:
        box_report("door_open", "Rear left door is open.")
    return {"trip": t}


def act_end(body):
    t = S["trip"]
    if not t or t["status"] != "parked":
        return {"error": "Park the car first."}
    car = next(c for c in S["cars"] if c["id"] == t["car"])
    if S["settings"]["door_open"]:
        return {"error": "Close the rear left door, then end the trip.", "check": "doors"}
    pt = (car["lon"], car["lat"])
    in_zone = car["district"] is not None
    at_spot = haversine_m(pt, (t["spot"]["lon"], t["spot"]["lat"])) <= SPOT_RADIUS_M
    if not in_zone:
        return {"error": "This spot is outside our zone. Drive back into Luxembourg City to end the trip.", "check": "zone"}
    car["doors"] = "locked"
    car["state"] = "available"
    car["trips_since_clean"] += 1
    box_report("doors_locked", "Doors locked, key cancelled, engine blocked until the next booking.")

    amount = price(t["minutes"], t["km"])
    disc = discount_for(amount)
    paid = money(amount - disc)
    if disc:
        S["wallet"]["balance"] = round(S["wallet"]["balance"] - disc, 2)
    # no credit farming: a credit is never worth more than the trip that earned it
    credit = money(min(t["credit_promised"], amount)) if at_spot else 0.0
    if credit:
        S["wallet"]["balance"] = round(S["wallet"]["balance"] + credit, 2)
        S["wallet"]["credits"].append({"amount": credit, "where": t["spot"]["district_name"], "time": now_label(), "expires": "in 30 days"})
    online = S["settings"]["signal"]
    receipt = {
        "trip": t["id"], "car": car["name"], "plate": car["plate"], "from": t["start_point"], "to": t["spot"]["name"],
        "minutes": t["minutes"], "km": t["km"], "price": amount, "discount": disc, "paid": paid,
        "fee": fee(paid), "credit": credit, "pricing": PRICING[S["settings"]["pricing"]]["label"],
        "status": "charged" if online else "pending",
        "note": None if online else "Payment will be confirmed when you are back online.",
        "time": now_label(),
    }
    if online:
        log("payment", "HTTPS", "payment_charged", f"€{paid:.2f} charged, reservation released. Provider fee about €{receipt['fee']:.2f}.")
    else:
        S["queue"].append({"type": "payment", "receipt": receipt["trip"], "amount": paid})
        log("app", "queued", "payment_queued", f"€{paid:.2f} waiting for signal. The car is locked and the trip is over.")
    if credit:
        log("server", "HTTPS", "credit_added", f"€{credit:.2f} credit for ending in {t['spot']['district_name']} (R was {t['r_at_booking']}).")
    S["city_log"].append({"plate": car["plate"], "district": car["district"], "spot": t["spot"]["name"],
                          "start": now_label(), "kind": t["spot"]["kind"]})
    S["receipts"].append(receipt)
    S["me"] = {"lon": t["dest"]["lon"], "lat": t["dest"]["lat"]}  # the user walks on to the destination
    t["status"] = "ended"
    t["receipt"] = receipt
    S["trip"] = t
    return {"receipt": receipt}


def act_position(body):
    """The box reports where the car is during a trip (every few seconds over 4G)."""
    t = S["trip"]
    if not t or t["status"] != "driving":
        return {"ok": False}
    car = next(c for c in S["cars"] if c["id"] == t["car"])
    car["lon"], car["lat"] = float(body["lon"]), float(body["lat"])
    car["district"] = district_of((car["lon"], car["lat"])) or car["district"]
    t["progress"] = float(body.get("progress", 0))
    if S["settings"]["signal"] and not t.get("moving_logged"):
        t["moving_logged"] = True
        log("box", "4G", "position", f"{car['name']} is on its way; position reported every 2 seconds during the trip.")
    return {"ok": True}


def act_cancel(body):
    t = S["trip"]
    if t and t["status"] == "booked":
        car = next(c for c in S["cars"] if c["id"] == t["car"])
        car["state"] = "available"
        log("payment", "HTTPS", "preauth_released", "Reservation released. No charge.")
        S["trip"] = None
    elif t and t["status"] == "ended":
        S["trip"] = None
    return {"ok": True}


def flush_queue():
    if not S["queue"]:
        return
    for q in S["queue"]:
        if q["type"] == "payment":
            log("payment", "HTTPS", "payment_charged", f"Back online: €{q['amount']:.2f} charged for trip {q['receipt']}.")
            for r in S["receipts"]:
                if r["trip"] == q["receipt"]:
                    r["status"], r["note"] = "charged", None
        else:
            log("box", "4G", "queued_sent", f"Box sent queued event #{q['n']} to the back end.")
    S["queue"] = []


def act_demo(body):
    global S
    if body.get("reset"):
        keep_user = S["user"] if body.get("keep_user") else None
        example = bool(body.get("worked_example"))
        S = fresh_state("fixed" if example else "real")
        S["user"] = keep_user
        log("server", "HTTPS", "reset", "Reset to the worked example: Monday 17:40." if example else "Reset. The clock follows real time.")
        return {"ok": True}
    st = S["settings"]
    if "time" in body:
        if body["time"] == "real":
            S["clock"], S["time"] = "real", real_minutes()
            log("server", "HTTPS", "time", f"Clock follows real time: {now_label()}.")
        else:
            S["clock"], S["time"] = "fixed", int(body["time"])
            log("server", "HTTPS", "time", f"Demo clock set to {now_label()}.")
    for k in ("door_open", "live_parking", "pricing"):
        if k in body:
            st[k] = body[k]
    if "signal" in body:
        was = st["signal"]
        st["signal"] = bool(body["signal"])
        if not was and st["signal"]:
            flush_queue()
    if body.get("missed"):
        d = body["missed"]
        S["missed"].append({"district": d, "time": S["time"]})
        log("app", "HTTPS", "missed_search", f"Someone in {DISTRICT_BY_ID[d]['name']} opened the app and found no car within 500 m.")
    return {"ok": True}


# ----------------------------------------------------------- state views -----
def ops_tasks():
    tasks = []
    for c in S["cars"]:
        if c["level"] < 25:
            what = "charge it" if c["energy"] == "electric" else "refuel it"
            tasks.append({"car": c["name"], "text": f"{'Battery' if c['energy'] == 'electric' else 'Fuel'} {c['level']}%: {what}"})
        if c["trips_since_clean"] >= 10:
            tasks.append({"car": c["name"], "text": "10 trips since cleaning: clean it"})
    fc = forecast()
    worst = sorted(fc.values(), key=lambda x: -x["r"])[:1]
    for w in worst:
        if w["r"] >= 2.0:
            tasks.append({"car": "Fleet", "text": f"{w['name']}: R = {w['r']}. If no customer ends a trip there within an hour, move a car (volunteer)."})
    return tasks


def city_feed():
    """What the City receives. Aggregated counts for planning, plates only for enforcement."""
    agg = {}
    for c in S["cars"]:
        if c["state"] == "available" and c["district"]:
            agg[c["district"]] = agg.get(c["district"], 0) + 1
    return {
        "planning (no personal data)": {
            "time": now_label(), "parked_cars_by_district": agg,
            "format": "Aggregated per district, in a Mobility Data Specification style",
        },
        "enforcement (plate level, kept 24 h)": S["city_log"][-5:],
    }


def public_state():
    parks, source = carparks()
    fc = forecast()
    me = (S["me"]["lon"], S["me"]["lat"])
    my_district = district_of(me)
    cars = []
    for c in S["cars"]:
        cars.append({**c, "walk": walk_min(me, (c["lon"], c["lat"]))})
    return {
        "time": now_label(), "minutes": S["time"], "clock": S["clock"],
        "day": lux_now().strftime("%A") if S["clock"] == "real" else "Monday", "settings": S["settings"], "user": S["user"], "me": S["me"],
        "my_district": my_district, "cars": cars, "trip": S["trip"], "receipts": S["receipts"][-5:],
        "wallet": S["wallet"], "forecast": fc, "carparks": parks, "parking_source": source,
        "live_fetched": LIVE["fetched"], "live_time": LIVE["time"], "live_error": LIVE["error"], "snapshot_time": SNAPSHOT["snapshot"],
        "events": S["events"][-40:], "queue": len(S["queue"]), "tasks": ops_tasks(), "city": city_feed(),
        "places": list(PLACE_BY_ID.values()), "pricing": PRICING,
        "rules": {"bands": CREDIT_BANDS, "cap": CREDIT_CAP_SHARE, "walk_limit": WALK_LIMIT_MIN, "spot_radius": SPOT_RADIUS_M},
    }


# ------------------------------------------------------------- live feed -----
def tariff_line(text):
    """The City's tariff text spans several lines; keep the first sentence or two, on one line."""
    flat = " ".join((text or "").replace(":", ": ").split()).replace(" :", ":")
    return flat if len(flat) <= 120 else flat[:117].rsplit(" ", 1)[0] + "..."


def fetch_live():
    while True:
        try:
            req = urllib.request.Request(LIVE_FEED_URL, headers={"User-Agent": "student-prototype"})
            with urllib.request.urlopen(req, timeout=6) as r:
                feed = json.load(r)
            out = []
            for p in feed["parking"].values():
                loc = p["localisation"]
                pt = (loc["longitude"], loc["latitude"])
                d = district_of(pt)
                if d is None:
                    continue
                out.append({"id": p["id"], "name": p["titre"], "district": d, "lon": pt[0], "lat": pt[1],
                            "total": p["total"], "free": p["actuel"], "open": p["ouvert"],
                            "sensor_fault": p["panne"], "trend": p.get("tendance", 0),
                            "entrance": ([round(loc["entree"][0]["longitude"], 6), round(loc["entree"][0]["latitude"], 6)]
                                         if loc.get("entree") else [pt[0], pt[1]]),
                            "tariff": tariff_line(p["paiement"]["tarif"]["en"])})
            stamp = feed["last_build_date"]  # e.g. "Mon, 30 Nov 2026 12:41:00 +0100"
            with LOCK:
                LIVE.update(carparks=sorted(out, key=lambda x: x["name"]), fetched=stamp,
                            time=stamp.split(" ")[4][:5] if len(stamp.split(" ")) > 4 else stamp, error=None)
        except Exception as e:  # offline is fine: the snapshot is used
            with LOCK:
                LIVE["error"] = f"{type(e).__name__}"
        time.sleep(60)


# ------------------------------------------------------------ directions -----
# Driving directions on OpenStreetMap roads from the public OSRM router
# (router.project-osrm.org). Only the demo car's start and the drop-off point are
# sent. In the pilot we would run our own router. Offline: a straight line.
ROUTER = "https://router.project-osrm.org/route/v1/driving/{a};{b}?overview=full&geometries=geojson&steps=true"
ROUTES = {}


def instruction(step, dest_name):
    m = step["maneuver"]
    kind, mod, name = m["type"], m.get("modifier", ""), step.get("name") or ""
    onto = f" onto {name}" if name else ""
    if kind == "depart":
        return f"Head off{(' on ' + name) if name else ''}"
    if kind == "arrive":
        return f"Arrive at {dest_name}"
    if kind in ("roundabout", "rotary"):
        n = m.get("exit")
        return f"At the roundabout, take the {['', 'first', 'second', 'third', 'fourth', 'fifth'][n] if n and n < 6 else ''} exit{onto}".replace("the  exit", "the exit")
    if kind in ("exit roundabout", "exit rotary"):
        return None
    if mod == "uturn":
        return f"Make a U-turn{onto}"
    if kind == "new name":
        return f"Continue{onto}"
    if kind == "fork":
        return f"Keep {mod.replace('slight ', '')} at the fork{onto}"
    if kind == "merge":
        return f"Merge{onto}"
    if kind in ("on ramp", "off ramp"):
        return f"Take the ramp {mod.replace('slight ', '')}{onto}".strip()
    if kind == "end of road":
        return f"At the end of the road, turn {mod.replace('slight ', '')}{onto}"
    if kind == "continue":
        return f"Continue {mod}{onto}".replace("Continue straight", "Continue straight").strip()
    if mod in ("straight", ""):
        return f"Go straight{onto}"
    return f"Turn {mod}{onto}"


def route(a, b, dest_name):
    key = (round(a[0], 5), round(a[1], 5), round(b[0], 5), round(b[1], 5))
    if key in ROUTES:
        return {**ROUTES[key], "steps": [{**st, "text": st["text"].replace("{dest}", dest_name)} for st in ROUTES[key]["steps"]]}
    try:
        url = ROUTER.format(a=f"{a[0]},{a[1]}", b=f"{b[0]},{b[1]}")
        req = urllib.request.Request(url, headers={"User-Agent": "student-prototype"})
        with urllib.request.urlopen(req, timeout=6) as r:
            d = json.load(r)
        rt = d["routes"][0]
        steps = []
        for st in rt["legs"][0]["steps"]:
            text = instruction(st, "{dest}")
            if text is None:
                continue
            m = st["maneuver"]
            steps.append({"text": text, "type": m["type"], "modifier": m.get("modifier", ""),
                          "distance": round(st["distance"]), "location": m["location"]})
        res = {"source": "osrm", "distance": round(rt["distance"]), "duration": round(rt["duration"]),
               "coords": [[round(x, 6), round(y, 6)] for x, y in rt["geometry"]["coordinates"]], "steps": steps}
        ROUTES[key] = res
        return {**res, "steps": [{**st, "text": st["text"].replace("{dest}", dest_name)} for st in steps]}
    except Exception:
        dist = round(haversine_m(a, b) * ROAD_DETOUR)
        return {"source": "offline", "distance": dist, "duration": round(dist / 1000 / CITY_KMH * 3600),
                "coords": [list(a), list(b)],
                "steps": [{"text": f"Drive to {dest_name}", "type": "depart", "modifier": "straight", "distance": dist, "location": list(a)},
                          {"text": f"Arrive at {dest_name}", "type": "arrive", "modifier": "", "distance": 0, "location": list(b)}]}


def trip_route():
    t = S["trip"]
    if not t or t["status"] not in ("booked", "driving", "parked"):
        return {"error": "No trip"}
    if "route" not in t:
        car = next(c for c in S["cars"] if c["id"] == t["car"])
        target = t["spot"].get("entrance") or [t["spot"]["lon"], t["spot"]["lat"]]
        t["route"] = route((car["lon"], car["lat"]), tuple(target), t["spot"]["name"])
    return t["route"]


# ------------------------------------------------------------------ server ---
def tick_clock():
    if S["clock"] == "real":
        S["time"] = real_minutes()


ACTIONS = {"signup": act_signup, "book": act_book, "unlock": act_unlock, "arrive": act_arrive, "position": act_position,
           "end": act_end, "cancel": act_cancel, "demo": act_demo}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=STATIC, **kw)

    def log_message(self, fmt, *args):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            with LOCK:
                tick_clock()
        if path == "/api/state":
            with LOCK:
                return self.send_json(public_state())
        if path.startswith("/api/plan/"):
            dest = unquote(path.rsplit("/", 1)[1])
            if get_place(dest) is None:
                return self.send_json({"error": "Unknown place"}, 404)
            with LOCK:
                return self.send_json(plan(dest))
        if path == "/api/route":
            with LOCK:
                res = trip_route()  # saved at booking, so this is normally instant
            return self.send_json(res, 404 if "error" in res else 200)
        if path == "/api/search":
            q = parse_qs(urlparse(self.path).query).get("q", [""])[0]
            return self.send_json({"q": q, "results": search(q)})
        if path in ("/ops", "/ops/"):
            self.path = "/ops.html"
        return super().do_GET()

    def do_POST(self):
        name = urlparse(self.path).path.removeprefix("/api/")
        fn = ACTIONS.get(name)
        if not fn:
            return self.send_json({"error": "Unknown action"}, 404)
        n = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return self.send_json({"error": "Bad JSON"}, 400)
        with LOCK:
            tick_clock()
            res = fn(body)
        self.send_json(res, 400 if "error" in res else 200)


def main():
    port, host = 8000, "127.0.0.1"
    args = sys.argv[1:]
    if "--port" in args:
        port = int(args[args.index("--port") + 1])
    if "--lan" in args:
        host = "0.0.0.0"
    if os.environ.get("PORT"):  # hosting services (Render, Railway...) set the port
        port, host = int(os.environ["PORT"]), "0.0.0.0"
    if "--offline" not in args:
        threading.Thread(target=fetch_live, daemon=True).start()
    log("server", "HTTPS", "start", "Server started. The clock follows real time.")
    srv = ThreadingHTTPServer((host, port), Handler)
    print(f"BROOM BROOM prototype running.\n  Customer app:  http://127.0.0.1:{port}\n  Ops and City:  http://127.0.0.1:{port}/ops")
    if host == "0.0.0.0":
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            print(f"  On your phone: http://{s.getsockname()[0]}:{port}")
            s.close()
        except OSError:
            pass
    print(f"  Address search: {len(ADDR):,} addresses on {len(STREETS):,} streets")
    print("Press Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
