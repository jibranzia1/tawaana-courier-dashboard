"""Tawaana daily orders run: 11 AM PKT, Monday to Saturday (GitHub Actions).

1. Books every unfulfilled Shopify order with PostEx: COD is the order's outstanding amount, so PR and
   prepaid orders go at COD 0. Then it marks the order fulfilled in Shopify with the tracking number.
   It skips cancelled and test orders, orders tagged HOLD, and orders already in PostEx under the same
   order number. It also skips orders whose city, phone or name PostEx can't take, and lists them in the email.
2. Collects every PostEx parcel booked since the last run, including ones the team booked by hand.
3. Makes one PostEx loadsheet for those parcels (Gujranwala pickup).
4. Emails the labels, the packing slips and the loadsheet to the owner, with the date in the subject.

Logs show order numbers and counts only. This repo is public, so no names, phones or addresses go in them.

Secrets: SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (or SHOPIFY_TOKEN), POSTEX_TOKEN, GMAIL_APP_PASSWORD.
Env: DRY_RUN=1 books nothing, fulfils nothing and makes no loadsheet. It still emails labels for parcels
already booked, the packing slips and a preview of what it would book, with "TEST" in the subject.
FORCE=1 runs on a Sunday too.
"""
import datetime as dt
import difflib, html, io, json, os, re, smtplib, sys, time, traceback
from email.message import EmailMessage

import requests
from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
CFG = json.load(open(os.path.join(HERE, "config.json")))
STATE = os.path.join(HERE, "state.json")
PKT = dt.timezone(dt.timedelta(hours=5))
NOW = dt.datetime.now(PKT)
PX = "https://api.postex.pk/services/integration/api/order/"
API_VER = "2025-10"
DRY = os.environ.get("DRY_RUN", "0") == "1"
FORCE = os.environ.get("FORCE", "0") == "1"
LOG = []


def log(*a):
    s = " ".join(str(x) for x in a)
    LOG.append(s)
    print(s, flush=True)


# ------------------------------------------------------------------ helpers
def ts(s):
    if not s:
        return None
    t = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", str(s).strip()).replace("Z", "+00:00")
    for f in (lambda: dt.datetime.fromisoformat(t), lambda: dt.datetime.strptime(t[:19], "%Y-%m-%d %H:%M:%S")):
        try:
            x = f()
            return (x if x.tzinfo else x.replace(tzinfo=PKT)).astimezone(PKT)
        except ValueError:
            pass
    return None


def norm_city(c):
    c = re.sub(r"[^A-Z ]", " ", str(c or "").upper())
    c = re.sub(r"\b(CANTT|CANTONMENT|CITY|DISTRICT|DIST|TEHSIL)\b", " ", c)
    return re.sub(r"\s+", " ", c).strip()


ALIAS = {"LHR": "LAHORE", "ISB": "ISLAMABAD", "KHI": "KARACHI", "RWP": "RAWALPINDI", "PINDI": "RAWALPINDI",
         "GRW": "GUJRANWALA", "FSD": "FAISALABAD", "D G KHAN": "DERA GHAZI KHAN", "DG KHAN": "DERA GHAZI KHAN",
         "D I KHAN": "DERA ISMAIL KHAN", "DI KHAN": "DERA ISMAIL KHAN", "SKT": "SIALKOT", "PESH": "PESHAWAR"}


def phone(p):
    d = re.sub(r"\D", "", str(p or ""))
    if d.startswith("0092"):
        d = d[4:]
    if d.startswith("92") and len(d) == 12:
        d = d[2:]
    if len(d) == 10 and d.startswith("3"):
        d = "0" + d
    return d if re.fullmatch(r"03\d{9}", d) else None


def money(x):
    return float(((x or {}).get("shopMoney") or {}).get("amount") or 0)


def fmt_day(d):
    return d.strftime("%a %d %b %Y").replace(" 0", " ")


# ------------------------------------------------------------------ Shopify
def shopify_token():
    if os.environ.get("SHOPIFY_TOKEN"):
        return os.environ["SHOPIFY_TOKEN"]
    r = requests.post("https://%s/admin/oauth/access_token" % CFG["shop"], timeout=30, data={
        "grant_type": "client_credentials", "client_id": os.environ["SHOPIFY_CLIENT_ID"],
        "client_secret": os.environ["SHOPIFY_CLIENT_SECRET"]})
    if not r.ok:
        raise RuntimeError("Shopify token request failed (%s)" % r.status_code)
    return r.json()["access_token"]


