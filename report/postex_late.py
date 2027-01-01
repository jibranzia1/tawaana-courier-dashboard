"""Tawaana: daily late-parcel report for PostEx.

Reads every parcel shipped in the last LOOKBACK_DAYS (tracking numbers from Shopify, read-only; status from PostEx), and lists:
  - Late: picked up, not delivered, and past the promise. Promise = pickup scan + 2 working days for cities near
    Gujranwala (incl. Lahore) or 4 working days for Karachi and everywhere else. Sundays are not working days.
  - Not picked up: booked before today and still without a pickup scan.
Emails the list (HTML table + CSV) from info@tawaana.com to the PostEx contact, cc the owner.
The report has tracking numbers, order numbers, cities, dates and scan text only: no customer names or phones.

Secrets: POSTEX_TOKEN, POSTEX_REPORT_TO (the PostEx contact's email, kept out of this public repo), ZOHO_MAIL_PASSWORD (Zoho app-specific password for info@tawaana.com).
DRY_RUN=1 sends a TEST copy to the owner only. Logs print counts, never parcel details (the repo is public).
"""
import csv
import datetime as dt
import html
import io
import json
import os
import smtplib
import sys
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "refresh"))
import refresh as R  # noqa: E402

CFG = json.load(open(os.path.join(HERE, "config.json")))
DRY = os.environ.get("DRY_RUN") == "1"
OPEN = ("in_transit", "returning", "awaiting_pickup")


def rows():
    tok = os.environ["POSTEX_TOKEN"]
    since = (R.NOW - dt.timedelta(days=CFG["lookback_days"])).date().isoformat()
    # PostEx's get-all-order returns nothing for this account, so tracking numbers come from Shopify
    # (read-only) and PostEx's list, and every open one is tracked one by one.
    shop = [o for o in R.order_rows(R.shopify_orders(since)) if o["tracking"] and not o["cancelled"]]
    listed = R.px_list(tok, since)
    first = {t: R.px_record(d) for t, d in listed.items()}
    todo = sorted({o["tracking"] for o in shop if not o.get("f_dl")} | {t for t, r in first.items() if r["st"] in OPEN})
    print("Parcels checked: %d (Shopify %d, PostEx list %d)" % (len(todo), len(shop), len(listed)))
    with ThreadPoolExecutor(8) as ex:
        full = dict(zip(todo, ex.map(lambda t: R.px_track(tok, t), todo)))
    full = {t: r for t, r in full.items() if r}
    near = set(R.CFG["near_cities"])
    late, nopick = [], []
    today = R.NOW.date()
    for t in todo:
        r = full.get(t) or first.get(t)
        if not r:
            continue
        if r["st"] not in OPEN:
            continue
        city = R.ALIAS.get(R.norm_city(r.get("pcity")), R.norm_city(r.get("pcity")))
        g = "near" if city in near else "far"
        pk = R.ts(r.get("picked"))
        row = dict(t=t, o=r.get("ref") or "", city=(city or "").title(), booked=r.get("booked") or "", picked=r.get("picked") or "",
                   last=r.get("last") or r.get("raw") or "", moved=r.get("moved") or "", st=r["st"], wd=R.promise_days(g))
        if not pk:
            bk = R.ts(r.get("booked"))
            if bk and bk.date() < today:
                row["waiting"] = R.workdays_between(bk, R.NOW)
                nopick.append(row)
            continue
        due = R.add_workdays(pk, R.promise_days(g))
        if R.NOW > due:
            row.update(due=R.iso(due), over=R.workdays_between(due, R.NOW))
            late.append(row)
    late.sort(key=lambda x: (-x["over"], x["due"]))
    nopick.sort(key=lambda x: x["booked"])
    return late, nopick


def table(head, data):
    th = "".join('<th style="text-align:left;padding:6px 10px;border-bottom:2px solid #333;font:600 13px Arial">%s</th>' % html.escape(h) for h in head)
    tr = "".join("<tr>%s</tr>" % "".join('<td style="padding:6px 10px;border-bottom:1px solid #ddd;font:13px Arial">%s</td>' % html.escape(str(c)) for c in row) for row in data)
    return '<table style="border-collapse:collapse;margin:8px 0 18px">%s%s</table>' % ("<tr>%s</tr>" % th, tr)


