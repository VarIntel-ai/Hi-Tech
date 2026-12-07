from django.contrib import admin

from .models import Bom, Inspection, InspectionPlan, Machine, Operator, ProductionEntry, Reason, Shift, WorkOrder

admin.site.register([Machine, Operator, Shift, Reason, Bom, InspectionPlan, WorkOrder, ProductionEntry, Inspection])