class Shopify:
    def __init__(self):
        self.tok = shopify_token()
        self.url = "https://%s/admin/api/%s/graphql.json" % (CFG["shop"], API_VER)
        self.warnings = set()

    def gql(self, q, v=None):
        for wait in (0, 2, 6):
            if wait:
                time.sleep(wait)
            r = requests.post(self.url, timeout=60, headers={"X-Shopify-Access-Token": self.tok}, json={"query": q, "variables": v or {}})
            if r.status_code == 429 or r.status_code >= 500:
                continue
            r.raise_for_status()
            j = r.json()
            for e in j.get("errors") or []:
                m = str(e.get("message", ""))[:200]
                if "throttled" in m.lower():
                    break
                self.warnings.add(m)
            else:
                if j.get("data") is None:
                    raise RuntimeError("Shopify: %s" % "; ".join(sorted(self.warnings))[:400])
                return j["data"]
        raise RuntimeError("Shopify did not answer")


ORDERS_Q = """query($q: String!, $after: String) {
  orders(first: 50, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt cancelledAt test tags displayFinancialStatus displayFulfillmentStatus phone email
      totalOutstandingSet { shopMoney { amount } }
      shippingAddress { name firstName lastName address1 address2 city province phone }
      lineItems(first: 30) { nodes { title variantTitle sku currentQuantity } }
      fulfillmentOrders(first: 10) { nodes { id status } }
    }
  }
}"""

FULFIL_M = """mutation($f: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $f) { fulfillment { id status } userErrors { field message } }
}"""


def shopify_orders(sh, query):
    out, after = [], None
    while True:
        d = sh.gql(ORDERS_Q, {"q": query, "after": after})["orders"]
        out += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            return out
        after = d["pageInfo"]["endCursor"]


def items_of(o):
    rows = []
    for li in (o.get("lineItems") or {}).get("nodes") or []:
        q = li.get("currentQuantity") or 0
        if q:
            v = li.get("variantTitle") if li.get("variantTitle") not in (None, "", "Default Title") else ""
            rows.append(dict(title=li.get("title") or "", variant=v, sku=li.get("sku") or "", qty=q))
    return rows


def addr_of(o):
    a = o.get("shippingAddress") or {}
    name = (a.get("name") or " ".join(x for x in (a.get("firstName"), a.get("lastName")) if x)).strip()
    street = ", ".join(x.strip() for x in (a.get("address1"), a.get("address2")) if x and x.strip())
    return dict(name=name, street=street, city=(a.get("city") or "").strip(), phone=phone(a.get("phone") or o.get("phone")),
                phone_raw=a.get("phone") or o.get("phone") or "")


