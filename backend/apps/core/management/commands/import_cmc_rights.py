"""CMC user rights at go-live (SYS-05): CMC's per-screen rights (opr) as app roles, plus per-user extras.

CMC keeps one row per user and screen (opr.user_name, menu_code) with ticks: u_right (may open it), add, edit, purge
(delete), cancel, and find / list / back / next / return (moving around; covered by "view" in the app). The app gives
rights by role (Django groups) and per user (direct permissions). This command:

1. turns each user's CMC screens into app permissions with the table SCREENS below (a CMC screen -> the app models
   it works on, plus special rights such as authorising). A ticked screen gives view_<model>; add gives add_ (and
   post_ where the app posts separately), edit change_, purge delete_, cancel cancel_. Rights the app does not have
   are skipped; CMC screens with no app equivalent (excise, CRM, maintenance ...) are listed, not mapped.
2. groups users whose sets are the same into one role, named "CMC: <users>";
3. with --max-extra N, a user whose set is another role's set plus at most N rights gets that role and the extra
   rights directly on the user (shown on the Users screen), instead of a role of their own;
4. prints every role, its users, and how it differs from the largest role, for review.

Nothing is written without --apply. With --apply the roles are made (or their rights replaced) and given to the
app users load_cmc_users made from CMC's user codes (cmc-<name>): their roles become exactly the CMC ones and their
direct rights the extras. Users stay inactive: switching them on stays a decision for the administrator.

Reads opr.tsv (tab-separated, header row optional) from --dir, exported from the company's CMC database (EM25):

  SELECT user_name, menu_code, CAST(ISNULL(u_right,0) AS int), CAST(ISNULL([add],0) AS int),
         CAST(ISNULL(edit,0) AS int), CAST(ISNULL(purge,0) AS int), CAST(ISNULL(cancel,0) AS int)
  FROM opr ORDER BY user_name, menu_code

  python manage.py import_cmc_rights --dir <folder>              (review)
  python manage.py import_cmc_rights --dir <folder> --max-extra 5 --apply
"""

import os
from collections import Counter, defaultdict

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

