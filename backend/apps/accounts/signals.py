from django.db.models.signals import post_save
from django.dispatch import receiver

from apps.core.models import Company
from apps.masters.models import Party

from .setup import ensure_company_ledgers, ensure_party_ledger


@receiver(post_save, sender=Company)
def company_created(sender, instance, created, **kwargs):
    if created:
        ensure_company_ledgers(instance)


@receiver(post_save, sender=Party)
def party_saved(sender, instance, **kwargs):
    ensure_party_ledger(instance)