# ------------------------------------------------------------------ PostEx
class PostEx:
    def __init__(self):
        self.tok = os.environ["POSTEX_TOKEN"]

    def req(self, method, path, raw=False, **kw):
        last = None
        for wait in (0, 3, 8):
            if wait:
                time.sleep(wait)
            r = requests.request(method, PX + path, headers={"token": self.tok}, timeout=90, **kw)
            last = r
            if r.status_code == 429 or r.status_code >= 500:
                continue
            break
        if raw:
            return last
        try:
            return last.json()
        except ValueError:
            return {"statusCode": str(last.status_code), "statusMessage": last.text[:200]}

    def cities(self):
        j = self.req("GET", "v2/get-operational-city")
        return {norm_city(c["operationalCityName"]): c["operationalCityName"] for c in (j.get("dist") or [])
                if c.get("operationalCityName") and c.get("isDeliveryCity", True)}

    def pickup(self):
        j = self.req("GET", "v1/get-merchant-address", params={"cityName": CFG["pickup_city"]})
        rows = j.get("dist") or []
        if not rows:
            j = self.req("GET", "v1/get-merchant-address")
            rows = [r for r in (j.get("dist") or []) if norm_city(r.get("cityName")) == norm_city(CFG["pickup_city"])] or (j.get("dist") or [])
        if not rows:
            raise RuntimeError("PostEx has no pickup address on this account")
        return rows[0]

    def orders(self, a, b):
        out = []
        d = a
        while d <= b:
            e = min(d + dt.timedelta(days=29), b)
            j = self.req("GET", "v1/get-all-order", params={"orderStatusID": 0, "fromDate": d.isoformat(), "toDate": e.isoformat()})
            out += [x for x in (j.get("dist") or []) if x.get("trackingNumber")]
            d = e + dt.timedelta(days=1)
        return out

    def create(self, body):
        return self.req("POST", "v3/create-order", json=body)

    def labels(self, trackings):
        w = PdfWriter()
        for i in range(0, len(trackings), 10):
            for path in ("v1/get-invoice", "v1/getinvoice"):
                r = self.req("GET", path, raw=True, params={"trackingNumbers": ",".join(trackings[i:i + 10])})
                if r.ok and r.content[:4] == b"%PDF":
                    break
            if r.ok and r.content[:4] == b"%PDF":
                for p in PdfReader(io.BytesIO(r.content)).pages:
                    w.add_page(p)
            else:
                log("label batch failed", r.status_code, r.text[:120].replace("\n", " "))
        if not w.pages:
            return None
        b = io.BytesIO()
        w.write(b)
        return b.getvalue()

    def loadsheet(self, trackings, address):
        tries = [{"trackingNumbers": trackings, "pickupAddress": address}, {"trackingNumbers": trackings}]
        for body in tries:
            r = self.req("POST", "v2/generate-load-sheet", raw=True, json=body)
            if r.ok and r.content[:4] == b"%PDF":
                return r.content, None
            msg = r.text[:200].replace("\n", " ")
        return None, msg


# ------------------------------------------------------------------ packing slips
def slips_pdf(rows):
    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    W, H = A4
    L, R = 20 * mm, W - 20 * mm
    for s in rows:
        y = H - 22 * mm
        c.setFont("Helvetica-Bold", 22); c.drawString(L, y, "TAWAANA")
        c.setFont("Helvetica-Bold", 10); c.drawRightString(R, y + 4, "Order %s" % s["order"])
        c.setFont("Helvetica", 9)
        c.drawRightString(R, y - 8, s["date"]); c.drawRightString(R, y - 19, "Packing slip")
        c.drawString(L, y - 14, "tawaana.com")
        y -= 28; c.setLineWidth(0.8); c.line(L, y, R, y)
        y -= 22
        c.setFont("Helvetica-Bold", 11); c.drawString(L, y, "Ship to"); c.drawString(W / 2 + 5 * mm, y, "Shipping")
        c.setFont("Helvetica", 9.5)
        yy = y - 16
        for line in [s["name"]] + wrap(s["street"], 52) + [s["city"] + ", Pakistan", s["phone"]]:
            if line:
                c.drawString(L, yy, line); yy -= 12.5
        c.drawString(W / 2 + 5 * mm, y - 16, "PostEx")
        c.drawString(W / 2 + 5 * mm, y - 28.5, "Tracking: %s" % s["tracking"])
        y = min(yy, y - 40) - 18
        c.setFont("Helvetica-Bold", 8); c.setFillGray(0.35)
        c.drawString(L + 2, y, "Item"); c.drawString(L + 105 * mm, y, "SKU"); c.drawString(L + 150 * mm, y, "Qty")
        c.setFillGray(0); y -= 6; c.setLineWidth(0.4); c.line(L, y, R, y)
        for it in s["items"]:
            y -= 14
            c.setFont("Helvetica", 9.5); c.drawString(L + 2, y, it["title"][:60])
            c.drawString(L + 105 * mm, y, it["sku"]); c.drawString(L + 150 * mm, y, str(it["qty"]))
            if it["variant"]:
                y -= 11; c.setFont("Helvetica", 8.5); c.setFillGray(0.45); c.drawString(L + 2, y, it["variant"]); c.setFillGray(0)
            y -= 7; c.setStrokeGray(0.85); c.line(L, y, R, y); c.setStrokeGray(0)
        y -= 26
        c.setFont("Helvetica", 8.5); c.setFillGray(0.4); c.drawCentredString(W / 2, y, "Thank you for cooking with Tawaana."); c.setFillGray(0)
        c.showPage()
    c.save()
    return b.getvalue()


def wrap(t, n):
    out, cur = [], ""
    for w in (t or "").split():
        if len(cur) + len(w) + 1 > n and cur:
            out.append(cur); cur = w
        else:
            cur = (cur + " " + w).strip()
    return out + ([cur] if cur else [])


