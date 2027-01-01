"""Tawaana courier dashboard refresh (runs in GitHub Actions, 9 AM and 6 PM PKT).

Read-only everywhere: it reads Shopify orders and PostEx tracking / payment status, works out the checks,
encrypts everything with the dashboard password and writes data.enc.json (plus an encrypted tracking cache).
Nothing here books, cancels or changes an order or a parcel.

Secrets (GitHub Actions repository secrets, never in this repo):
  SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET   Dev Dashboard app installed on the store (client credentials grant)
  or SHOPIFY_TOKEN                            an Admin API token, if one exists
  POSTEX_TOKEN                                PostEx merchant API token
  DASH_PASSWORD                               password that opens the dashboard
  META_TOKEN (optional)                       Meta Marketing API token with ads_read on the Tawaana ad account
  META_AD_ACCOUNT (optional)                  the Tawaana ad account, act_...
  COSTING_JSON (optional)                     product costs, PostEx contract and margin model as JSON; kept out of
                                              this public repo and only shipped inside the encrypted data file
DEMO=1 runs on generated sample data (for testing the page without secrets).
"""
import base64, difflib, json, os, re, sys, time, zlib
import datetime as dt
from concurrent.futures import ThreadPoolExecutor

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from crypto import encrypt_payload, decrypt_payload  # noqa: E402

CFG = json.load(open(os.path.join(HERE, "config.json")))
PKT = dt.timezone(dt.timedelta(hours=5))
NOW = dt.datetime.now(PKT)
FINAL = {"delivered", "returned", "cancelled"}
PX = "https://api.postex.pk/services/integration/api/order/"
API_VER = "2025-10"
PX_OK = []  # set when PostEx answers any call with 200, so an empty account is not reported as PostEx being down


