from django.contrib import admin

from .models import DeliveryInstruction, MonthlySchedule, PackingList

admin.site.register([MonthlySchedule, DeliveryInstruction, PackingList])