# ------------------------------------------------------------------ email
def send(subject, body_html, files):
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, "Tawaana orders <%s>" % CFG["email_from"], CFG["email_to"]
    msg.set_content(re.sub(r"<[^>]+>", "", body_html.replace("<br>", "\n").replace("</tr>", "\n")))
    msg.add_alternative(body_html, subtype="html")
    for name, data in files:
        msg.add_attachment(data, maintype="application", subtype="pdf", filename=name)
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=60) as s:
        s.login(CFG["email_from"], os.environ["GMAIL_APP_PASSWORD"].replace(" ", ""))
        s.send_message(msg)


def table(head, rows):
    th = "".join('<th style="text-align:left;padding:6px 10px;border-bottom:1px solid #ccc;font-size:12px;color:#555">%s</th>' % h for h in head)
    tr = "".join("<tr>%s</tr>" % "".join('<td style="padding:6px 10px;border-bottom:1px solid #eee;font-size:13px">%s</td>' % html.escape(str(c)) for c in r) for r in rows)
    return '<table style="border-collapse:collapse;margin:8px 0 18px">%s%s</table>' % ("<tr>%s</tr>" % th, tr)


# ------------------------------------------------------------------ run
def window_start():
    try:
        last = ts(json.load(open(STATE))["last_run"])
        if last and NOW - last < dt.timedelta(days=4):
            return last
    except (OSError, ValueError, KeyError):
        pass
    d = NOW.date() - dt.timedelta(days=1)
    if d.weekday() == 6:
        d -= dt.timedelta(days=1)
    return dt.datetime.combine(d, dt.time(11, 0), PKT)


