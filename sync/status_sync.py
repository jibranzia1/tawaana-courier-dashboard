"""Tawaana: copy PostEx delivery results into Shopify.

For every fulfilled Shopify order from the last LOOKBACK_DAYS that is not yet marked delivered:
  - PostEx says delivered  -> Shopify fulfillment marked DELIVERED (fulfillmentEventCreate), at PostEx's delivery time
  - PostEx says returned   -> tag "Returned" (and drop "Return in progress")
  - PostEx says returning  -> tag "Return in progress"
  - PostEx still awaiting pickup more than PICKUP_ALERT_HOURS after booking -> tag "Not picked up"
    (the tag is removed again once PostEx picks it up)

It never books, cancels, refunds, restocks or changes payment status.
Needs: SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (or SHOPIFY_TOKEN) with write_fulfillments and write_orders,
and POSTEX_TOKEN. DRY_RUN=1 prints what it would do and changes nothing.
Log lines carry order numbers and statuses only: no names, phones, addresses or amounts (the repo is public).
"""
import datetime as dt
import os
import sys
import time

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "refresh"))
import refresh as R  # noqa: E402  (shopify_token, px_track, px_record, ts, CFG, API_VER)

LOOKBACK_DAYS = 45
PICKUP_ALERT_HOURS = 30
DRY = os.environ.get("DRY_RUN") == "1"
TAG_RETURNING, TAG_RETURNED, TAG_NOPICK = "Return in progress", "Returned", "Not picked up"

Q = """query($q: String!, $after: String) {
  orders(first: 100, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { id name tags cancelledAt
      fulfillments(first: 5) { id status displayStatus deliveredAt createdAt trackingInfo(first: 1) { company number } } }
  }
}"""
EVENT_M = """mutation($e: FulfillmentEventInput!) {
  fulfillmentEventCreate(fulfillmentEvent: $e) { fulfillmentEvent { id status } userErrors { field message } }
}"""
TAGS_ADD = """mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }"""
TAGS_REMOVE = """mutation($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { field message } } }"""


class Shop:
    def __init__(self):
        self.tok = R.shopify_token()
        self.url = "https://%s/admin/api/%s/graphql.json" % (R.CFG["shop"], R.API_VER)

    def gql(self, q, v):
        for i in range(4):
            r = requests.post(self.url, timeout=60, headers={"X-Shopify-Access-Token": self.tok}, json={"query": q, "variables": v})
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(2 + 3 * i)
                continue
            r.raise_for_status()
            j = r.json()
            if j.get("errors"):
                raise RuntimeError("Shopify: %s" % str(j["errors"])[:300])
            return j["data"]
        raise RuntimeError("Shopify kept failing")


def main():
    if not os.environ.get("POSTEX_TOKEN"):
        sys.exit("POSTEX_TOKEN missing")
    sh, px = Shop(), os.environ["POSTEX_TOKEN"]
    since = (R.NOW - dt.timedelta(days=LOOKBACK_DAYS)).date().isoformat()
    orders, after = [], None
    while True:
        d = sh.gql(Q, {"q": "fulfillment_status:shipped created_at:>=%s" % since, "after": after})["orders"]
        orders += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]

    done = dict(delivered=0, returned=0, returning=0, nopick=0, cleared=0, waiting=0, skipped=0, errors=0)
    for o in orders:
        if o.get("cancelledAt"):
            continue
        tags = set(o.get("tags") or [])
        for f in o.get("fulfillments") or []:
            if f.get("status") != "SUCCESS":
                continue
            ti = (f.get("trackingInfo") or [{}])[0] if f.get("trackingInfo") else {}
            num = (ti or {}).get("number")
            if not num or "postex" not in str((ti or {}).get("company") or "postex").lower():
                done["skipped"] += 1
                continue
            if f.get("displayStatus") == "DELIVERED" or f.get("deliveredAt"):
                if tags & {TAG_RETURNING, TAG_NOPICK}:
                    act(sh, "remove", o, [t for t in (TAG_RETURNING, TAG_NOPICK) if t in tags], done, "cleared")
                continue
            try:
                r = R.px_track(px, num)
            except Exception as e:  # one bad parcel must not stop the run
                print("%s: PostEx lookup failed (%s)" % (o["name"], type(e).__name__))
                done["errors"] += 1
                continue
            if not r:
                done["waiting"] += 1
                continue
            st = r["st"]
            if DRY and st != "delivered":
                print("STATUS %s | %s | last scan: %s | moved %s | booked %s | picked %s | attempts %s %s" % (
                    o["name"], st, r.get("last"), (r.get("moved") or "")[:16], (r.get("booked") or "")[:16],
                    (r.get("picked") or "-")[:16], r.get("att") or 0, r.get("why") or ""))
            if st == "delivered":
                when = r.get("delivered") or R.NOW.isoformat()
                ev = {"fulfillmentId": f["id"], "status": "DELIVERED", "happenedAt": when, "message": "PostEx: delivered"}
                if DRY:
                    print("%s: would mark DELIVERED (%s)" % (o["name"], when[:16]))
                else:
                    e = sh.gql(EVENT_M, {"e": ev})["fulfillmentEventCreate"]
                    if e["userErrors"]:
                        print("%s: Shopify refused delivered event: %s" % (o["name"], e["userErrors"][0]["message"]))
                        done["errors"] += 1
                        continue
                    print("%s: marked DELIVERED" % o["name"])
                done["delivered"] += 1
                stale = [t for t in (TAG_RETURNING, TAG_NOPICK) if t in tags]
                if stale:
                    act(sh, "remove", o, stale, done, None)
            elif st == "returned":
                if TAG_RETURNED not in tags:
                    act(sh, "add", o, [TAG_RETURNED], done, "returned")
                stale = [t for t in (TAG_RETURNING, TAG_NOPICK) if t in tags]
                if stale:
                    act(sh, "remove", o, stale, done, None)
            elif st == "returning":
                if TAG_RETURNING not in tags:
                    act(sh, "add", o, [TAG_RETURNING], done, "returning")
            elif st == "awaiting_pickup":
                booked = R.ts(r.get("booked")) or R.ts(f.get("createdAt"))
                if booked and (R.NOW - booked).total_seconds() > PICKUP_ALERT_HOURS * 3600 and TAG_NOPICK not in tags:
                    act(sh, "add", o, [TAG_NOPICK], done, "nopick")
                else:
                    done["waiting"] += 1
            else:
                if TAG_NOPICK in tags:  # picked up now
                    act(sh, "remove", o, [TAG_NOPICK], done, "cleared")
                done["waiting"] += 1
    print("Done%s: %s" % (" (dry run, nothing changed)" if DRY else "", ", ".join("%s %d" % kv for kv in done.items())))
    if done["errors"]:
        sys.exit(1)


def act(sh, kind, o, tags, done, key):
    if DRY:
        print("%s: would %s tag(s) %s" % (o["name"], kind, ", ".join(tags)))
    else:
        m = TAGS_ADD if kind == "add" else TAGS_REMOVE
        res = sh.gql(m, {"id": o["id"], "tags": tags})
        errs = (res.get("tagsAdd") or res.get("tagsRemove") or {}).get("userErrors")
        if errs:
            print("%s: tag %s refused: %s" % (o["name"], kind, errs[0]["message"]))
            done["errors"] += 1
            return
        print("%s: %s tag(s) %s" % (o["name"], "added" if kind == "add" else "removed", ", ".join(tags)))
    if key:
        done[key] += 1


if __name__ == "__main__":
    main()