def build(late, nopick):
    d = R.NOW.strftime("%d %b %Y")
    subj = "%sTawaana late parcels, %s: %d late, %d not picked up" % ("TEST: " if DRY else "", d, len(late), len(nopick))
    LH = ["Tracking", "Order", "City", "Picked up", "Due by", "Working days late", "Last scan", "Last moved"]
    L = [[x["t"], x["o"], x["city"], x["picked"], x["due"], x["over"], x["last"], x["moved"]] for x in late]
    NH = ["Tracking", "Order", "City", "Booked", "Working days waiting", "Last scan"]
    N = [[x["t"], x["o"], x["city"], x["booked"], x["waiting"], x["last"]] for x in nopick]
    body = ["<p style=\"font:14px Arial\">Assalam o Alaikum %s,</p>" % html.escape(CFG["to_name"]),
            "<p style=\"font:14px Arial\">Please find Tawaana's late parcels as of %s PKT. Our delivery promise counts from your pickup scan: "
            "2 working days for Gujranwala, Lahore and nearby cities, 4 working days for Karachi and other cities (Sundays not counted). "
            "Please push these for delivery today and share an update on each.</p>" % R.NOW.strftime("%d %b %Y, %H:%M")]
    body.append("<h3 style=\"font:600 15px Arial\">Late: %d parcel%s</h3>" % (len(L), "" if len(L) == 1 else "s"))
    body.append(table(LH, L) if L else "<p style=\"font:14px Arial\">None.</p>")
    body.append("<h3 style=\"font:600 15px Arial\">Booked but not picked up: %d</h3>" % len(N))
    body.append(table(NH, N) if N else "<p style=\"font:14px Arial\">None.</p>")
    body.append("<p style=\"font:14px Arial\">The same list is attached as a CSV.<br>Thank you,<br>Team Tawaana</p>")
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Section"] + LH)
    for r in L:
        w.writerow(["Late"] + r)
    w.writerow([])
    w.writerow(["Section"] + NH)
    for r in N:
        w.writerow(["Not picked up"] + r)
    return subj, "".join(body), buf.getvalue()


def send(subj, body, csvtext):
    m = EmailMessage()
    m["Subject"], m["From"] = subj, "Tawaana <%s>" % CFG["from"]
    to = os.environ.get("POSTEX_REPORT_TO", "").strip()
    if not DRY and not to:
        sys.exit("POSTEX_REPORT_TO is not set")
    m["To"] = CFG["cc"] if DRY else to
    if not DRY:
        m["Cc"] = CFG["cc"]
    m.set_content("Tawaana late parcels. Please open this email in HTML or see the attached CSV.")
    m.add_alternative(body, subtype="html")
    m.add_attachment(csvtext.encode(), maintype="text", subtype="csv", filename="tawaana-late-parcels-%s.csv" % R.NOW.strftime("%Y-%m-%d"))
    pw = os.environ.get("ZOHO_MAIL_PASSWORD", "").strip()
    if not pw:
        sys.exit("ZOHO_MAIL_PASSWORD is not set: add the Zoho app password for %s as a repository secret" % CFG["from"])
    with smtplib.SMTP_SSL(CFG["smtp_host"], 465, timeout=60) as s:
        s.login(CFG["from"], pw)
        s.send_message(m)


def main():
    if R.NOW.weekday() == 6 and os.environ.get("FORCE") != "1":
        print("Sunday: no report.")
        return
    late, nopick = rows()
    print("Late: %d, not picked up: %d%s" % (len(late), len(nopick), " (test run)" if DRY else ""))
    if not late and not nopick and not DRY:
        print("Nothing late: no email sent.")
        return
    send(*build(late, nopick))
    print("Email sent%s." % (" to the owner only" if DRY else ""))


if __name__ == "__main__":
    main()