def main():
    if NOW.weekday() == 6 and not FORCE:
        log("Sunday: no pickup, nothing to do.")
        return
    start = window_start()
    log("Run", NOW.strftime("%Y-%m-%d %H:%M"), "PKT; window from", start.strftime("%Y-%m-%d %H:%M"), "; dry run" if DRY else "")
    sh, px = Shopify(), PostEx()
    cities = px.cities()
    pick = px.pickup()
    pick_code = pick.get("addressCode")

    # Already in PostEx (last 30 days): never book an order number twice.
    px_recent = px.orders(NOW.date() - dt.timedelta(days=30), NOW.date())
    in_px = {}
    for p in px_recent:
        ref = str(p.get("orderRefNumber") or "").strip()
        st = str(p.get("transactionStatus") or p.get("orderStatus") or "").lower()
        if ref and "cancel" not in st:
            in_px[ref] = str(p["trackingNumber"])

    # 1. Book unfulfilled orders.
    since = (NOW - dt.timedelta(days=CFG["book_lookback_days"])).date().isoformat()
    todo = shopify_orders(sh, "fulfillment_status:unfulfilled status:open created_at:>=%s" % since)
    booked, skipped, preview = [], [], []
    for o in todo:
        name = o["name"]
        tags = [t.upper() for t in o.get("tags") or []]
        if o.get("test") or o.get("cancelledAt") or o.get("displayFinancialStatus") in ("REFUNDED", "VOIDED"):
            continue
        if CFG["hold_tag"].upper() in tags:
            skipped.append((name, "Tagged %s" % CFG["hold_tag"])); continue
        fos = [f["id"] for f in (o.get("fulfillmentOrders") or {}).get("nodes") or [] if f.get("status") in ("OPEN", "IN_PROGRESS")]
        if not fos:
            continue
        a, items = addr_of(o), items_of(o)
        if not items:
            continue
        if name in in_px:
            tr = in_px[name]
            log(name, "already in PostEx", tr, "- marking fulfilled only")
            if not DRY:
                fulfil(sh, fos, tr, name, skipped)
            continue
        city = cities.get(ALIAS.get(norm_city(a["city"]), norm_city(a["city"])))
        if not city:
            m = difflib.get_close_matches(norm_city(a["city"]), list(cities), n=1, cutoff=0.86)
            city = cities[m[0]] if m else None
        why = None
        if not a["name"]:
            why = "No customer name (check the app's customer data access)"
        elif not a["street"]:
            why = "No street address"
        elif not a["phone"]:
            why = "Phone missing or not a 03xx mobile number"
        elif not city:
            why = "City '%s' is not a PostEx delivery city" % a["city"]
        if why:
            skipped.append((name, why)); continue
        cod = int(round(money(o.get("totalOutstandingSet"))))
        body = {
            "orderRefNumber": name, "invoicePayment": str(cod), "customerName": a["name"], "customerPhone": a["phone"],
            "deliveryAddress": a["street"], "cityName": city, "invoiceDivision": 0, "items": sum(i["qty"] for i in items),
            "orderType": "Normal", "transactionNotes": CFG["transaction_notes"], "pickupAddressCode": pick_code,
            "storeAddressCode": pick_code,
            "orderDetail": " ".join("[ %d x %s%s - %s ]" % (i["qty"], i["title"], (" " + i["variant"]) if i["variant"] else "", i["sku"]) for i in items)[:250],
        }
        if DRY:
            preview.append((name, city, cod)); log(name, "would book: COD", cod, city); continue
        r = px.create(body)
        tr = str(((r.get("dist") or {}).get("trackingNumber")) or "")
        if str(r.get("statusCode")) != "200" or not tr:
            skipped.append((name, "PostEx refused: %s" % str(r.get("statusMessage"))[:120])); log(name, "PostEx refused"); continue
        log(name, "booked", tr, "COD", cod)
        booked.append(name)
        in_px[name] = tr
        fulfil(sh, fos, tr, name, skipped)

    # 2. Everything booked since the last run (by this job or by hand).
    fresh = []
    for p in px.orders(start.date(), NOW.date()):
        t = ts(p.get("transactionDate") or p.get("orderDate"))
        st = str(p.get("transactionStatus") or p.get("orderStatus") or "").lower()
        if t and t >= start and "cancel" not in st and not p.get("orderPickupDate"):
            fresh.append(p)
    seen, parcels = set(), []
    for p in sorted(fresh, key=lambda p: str(p.get("orderRefNumber"))):
        if str(p["trackingNumber"]) not in seen:
            seen.add(str(p["trackingNumber"])); parcels.append(p)
    trackings = [str(p["trackingNumber"]) for p in parcels]
    log("Parcels in window:", len(trackings))

    # Shopify detail for the packing slips.
    by_name = {}
    refs = sorted({str(p.get("orderRefNumber") or "").strip() for p in parcels} - {""})
    for i in range(0, len(refs), 25):
        q = " OR ".join("name:%s" % r.lstrip("#") for r in refs[i:i + 25])
        for o in shopify_orders(sh, q):
            by_name[o["name"]] = o

    # 3. Loadsheet, 4. labels and slips.
    files, ls_note, ls_name = [], None, None
    stamp = NOW.strftime("%d %b %Y").lstrip("0")
    if trackings:
        lab = px.labels(trackings)
        if lab:
            files.append(("Tawaana PostEx labels %s.pdf" % stamp, lab))
        if DRY:
            ls_note = "Test run: no loadsheet made."
        else:
            pdf, err = px.loadsheet(trackings, pick_code)
            if not pdf and booked:
                mine = [in_px[n] for n in booked]
                pdf, err = px.loadsheet(mine, pick_code)
                if pdf:
                    ls_note = "Loadsheet covers only the %d parcels booked by this run; the others may already be on one." % len(mine)
            if pdf:
                files.append(("Tawaana PostEx loadsheet %s.pdf" % stamp, pdf))
                m = re.search(rb"LDS-[A-Z0-9]+", pdf)
                ls_name = m.group(0).decode() if m else None
            else:
                ls_note = "PostEx did not make a loadsheet (%s). Make it in the PostEx app before the rider comes." % (err or "no reply")
        slips = []
        for p in parcels:
            o = by_name.get(str(p.get("orderRefNumber") or "").strip())
            if not o:
                continue
            a = addr_of(o)
            slips.append(dict(order=o["name"], date=fmt_day(ts(o["createdAt"])), name=a["name"], street=a["street"], city=a["city"],
                              phone=a["phone_raw"], tracking=str(p["trackingNumber"]), items=items_of(o)))
        if slips:
            files.append(("Tawaana packing slips %s.pdf" % stamp, slips_pdf(slips)))

    # Email.
    rows = []
    for p in parcels:
        o = by_name.get(str(p.get("orderRefNumber") or "").strip())
        rows.append((p.get("orderRefNumber") or "", p.get("customerName") or (addr_of(o)["name"] if o else ""),
                     p.get("cityName") or "", "Rs {:,}".format(int(float(p.get("invoicePayment") or 0))), p["trackingNumber"],
                     ", ".join("%dx %s%s" % (i["qty"], i["title"], (" " + i["variant"]) if i["variant"] else "") for i in items_of(o)) if o else ""))
    total_cod = sum(int(float(p.get("invoicePayment") or 0)) for p in parcels)
    subj = "%sTawaana orders, %s: %d parcel%s" % ("TEST · " if DRY else "", fmt_day(NOW), len(parcels), "" if len(parcels) == 1 else "s")
    parts = ['<div style="font-family:Arial,sans-serif;color:#1d1d1f;max-width:760px">',
             "<h2 style=\"margin:0 0 4px\">Tawaana orders, %s</h2>" % fmt_day(NOW),
             '<p style="margin:0 0 16px;color:#555">Parcels booked since %s. Pickup: %s.</p>' % (start.strftime("%a %d %b, %I:%M %p").replace(" 0", " "), html.escape(pick.get("address") or CFG["pickup_city"]))]
    if parcels:
        parts.append("<p><b>%d parcel%s</b> · COD to collect Rs %s%s</p>" % (len(parcels), "" if len(parcels) == 1 else "s", f"{total_cod:,}",
                     " · loadsheet %s" % ls_name if ls_name else ""))
        parts.append(table(["Order", "Customer", "City", "COD", "Tracking", "Items"], rows))
        parts.append("<p>Attached: PostEx labels (stick on top of the box), packing slips (inside the box) and the loadsheet (rider signs it).</p>")
    else:
        parts.append("<p>No parcels were booked since the last run, so there is nothing to hand over today.</p>")
    if ls_note:
        parts.append('<p style="color:#9a3412"><b>Loadsheet:</b> %s</p>' % html.escape(ls_note))
    if preview:
        parts.append("<h3>Would book (test run)</h3>" + table(["Order", "City", "COD"], [(n, c, "Rs {:,}".format(d)) for n, c, d in preview]))
    if skipped:
        parts.append('<h3 style="color:#9a3412">Not booked, needs you</h3>' + table(["Order", "Why"], skipped))
    if sh.warnings:
        parts.append('<p style="color:#9a3412;font-size:12px">Shopify said: %s</p>' % html.escape("; ".join(sorted(sh.warnings))[:500]))
    parts.append('<p style="color:#888;font-size:12px">Sent automatically at %s PKT. Runs Monday to Saturday at 11 AM.</p></div>' % NOW.strftime("%I:%M %p").lstrip("0"))
    send(subj, "".join(parts), files)
    log("Email sent:", len(parcels), "parcels,", len(files), "files,", len(booked), "booked,", len(skipped), "skipped")
    if not DRY:
        json.dump({"last_run": NOW.isoformat()}, open(STATE, "w"))