# CMC screen -> (models it works on, extra rights given when the screen is ticked). Models are "app.model".
SCREENS = {
    # masters
    "S1009": (["masters.item"], []), "S1024": (["masters.item"], []),
    "S1061": (["masters.item"], ["masters.approve_item"]),
    "S1070": (["masters.hsn"], []), "S1084": (["masters.hsn"], []), "S1001": (["masters.uom"], []),
    "S1027": (["core.numberseries"], []), "S1002": (["masters.plant"], []),
    "S1003": (["masters.location", "masters.rack"], []),
    "S1004": (["masters.transporter"], []), "S1021": (["masters.transporter"], []), "S1005": (["masters.vehicle"], []),
    "S1014": (["masters.party", "accounts.ledgeraccount"], []), "S1013": (["accounts.accountgroup"], []),
    "S1018": (["masters.party"], ["masters.approve_party"]), "S1030": (["masters.party"], ["masters.approve_party"]),
    "S1063": (["masters.party"], ["masters.approve_party"]), "S1080": (["masters.partycategory"], []),
    "S1017": (["production.bom"], []), "S1025": (["production.bom"], []), "S1060": (["production.bom"], ["production.approve_bom"]),
    "S1034": (["production.machine"], []), "S1020": (["production.operator"], []), "S1019": (["production.reason"], []),
    "S1041": (["production.inspectionplan"], []), "S1062": (["production.inspectionplan"], []),
    "S1074": (["production.inspectionplan"], ["production.approve_inspectionplan"]),
    "S5020": (["masters.partyitem"], []), "S5029": (["masters.partyitem"], []), "S9006": (["masters.partyitem"], []),
    # gate and stores
    "S3002": (["gate.gateentry"], []),
    "S3013": (["gate.jobworkreceipt"], []), "S3052": (["gate.jobworkreceipt"], []),
    "S3012": (["gate.jobworkreceipt"], ["gate.authorise_jobworkreceipt"]),
    "S3014": (["gate.jobworkreceipt"], []), "S3015": (["gate.jobworkreceipt"], []), "S3016": (["gate.jobworkreceipt"], []),
    "S3017": (["gate.jobworkreceipt"], []), "S3026": (["gate.jobworkreceipt"], []), "S3036": (["gate.jobworkreceipt"], []),
    "S3038": (["inventory.stockmovement"], []), "S3018": (["inventory.stockmovement"], []),
    "S3028": (["inventory.stockmovement"], []), "S3029": (["inventory.stockmovement"], []),
    "S3044": (["inventory.stockmovement"], []), "S3046": (["inventory.stockmovement"], []),
    "S3054": (["inventory.stockmovement"], []), "S3065": (["inventory.stockmovement"], []),
    "S3019": (["inventory.stockissue"], []), "S3069": (["inventory.stockissue"], []),
    "S3020": (["inventory.itemmerge"], []), "S9010": (["inventory.itemmerge"], []), "S9009": (["inventory.itemmerge"], []),
    "S3003": (["purchase.materialreceipt"], ["purchase.authorise_materialreceipt"]),
    "S3009": (["purchase.materialreceipt"], []), "S3011": (["purchase.materialreceipt"], []),
    "S3035": (["purchase.materialreceipt"], []), "S1505": (["purchase.materialreceipt"], []),
    "S3004": (["purchase.incominginspection"], []), "S1501": (["purchase.incominginspection"], []),
    # purchase
    "S2001": (["purchase.indent"], []), "S2025": (["purchase.indent"], []),
    "S2006": (["purchase.purchaseorder"], []), "S2029": (["purchase.purchaseorder"], []),
    "S2008": (["purchase.purchaseorder"], []), "S2011": (["purchase.purchaseorder"], []),
    "S2007": (["purchase.purchaseorder"], ["purchase.authorise_purchaseorder"]),
    "S2009": (["purchase.purchaseorder"], ["purchase.authorise_purchaseorder"]),
    "S2021": (["purchase.purchaseorder"], ["purchase.authorise_purchaseorder"]),
    # production and quality
    "S4001": (["production.workorder"], []), "S4009": (["production.workorder"], []),
    "S4018": (["production.workorder"], ["production.approve_workorder"]),
    "S4004": (["production.productionentry"], []), "S4007": (["production.productionentry"], []),
    "S4025": (["production.productionentry"], []),
    "S1510": (["production.inspection"], []), "S1511": (["production.inspection"], []),
    "S1523": (["production.inspection"], ["production.decide_inspection"]),
    # sales and despatch
    "S5049": (["sales.customerorder"], []), "S5001": (["sales.customerorder"], []), "S1206": (["sales.customerorder"], []),
    "S5027": (["sales.customerorder"], []), "S5002": (["sales.customerorder"], []),
    "S5018": (["sales.customerorder"], ["sales.authorise_customerorder"]),
    "S5033": (["despatch.monthlyschedule"], []), "S5004": (["despatch.deliveryinstruction"], []),
    "S5005": (["despatch.deliveryinstruction"], []), "S5032": (["despatch.deliveryinstruction"], []),
    "S5016": (["despatch.packinglist"], []), "S5051": (["despatch.packinglist"], []),
    "S5045": (["sales.salesinvoice"], []), "S5046": (["sales.salesinvoice"], []), "S5008": (["sales.salesinvoice"], []),
    "S5025": (["sales.salesinvoice"], []), "S5052": (["sales.salesinvoice"], []),
    "S5013": (["sales.salesinvoice"], ["gst.view_ewaybill"]),
    "S5011": (["sales.salesinvoice"], []), "S5047": (["sales.salesinvoice"], []), "S7012": (["sales.salesinvoice"], []),
    "S7065": (["sales.salesinvoice"], []),
    "S5050": (["gate.nrgpchallan"], []), "S5017": (["gate.nrgpchallan"], []), "S5019": (["gate.nrgpchallan"], []),
    "S7020": (["sales.salesnote"], []), "S7055": (["sales.salesnote"], []),
    "S7023": (["sales.salesnote"], []), "S7060": (["sales.salesnote"], []),
    # accounts
    "S7002": (["accounts.accountvoucher"], []), "S7003": (["accounts.accountvoucher"], []),
    "S7004": (["accounts.accountvoucher"], []), "S7056": (["accounts.accountvoucher"], []),
    "S7057": (["accounts.accountvoucher"], []), "S7058": (["accounts.accountvoucher"], []),
    "S7006": (["accounts.voucher"], []), "S7007": (["accounts.voucher"], []), "S7008": (["accounts.voucher"], []),
    "S7009": (["accounts.voucher"], []), "S7010": (["accounts.voucher"], []), "S7015": (["accounts.voucher"], []),
    "S7016": (["accounts.voucher"], []), "S7022": (["accounts.voucher"], []),
    "S7013": (["accounts.openitem"], []), "S7046": (["accounts.openitem"], []), "S7063": (["accounts.openitem"], []),
    "S7061": (["accounts.adjustment"], []), "S7067": (["accounts.adjustment"], []),
    "S7001": (["purchase.purchasebill"], []), "S7048": (["purchase.purchasebill"], []), "S7011": (["purchase.purchasebill"], []),
    "S7066": (["purchase.purchasebill"], []), "S7049": (["purchase.purchasereturn"], []),
    "S7054": (["purchase.purchasereturn"], []),
    # system
    "S8014": (["core.financialyear"], []), "S9032": ([], ["core.view_auditlog"]), "S9027": (["auth.user"], []),
}
# Models where adding a document in CMC also posts it: "add" also gives the post_ right.
POSTS = {"sales.salesinvoice", "sales.salesnote", "gate.nrgpchallan", "inventory.stockissue", "inventory.itemmerge",
         "production.productionentry", "purchase.purchasebill", "purchase.purchasereturn", "accounts.accountvoucher"}