# ------------------------------------------------------------------ helpers
def ts(s):
    """Any ISO-ish time (with +0500 or Z) -> aware datetime in PKT, or None."""
    if not s:
        return None
    t = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", str(s).strip()).replace("Z", "+00:00")
    try:
        x = dt.datetime.fromisoformat(t)
    except ValueError:
        try:
            x = dt.datetime.strptime(t[:19], "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
    return (x if x.tzinfo else x.replace(tzinfo=PKT)).astimezone(PKT)


def iso(x):
    return x.strftime("%Y-%m-%d %H:%M") if x else None


def day(x):
    return x.strftime("%Y-%m-%d") if x else None


def num(v):
    try:
        return None if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return None


def norm_city(c):
    c = re.sub(r"[^A-Z ]", " ", str(c or "").upper())
    c = re.sub(r"\b(CANTT|CANTONMENT|CITY|DISTRICT|DIST|TEHSIL)\b", " ", c)
    return re.sub(r"\s+", " ", c).strip()


ALIAS = {"LHR": "LAHORE", "ISB": "ISLAMABAD", "KHI": "KARACHI", "RWP": "RAWALPINDI", "PINDI": "RAWALPINDI",
         "GRW": "GUJRANWALA", "GUJRANWALA CANTT": "GUJRANWALA", "FSD": "FAISALABAD", "MULTAN CANTT": "MULTAN",
         "D G KHAN": "DERA GHAZI KHAN", "DG KHAN": "DERA GHAZI KHAN", "D I KHAN": "DERA ISMAIL KHAN", "DI KHAN": "DERA ISMAIL KHAN",
         "SKT": "SIALKOT", "PESH": "PESHAWAR"}


# ------------------------------------------------------------------ Shopify
def shopify_token():
    if os.environ.get("SHOPIFY_TOKEN"):
        return os.environ["SHOPIFY_TOKEN"]
    r = requests.post("https://%s/admin/oauth/access_token" % CFG["shop"], timeout=30, data={
        "grant_type": "client_credentials", "client_id": os.environ["SHOPIFY_CLIENT_ID"],
        "client_secret": os.environ["SHOPIFY_CLIENT_SECRET"]})
    if not r.ok:
        raise RuntimeError("Shopify token request failed (%s): %s" % (r.status_code, r.text[:200]))
    return r.json()["access_token"]


ORDERS_Q = """query($q: String!, $after: String) {
  orders(first: 100, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames test tags discountCodes
      currentTotalPriceSet { shopMoney { amount } }
      currentSubtotalPriceSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      transactions(first: 10) { gateway kind status processedAt amountSet { shopMoney { amount } } }
      totalOutstandingSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      shippingAddress { city province }
      lineItems(first: 30) { nodes { title variantTitle sku currentQuantity originalUnitPriceSet { shopMoney { amount } }
        variant { id inventoryItem { measurement { weight { unit value } } } } } }
      fulfillments(first: 5) { createdAt deliveredAt displayStatus status trackingInfo(first: 1) { company number } }
    }
  }
}"""
UNIT = {"GRAMS": 0.001, "KILOGRAMS": 1.0, "POUNDS": 0.45359237, "OUNCES": 0.028349523}


def shopify_orders(since):
    tok = shopify_token()
    url = "https://%s/admin/api/%s/graphql.json" % (CFG["shop"], API_VER)
    out, after = [], None
    while True:
        r = requests.post(url, timeout=60, headers={"X-Shopify-Access-Token": tok},
                          json={"query": ORDERS_Q, "variables": {"q": "created_at:>=%s" % since, "after": after}})
        r.raise_for_status()
        j = r.json()
        if j.get("errors"):
            raise RuntimeError("Shopify: %s" % str(j["errors"])[:300])
        o = j["data"]["orders"]
        out += o["nodes"]
        if not o["pageInfo"]["hasNextPage"]:
            return out
        after = o["pageInfo"]["endCursor"]


def money(x):
    return float(((x or {}).get("shopMoney") or {}).get("amount") or 0)


def order_rows(raw):
    rows = []
    for o in raw:
        if o.get("test"):
            continue
        kg, missing, items, nw, skus = 0.0, 0, [], [], []
        for li in (o.get("lineItems") or {}).get("nodes") or []:
            q = li.get("currentQuantity") or 0
            if not q:
                continue
            w = ((((li.get("variant") or {}).get("inventoryItem") or {}).get("measurement") or {}).get("weight") or {})
            k = (w.get("value") or 0) * UNIT.get(w.get("unit"), 0.001)
            if k <= 0:
                missing += 1
                nw.append(((li.get("title") or "") + ((" " + li["variantTitle"]) if li.get("variantTitle") and li["variantTitle"] != "Default Title" else "")).strip())
            kg += q * k
            skus.append([li.get("sku") or "", q, float(((li.get("originalUnitPriceSet") or {}).get("shopMoney") or {}).get("amount") or 0)])
            items.append("%dx %s%s" % (q, li.get("title") or "", (" " + li["variantTitle"]) if li.get("variantTitle") and li["variantTitle"] != "Default Title" else ""))
        gw = ", ".join(o.get("paymentGatewayNames") or [])
        outstanding = money(o.get("totalOutstandingSet"))
        # an order added by hand with "payment due later" has no gateway but money outstanding: that is COD too
        cod = bool(re.search(r"cash|cod", gw, re.I)) or (not gw and outstanding > 0)
        tags = [t for t in (o.get("tags") or []) if t in ("PR", "Personal", "HOLD") or t.upper().startswith("TEST")]
        kind = "test" if any(t.upper().startswith("TEST") for t in tags) else "pr" if "PR" in tags else "personal" if "Personal" in tags else "sale"
        pf = [dict(at=iso(ts(t.get("processedAt"))), amt=money(t.get("amountSet")), st=t.get("status"), kind=t.get("kind"))
              for t in (o.get("transactions") or []) if re.search(r"payfast", t.get("gateway") or "", re.I)]
        fs = [f for f in (o.get("fulfillments") or []) if f.get("status") not in ("CANCELLED", "ERROR", "FAILURE")]
        f = fs[0] if fs else {}
        ti = ((f.get("trackingInfo") or [{}]) or [{}])[0] if f else {}
        addr = o.get("shippingAddress") or {}
        rows.append(dict(
            o=o["name"], created=ts(o["createdAt"]), cancelled=ts(o.get("cancelledAt")), fin=o.get("displayFinancialStatus"),
            ful=o.get("displayFulfillmentStatus"), gw=gw, cod=cod, total=money(o.get("currentTotalPriceSet")),
            outstanding=outstanding, ship=money(o.get("totalShippingPriceSet")),
            sub=money(o.get("currentSubtotalPriceSet")), disc=money(o.get("totalDiscountsSet")),
            codes=[c for c in (o.get("discountCodes") or []) if c], kind=kind, skus=skus, pf=pf,
            city=(addr.get("city") or "").strip(), prov=addr.get("province"), kg=round(kg, 3), wmiss=missing, nw=nw, items=", ".join(items)[:140],
            f_at=ts(f.get("createdAt")), f_dl=ts(f.get("deliveredAt")), f_disp=f.get("displayStatus"),
            company=ti.get("company"), tracking=(ti.get("number") or "").strip() or None))
    return rows


# ------------------------------------------------------------------ PostEx
CODES = {"RFD": "Refused at the door", "CNA": "Customer not reachable", "OPN": "Wanted to open the parcel", "ICA": "Address problem",
         "HCR": "Asked to deliver later", "PNA": "Payment not ready"}


def px_get(path, token, params=None):
    for wait in (0, 2, 6):
        if wait:
            time.sleep(wait)
        r = requests.get(PX + path, headers={"token": token}, params=params, timeout=40)
        if r.status_code in (400, 404):
            return None
        if r.status_code == 429 or r.status_code >= 500:
            continue
        r.raise_for_status()
        PX_OK.append(1)
        return r.json()
    return None


def px_cities(token):
    j = px_get("v2/get-operational-city", token) or {}
    return [dict(city=norm_city(c.get("operationalCityName")), delivery=bool(c.get("isDeliveryCity")))
            for c in (j.get("dist") or []) if c.get("operationalCityName")]


def px_list(token, since):
    """Every order booked in PostEx since `since`, in 30-day windows."""
    out, a = {}, dt.date.fromisoformat(since)
    end = NOW.date()
    while a <= end:
        b = min(a + dt.timedelta(days=29), end)
        j = px_get("v1/get-all-order", token, {"orderStatusID": 0, "fromDate": a.isoformat(), "toDate": b.isoformat()}) or {}
        for d in j.get("dist") or []:
            if d.get("trackingNumber"):
                out[str(d["trackingNumber"])] = d
        a = b + dt.timedelta(days=1)
    return out


def px_record(d):
    """One PostEx parcel -> status, attempts, reason, times, money. Same rules as the TLC courier dashboard."""
    hist = d.get("transactionStatusHistory") or []
    code = lambda h: str(h.get("transactionStatusMessageCode") or "")
    msg = lambda h: str(h.get("transactionStatusMessage") or "").strip()
    s = str(d.get("transactionStatus") or "").strip()
    sl = s.lower()
    codes = [code(h) for h in hist]
    if sl == "delivered" or ("0005" in codes and not any(c in ("0039", "0040", "0006") for c in codes)):
        st = "delivered"
    elif sl == "returned" or "0006" in codes:
        st = "returned"
    elif "unbooked" in sl or sl == "booked" or (codes and codes[-1] == "0001" and not d.get("orderPickupDate")):
        st = "awaiting_pickup"
    elif "un-assigned" in sl or "cancel" in sl or "expired" in sl:
        st = "cancelled"
    elif "return" in sl or any(c in ("0039", "0040", "0037", "0032") for c in codes):
        st = "returning"
    else:
        st = "in_transit"
    attempts = [msg(h) for h in hist if code(h) == "0013" or msg(h).lower().startswith("attempt")]
    att = len(attempts) + (1 if st == "delivered" else 0)
    reason = None
    if attempts:
        m = re.search(r"attempt made:\s*([A-Z]{3})", attempts[-1], re.I)
        reason = CODES.get(m.group(1).upper(), attempts[-1]) if m else attempts[-1]
    upd = [ts(h.get("updatedAt")) for h in hist if h.get("updatedAt")]
    delivered = ts(d.get("orderDeliveryDate")) if st == "delivered" else None
    if st == "delivered" and not delivered:
        delivered = next((ts(h.get("updatedAt")) for h in hist if code(h) == "0005"), None)
    picked = ts(d.get("orderPickupDate")) or next((ts(h.get("updatedAt")) for h in hist if code(h) == "0031"), None)
    returned = next((ts(h.get("updatedAt")) for h in reversed(hist) if code(h) == "0006"), None)
    return dict(st=st, att=att if (att or st in FINAL) else None, why=reason, raw=s, last=msg(hist[-1]) if hist else s,
                moved=iso(max([u for u in upd if u], default=None)), booked=iso(ts(d.get("transactionDate"))),
                picked=iso(picked), delivered=iso(delivered), returned=iso(returned),
                ref=str(d.get("orderRefNumber") or "").strip(), pcity=d.get("cityName"),
                cod=num(d.get("invoicePayment")), fee=num(d.get("transactionFee")), tax=num(d.get("transactionTax")),
                rfee=num(d.get("reversalFee")), rtax=num(d.get("reversalTax")), pw=num(d.get("actualWeight")),
                otype=str(d.get("orderType") or d.get("orderTypeName") or d.get("serviceType") or "").strip() or None,
                upfront=num(d.get("upfrontPayment")), reserve=num(d.get("reservePayment")), balance=num(d.get("balancePayment")))


def px_track(token, tracking):
    j = px_get("v1/track-order/%s" % tracking, token)
    d = (j or {}).get("dist") or {}
    return px_record(d) if d else None


def px_pay(token, tracking):
    j = px_get("v1/payment-status/%s" % tracking, token)
    d = (j or {}).get("dist") or {}
    if not d:
        return None
    return dict(settle=bool(d.get("settle")), sdate=day(ts(d.get("settlementDate"))), cpr=d.get("cprNumber_1") or d.get("cprNumber_2"),
                update=day(ts(d.get("upfrontPaymentDate"))))


def postex_all(token, trackings, cache, since):
    listed = px_list(token, since)
    every = sorted(set(trackings) | set(listed))
    # parcels that can no longer change are not asked again: returned, cancelled, or delivered and already paid out
    done = lambda r: r.get("st") in ("returned", "cancelled") or (r.get("st") == "delivered" and (r.get("pay") or {}).get("settle"))
    todo = [t for t in every if not (t in cache and done(cache[t]))]
    with ThreadPoolExecutor(8) as ex:
        got = dict(zip(todo, ex.map(lambda t: px_track(token, t), todo)))
    for t, r in got.items():
        if r is None and t in listed:
            r = px_record(listed[t])
        if r:
            r["_chk"] = NOW.strftime("%Y-%m-%d")
            cache[t] = {**cache.get(t, {}), **r}
    paytodo = [t for t, r in cache.items() if r.get("st") == "delivered" and not (r.get("pay") or {}).get("settle")]
    with ThreadPoolExecutor(8) as ex:
        for t, p in zip(paytodo, ex.map(lambda t: px_pay(token, t), paytodo)):
            if p:
                cache[t]["pay"] = p
    return cache, set(listed)


# ------------------------------------------------------------------ Meta ad spend (optional)
def meta_spend(since):
    """Daily spend and purchases for the Tawaana ad account, or None when no token is set. Read-only."""
    tok = os.environ.get("META_TOKEN")
    acct = os.environ.get("META_AD_ACCOUNT")
    if not tok or not acct:
        return None
    url = "https://graph.facebook.com/v21.0/%s/insights" % acct
    params = {"access_token": tok, "level": "account", "time_increment": 1, "fields": "spend,actions",
              "time_range": json.dumps({"since": since, "until": NOW.strftime("%Y-%m-%d")}), "limit": 500}
    out = []
    try:
        while url:
            r = requests.get(url, params=params, timeout=40)
            if not r.ok:
                print("Meta insights refused (%s): %s" % (r.status_code, ((r.json() if r.headers.get("content-type", "").startswith("application/json") else {}).get("error") or {}).get("message", "")[:120]))
                return {"ok": False, "days": []}
            j = r.json()
            for x in j.get("data") or []:
                buys = sum(float(a.get("value") or 0) for a in x.get("actions") or [] if a.get("action_type") in ("purchase", "offsite_conversion.fb_pixel_purchase"))
                out.append(dict(d=x.get("date_start"), spend=float(x.get("spend") or 0), buys=buys))
            url, params = (j.get("paging") or {}).get("next"), None
    except requests.RequestException:
        print("Meta insights: no answer")
        return {"ok": False, "days": []}
    print("Meta insights: connected, %d days read" % len(out))  # no amounts: Action logs are public
    return {"ok": True, "days": out}


# ------------------------------------------------------------------ checks
def build(orders, px, listed, cities):
    near = set(CFG["near_cities"])
    cov = {c["city"] for c in cities if c.get("delivery", True)}
    covlist = sorted(cov)
    by_ref = {}
    for t, r in px.items():
        by_ref.setdefault(r.get("ref", "").lstrip("#").upper(), []).append(t)
    names = {o["o"].lstrip("#").upper() for o in orders}

    def city_fix(c):
        n = norm_city(c)
        if n in cov:
            return None
        if ALIAS.get(n) in cov:
            return ALIAS[n]
        for part in n.split():
            if ALIAS.get(part, part) in cov and len(part) > 3:
                return ALIAS.get(part, part)
        m = difflib.get_close_matches(n, covlist, n=1, cutoff=0.72)
        return m[0] if m else ""

    parcels, actions, mism = [], {"city": [], "unbooked": [], "not_picked": [], "stuck": [], "cod": []}, []
    tracked = set()
    for o in orders:
        ref = o["o"].lstrip("#").upper()
        ts_ = [o["tracking"]] if o["tracking"] else []
        ts_ += [t for t in by_ref.get(ref, []) if t not in ts_]
        live = not o["cancelled"]
        age_h = (NOW - o["created"]).total_seconds() / 3600
        fixed = city_fix(o["city"])
        base = dict(o=o["o"], d=iso(o["created"]), city=o["city"] or "(blank)", total=o["total"], cod=o["cod"], items=o["items"])
        recent = age_h <= 45 * 24
        if live and not o["f_at"] and not ts_ and recent:
            if fixed is not None:
                actions["city"].append({**base, "fix": fixed or "No close match, check with the customer"})
            if age_h >= CFG["unbooked_hours"]:
                actions["unbooked"].append({**base, "age": round(age_h)})
        if live and o["f_at"] and not o["tracking"]:
            mism.append({**base, "k": "no_tracking", "say": "Fulfilled in Shopify with no tracking number"})
        if live and not o["f_at"] and ts_ and any(px.get(t, {}).get("st") not in ("cancelled", None) for t in ts_):
            mism.append({**base, "k": "not_fulfilled", "t": ts_[0], "say": "Booked in PostEx but still unfulfilled in Shopify"})
        for t in ts_:
            tracked.add(t)
            r = px.get(t)
            if o["company"] and t == o["tracking"] and "postex" not in (o["company"] or "").lower() and not r:
                continue
            p = parcel(o, t, r, near)
            parcels.append(p)
            if not live and r and r["st"] not in ("cancelled", "returned", "returning"):
                mism.append({**base, "k": "cancelled_live", "t": t, "say": "Cancelled in Shopify but PostEx shows %s" % (r.get("raw") or r["st"])})
            if r and r.get("cod") is not None and live:
                want = o["total"] if o["cod"] else 0.0
                if o["fin"] in ("PAID", "PARTIALLY_REFUNDED", "REFUNDED") and not o["cod"]:
                    want = 0.0
                if abs((r["cod"] or 0) - want) > 1:
                    mism.append({**base, "k": "cod_diff", "t": t, "say": "PostEx will collect Rs %s; Shopify expects Rs %s" % (f"{r['cod']:,.0f}", f"{want:,.0f}")})
            if r and r.get("pw") and o["kg"] and r["pw"] > o["kg"] + CFG["weight_tolerance_kg"]:
                mism.append({**base, "k": "weight_over", "t": t, "say": "PostEx weight %.2f kg vs %.2f kg in Shopify" % (r["pw"], o["kg"])})
            if r and o["fin"] in ("REFUNDED", "VOIDED") and r["st"] not in ("cancelled", "returned", "returning"):
                mism.append({**base, "k": "refunded_live", "t": t, "say": "Refunded/voided in Shopify but PostEx shows %s" % r.get("raw")})
            # action lists
            if p["st"] == "awaiting_pickup" and p["bk"]:
                hrs = (NOW - ts(p["bk"])).total_seconds() / 3600
                if hrs >= CFG["pickup_hours"]:
                    actions["not_picked"].append({**base, "t": t, "bk": p["bk"], "age": round(hrs)})
            if p["st"] in ("in_transit", "returning") and live:
                still = (NOW - ts(p["moved"])).days if p["moved"] else None
                if p["st"] == "returning" or (p["over"] or 0) > 0 or (still is not None and still >= CFG["stuck_days"]) or (p["att"] or 0) >= 1:
                    actions["stuck"].append({**base, "t": t, "st": p["st"], "last": p["last"], "att": p["att"], "why": p["why"],
                                             "still": still, "over": p["over"], "hd": p["hd"]})
            if p["st"] == "delivered" and (p["cod"] or 0) > 0 and not p["settle"] and p["dl"]:
                dd = (NOW - ts(p["dl"])).days
                if dd >= CFG["cod_settle_days"]:
                    actions["cod"].append({**base, "t": t, "dl": p["dl"], "amt": p["cod"], "days": dd})
    for t, r in px.items():
        if t not in tracked and r.get("ref", "").lstrip("#").upper() not in names and (r.get("booked") or "") >= CFG["since"]:
            mism.append(dict(o=r.get("ref") or "(no ref)", d=r.get("booked"), city=r.get("pcity") or "", total=r.get("cod") or 0, cod=True, items="",
                             k="not_in_shopify", t=t, say="Booked in PostEx with no matching Shopify order (%s)" % (r.get("raw") or r["st"])))
            parcels.append(parcel(dict(o=r.get("ref") or t, city=r.get("pcity") or "", f_at=None, created=ts(r.get("booked")), kg=0, ship=0,
                                       total=r.get("cod") or 0, cod=True, cancelled=None), t, r, near))
    return parcels, actions, mism


def add_workdays(d, n):
    """d + n working days (Sunday is not a working day), at 23:59 of the last day."""
    while n > 0:
        d += dt.timedelta(days=1)
        if d.weekday() != 6:
            n -= 1
    return d.replace(hour=23, minute=59, second=0, microsecond=0)


def workdays_between(a, b):
    """Working days after a's date up to and including b's date (Sundays skipped)."""
    if not a or not b or b.date() <= a.date():
        return 0
    n, d = 0, a.date()
    while d < b.date():
        d += dt.timedelta(days=1)
        if d.weekday() != 6:
            n += 1
    return n


def promise_days(g):
    return CFG["promise_days_near" if g == "near" else "promise_days_far"]


def parcel(o, t, r, near):
    r = r or {}
    hd_dt = o.get("f_at") or ts(r.get("booked")) or o.get("created")
    pcity = norm_city(r.get("pcity") or o.get("city"))
    pcity = ALIAS.get(pcity, pcity)
    g = "near" if pcity in near else "far"
    st = r.get("st") or ("delivered" if o.get("f_dl") else "unknown")
    dl = ts(r.get("delivered")) or (o.get("f_dl") if not r else None)
    # Promise clock starts at PostEx's pickup scan (Jibran, 1 Jan 2027): 2 working days near Gujranwala/Lahore,
    # 4 elsewhere (Karachi etc.); Sundays don't count. A parcel not yet picked up has no due date.
    pk_dt = ts(r.get("picked"))
    due = add_workdays(pk_dt, promise_days(g)) if pk_dt else None
    days = workdays_between(pk_dt, dl) if (dl and pk_dt and st == "delivered") else None
    over = workdays_between(due, NOW) if (due and st in ("in_transit", "returning") and NOW > due) else 0
    pay = r.get("pay") or {}
    return dict(o=o["o"], t=t, city=(pcity or "").title() or "(blank)", g=g, hd=day(hd_dt), bk=r.get("booked"),
                pk=r.get("picked"), dl=iso(dl), wd=promise_days(g), rt=r.get("returned"), st=st, att=r.get("att"), why=r.get("why"), last=r.get("last") or r.get("raw"),
                moved=r.get("moved"), due=iso(due), days=days, ontime=(st == "delivered" and dl is not None and due is not None and dl <= due),
                judged=(st == "delivered" or (over > 0)), over=over,
                cod=r.get("cod"), fee=r.get("fee"), tax=r.get("tax"), rfee=r.get("rfee"), rtax=r.get("rtax"), pw=r.get("pw"),
                sw=o.get("kg"), ship=o.get("ship"), total=o.get("total"), otype=r.get("otype"),
                od=day(o.get("created")), sub=o.get("sub"), disc=o.get("disc"), codes=o.get("codes") or [], kind=o.get("kind") or "sale",
                skus=o.get("skus") or [], pay="cod" if o.get("cod") else ("payfast" if o.get("pf") else "other"), settle=bool(pay.get("settle")), sdate=pay.get("sdate"), cpr=pay.get("cpr"),
                src="postex" if r else "shopify")


def payload(orders, parcels, actions, mism, cities, live, meta=None):
    days = {}
    for o in orders:
        k = day(o["created"])
        x = days.setdefault(k, dict(d=k, orders=0, cancelled=0, booked=0, picked=0))
        x["cancelled" if o["cancelled"] else "orders"] += 1
    for p in parcels:
        for f, key in (("bk", "booked"), ("pk", "picked")):
            if p.get(f):
                k = p[f][:10]
                days.setdefault(k, dict(d=k, orders=0, cancelled=0, booked=0, picked=0))[key] += 1
    # hour-of-day of orders in the last 30 days (for the cut-off view)
    hours = [0] * 24
    for o in orders:
        if not o["cancelled"] and o["created"] >= NOW - dt.timedelta(days=30):
            hours[o["created"].hour] += 1
    act_n = sum(len(v) for v in actions.values()) + len(mism)
    cfg = dict(CFG)
    try:
        cfg.update(json.loads(os.environ.get("COSTING_JSON") or "{}"))
    except ValueError:
        print("COSTING_JSON is not valid JSON; profit figures are off")
    return dict(v=1, app=dict(as_of=NOW.strftime("%Y-%m-%d %H:%M"), since=CFG["since"], live=live, cfg=cfg, cities=len(cities), action_count=act_n),
                daily=sorted(days.values(), key=lambda x: x["d"]), hours=hours, parcels=parcels, actions=actions, mism=mism,
                weights=weight_rows(orders), meta=meta,
                unshipped=[dict(o=o["o"], d=day(o["created"]), kind=o["kind"], total=o["total"], skus=o["skus"], codes=o["codes"], pay="cod" if o["cod"] else ("payfast" if o["pf"] else "other"))
                           for o in orders if not o["cancelled"] and o["kind"] != "test" and not o["tracking"]],
                payfast=[dict(o=o["o"], d=iso(o["created"]), tx=o["pf"], total=o["total"], disc=o["disc"], codes=o["codes"], cancelled=bool(o["cancelled"]))
                         for o in orders if o["pf"]])


def weight_rows(orders):
    """Products sold in the last 60 days that have no weight in Shopify (PostEx then gets the 0.5 kg default)."""
    seen, cut = {}, NOW - dt.timedelta(days=60)
    for o in orders:
        if o["created"] >= cut and not o["cancelled"]:
            for it in o["nw"]:
                seen[it] = seen.get(it, 0) + 1
    return [dict(item=k, orders=v) for k, v in sorted(seen.items(), key=lambda kv: -kv[1])]


# ------------------------------------------------------------------ run
def load_enc(path, pw):
    try:
        return decrypt_payload(json.load(open(path)), pw)
    except Exception:  # noqa: BLE001 - missing or old file: start clean
        return None


def main():
    demo = os.environ.get("DEMO") == "1"
    pw = os.environ.get("DASH_PASSWORD") or ("demo" if demo else None)
    if not pw:
        raise SystemExit("DASH_PASSWORD is not set")
    cache_path = os.path.join(ROOT, "cache.enc.json")
    c = load_enc(cache_path, pw) or {}
    cache = json.loads(zlib.decompress(base64.b64decode(c["z"]))) if "z" in c else {}
    if demo:
        import sample
        raw, cities, (cache, listed) = sample.make(NOW)
        live = {"shopify": True, "postex": True}
    else:
        raw = shopify_orders(CFG["since"])
        tok = os.environ["POSTEX_TOKEN"]
        try:
            cities = px_cities(tok)
        except Exception:  # noqa: BLE001
            cities = []
        if len(cities) < 100:
            cities = [dict(city=norm_city(x["city"]), delivery=x["service"]) for x in json.load(open(os.path.join(HERE, "coverage.json")))]
        orders0 = order_rows(raw)
        cache, listed = postex_all(tok, [o["tracking"] for o in orders0 if o["tracking"]], cache, CFG["since"])
        live = {"shopify": True, "postex": bool(PX_OK) or bool(cache)}
    orders = order_rows(raw)
    parcels, actions, mism = build(orders, cache, listed, cities)
    from collections import Counter  # status words only, no customer data: Action logs are public
    print("PostEx raw statuses:", dict(Counter((r.get("st"), r.get("raw")) for r in cache.values())))
    print("Dashboard parcel statuses:", dict(Counter(p["st"] for p in parcels)), "src:", dict(Counter(p["src"] for p in parcels)))
    meta = None if demo else meta_spend(CFG["since"])
    P = payload(orders, parcels, actions, mism, cities, live, meta)
    enc = encrypt_payload(P, pw)
    assert decrypt_payload(enc, pw)["app"]["as_of"] == P["app"]["as_of"]
    out = os.environ.get("OUT_DIR", ROOT)
    json.dump(enc, open(os.path.join(out, "data.enc.json"), "w"))
    if not demo:
        json.dump(encrypt_payload({"z": base64.b64encode(zlib.compress(json.dumps(cache).encode(), 9)).decode()}, pw), open(cache_path, "w"))
    if os.environ.get("PLAIN"):
        json.dump(P, open(os.path.join(out, "data.plain.json"), "w"), indent=1, default=str)
    print(json.dumps({"ok": True, "as_of": P["app"]["as_of"], "orders": len(orders), "parcels": len(parcels),
                      "actions": {k: len(v) for k, v in actions.items()}, "mismatches": len(mism)}))


if __name__ == "__main__":
    main()