def fulfil(sh, fos, tracking, name, skipped):
    f = {"lineItemsByFulfillmentOrder": [{"fulfillmentOrderId": x} for x in fos], "notifyCustomer": bool(CFG["notify_customer"]),
         "trackingInfo": {"company": "PostEx", "number": tracking, "url": "https://postex.pk/tracking?cn=%s" % tracking}}
    try:
        d = sh.gql(FULFIL_M, {"f": f})["fulfillmentCreate"]
        if d.get("userErrors"):
            skipped.append((name, "Booked %s, but Shopify fulfilment failed: %s" % (tracking, d["userErrors"][0]["message"][:100])))
    except Exception as e:  # noqa: BLE001
        skipped.append((name, "Booked %s, but Shopify fulfilment failed: %s" % (tracking, str(e)[:100])))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        tb = traceback.format_exc()
        print(tb, flush=True)
        try:
            send("Tawaana orders, %s: the 11 AM run failed" % fmt_day(NOW),
                 "<p>The daily orders run stopped with an error. Nothing after the step below happened, so check PostEx before the rider comes.</p>"
                 "<pre style='font-size:12px'>%s</pre><p>Log:<br>%s</p>" % (html.escape(tb[-1500:]), "<br>".join(html.escape(x) for x in LOG[-30:])), [])
        except Exception:
            print("Could not send the failure email either.", flush=True)
        sys.exit(1)