def screen_perms(code, opened, add, edit, purge, cancel):
    """'app.codename' rights for one opr row."""
    if not opened or code not in SCREENS:
        return set()
    models, extra = SCREENS[code]
    out = set(extra)
    for label in models:
        app, model = label.split(".")
        out.add(f"{app}.view_{model}")
        if add:
            out.add(f"{app}.add_{model}")
            if label in POSTS:
                out.add(f"{app}.post_{model}")
        if edit:
            out.add(f"{app}.change_{model}")
        if purge:
            out.add(f"{app}.delete_{model}")
        if cancel:
            out.add(f"{app}.cancel_{model}")
    return out


def read_opr(path):
    """{user_name: {menu_code: (u_right, add, edit, purge, cancel)}}."""
    rows = defaultdict(dict)
    with open(path, encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            cells = [c.strip() for c in raw.rstrip("\r\n").split("\t")]
            if len(cells) < 7 or not cells[1] or cells[1].lower() == "menu_code" or set(cells[0]) == {"-"}:
                continue
            flags = tuple(c == "1" for c in cells[2:7])
            rows[cells[0]][cells[1].upper()] = flags
    return rows


def plan_roles(user_sets, max_extra=0):
    """[(role_name, perms, [(user, extras)])]: users with the same rights share a role; with max_extra, a user whose
    rights are another role's plus at most max_extra more joins that role and keeps the extras directly."""
    by_set = defaultdict(list)
    for user, perms in user_sets.items():
        by_set[frozenset(perms)].append(user)
    groups = sorted(by_set.items(), key=lambda kv: (-len(kv[1]), -len(kv[0]), sorted(kv[1])))
    roles = [[perms, [(u, frozenset()) for u in sorted(users)]] for perms, users in groups]
    if max_extra:
        for role in list(roles):
            perms, members = role
            hosts = [r for r in roles if r is not role and r[0] < perms and len(perms - r[0]) <= max_extra]
            if hosts:
                host = max(hosts, key=lambda r: (len(r[0]), len(r[1])))
                host[1].extend((u, (perms - host[0]) | own) for u, own in members)
                roles.remove(role)
    out = []
    for perms, members in roles:
        names = ", ".join(sorted(u for u, _ in members))
        out.append((f"CMC: {names}"[:150], set(perms), sorted(members)))
    return out


class Command(BaseCommand):
    help = "Turn CMC per-screen rights (opr) into app roles and per-user extras for the cmc-* users. Writes only with --apply."

    def add_arguments(self, parser):
        parser.add_argument("--dir", required=True)
        parser.add_argument("--max-extra", type=int, default=0,
                            help="Fold a user into a role that has all but this many of their rights (extras go on the user)")
        parser.add_argument("--apply", action="store_true", help="Make the roles and give them to the cmc-* users")

    def handle(self, *args, **opts):
        path = os.path.join(opts["dir"], "opr.tsv")
        if not os.path.exists(path):
            raise CommandError(f"Missing {path}")
        opr = read_opr(path)
        known = {f"{app}.{code}" for app, code in Permission.objects.values_list("content_type__app_label", "codename")}
        unmapped, missing = Counter(), Counter()
        user_sets = {}
        for user, screens in sorted(opr.items()):
            perms = set()
            for code, flags in screens.items():
                if not flags[0]:
                    continue
                if code.startswith("S") and code not in SCREENS:
                    unmapped[code] += 1
                for p in screen_perms(code, *flags):
                    if p in known:
                        perms.add(p)
                    else:
                        missing[p] += 1
            user_sets[user] = perms
        roles = plan_roles(user_sets, opts["max_extra"])
        biggest = max((r[1] for r in roles), key=len, default=set())
        w = self.stdout.write
        w(f"CMC users: {len(opr)}; roles: {len(roles)}")
        for name, perms, members in roles:
            w(f"\n{name}  ({len(perms)} rights)")
            for user, extras in members:
                w(f"  user {user} -> cmc-{user.lower()}" + (f"  + {len(extras)} of their own: {', '.join(sorted(extras))}" if extras else ""))
            if perms != biggest:
                fewer = sorted(biggest - perms)
                more = sorted(perms - biggest)
                w(f"  vs the largest role: {len(fewer)} fewer" + (f", {len(more)} more: {', '.join(more)}" if more else ""))
        w(f"\nCMC screens ticked with no app equivalent: {len(unmapped)} ({', '.join(sorted(unmapped)[:40])}{' ...' if len(unmapped) > 40 else ''})")
        if missing:
            w(f"Rights the app does not have (skipped): {', '.join(sorted(missing))}")
        if not opts["apply"]:
            w("\nReview only: nothing written. Run again with --apply to make the roles.")
            return
        self._apply(roles)

    @transaction.atomic
    def _apply(self, roles):
        users = {u.username: u for u in get_user_model().objects.filter(username__startswith="cmc-")}
        lookup = {f"{p.content_type.app_label}.{p.codename}": p for p in Permission.objects.select_related("content_type")}
        stats = Counter()
        for name, perms, members in roles:
            group, made = Group.objects.get_or_create(name=name)
            stats["roles made" if made else "roles updated"] += 1
            group.permissions.set([lookup[p] for p in perms])
            for user_name, extras in members:
                user = users.get(f"cmc-{user_name.lower()}")
                if user is None:
                    stats["CMC users without an app user (run load_cmc_users first)"] += 1
                    self.stdout.write(f"  no app user cmc-{user_name.lower()}")
                    continue
                user.groups.set([group])
                user.user_permissions.set([lookup[p] for p in extras])
                stats["users given their role"] += 1
                stats["users with rights of their own"] += bool(extras)
        for key in sorted(stats):
            self.stdout.write(f"{key}: {stats[key]}")
        self.stdout.write("Done.")
