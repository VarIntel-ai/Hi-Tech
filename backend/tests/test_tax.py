from decimal import Decimal as D

from django.core.exceptions import ValidationError
from django.test import SimpleTestCase

from apps.core.validators import gstin_check_char, validate_gstin
from apps.sales import tax
from apps.sales.words import rupees_in_words


class TaxTests(SimpleTestCase):
    def test_supply_kind(self):
        self.assertEqual(tax.supply_kind("06", "06", "B2B"), tax.INTRA)
        self.assertEqual(tax.supply_kind("06", "09", "B2B"), tax.INTER)
        self.assertEqual(tax.supply_kind("06", "06", "SEZWP"), tax.INTER)
        self.assertEqual(tax.supply_kind("06", "24", "SEZWOP"), tax.NIL)
        self.assertEqual(tax.supply_kind("06", "96", "EXPWOP"), tax.NIL)

    def test_intra_state_splits_cgst_sgst(self):
        out = tax.compute_line(tax.LineIn(D("10"), D("145"), D("18"), D("2")), tax.INTRA)
        self.assertEqual(out.discount_amount, D("29.00"))
        self.assertEqual(out.taxable_value, D("1421.00"))
        self.assertEqual(out.cgst_amount, D("127.89"))
        self.assertEqual(out.sgst_amount, D("127.89"))
        self.assertEqual(out.igst_amount, D("0"))
        self.assertEqual(out.line_total, D("1676.78"))

    def test_inter_state_igst(self):
        out = tax.compute_line(tax.LineIn(D("3"), D("312.50"), D("18")), tax.INTER)
        self.assertEqual(out.igst_amount, D("168.75"))
        self.assertEqual(out.cgst_amount + out.sgst_amount, D("0"))

    def test_nil_supply_has_no_tax(self):
        out = tax.compute_line(tax.LineIn(D("3"), D("100"), D("18"), cess_rate=D("1")), tax.NIL)
        self.assertEqual(out.line_total, D("300.00"))

    def test_document_freight_tcs_and_round_off(self):
        lines = [tax.LineIn(D("10"), D("145"), D("18")), tax.LineIn(D("100"), D("4.2"), D("12"))]
        t = tax.compute_document(lines, tax.INTRA, freight=D("250"), tcs_rate=D("0.1"))
        self.assertEqual(t.freight_rate, D("18"))
        self.assertEqual(t.freight_tax, D("45.00"))
        self.assertEqual(t.taxable_value, D("2120.00"))  # 1450 + 420 + 250
        self.assertEqual(t.cgst_amount, D("178.20"))  # 130.50 + 25.20 + 22.50
        self.assertEqual(t.tcs_amount, D("2.48"))  # 0.1% of 2476.40
        self.assertEqual(t.grand_total, D("2479"))
        self.assertEqual(t.round_off, D("0.12"))

    def test_without_round_off(self):
        t = tax.compute_document([tax.LineIn(D("1"), D("10.10"), D("18"))], tax.INTER, round_off=False)
        self.assertEqual(t.grand_total, D("11.92"))
        self.assertEqual(t.round_off, D("0"))


class WordsTests(SimpleTestCase):
    def test_indian_numbering(self):
        self.assertEqual(rupees_in_words(D("2479")), "Rupees Two Thousand Four Hundred Seventy Nine Only")
        self.assertEqual(
            rupees_in_words(D("12345678.50")),
            "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only",
        )
        self.assertEqual(rupees_in_words(D("0")), "Rupees Zero Only")


class GstinTests(SimpleTestCase):
    def test_valid_and_invalid(self):
        valid = "06AABCH1234K1Z" + gstin_check_char("06AABCH1234K1Z")
        validate_gstin(valid)
        wrong = valid[:-1] + ("0" if valid[-1] != "0" else "1")
        with self.assertRaises(ValidationError):
            validate_gstin(wrong)
        with self.assertRaises(ValidationError):
            validate_gstin("06AABCH1234K1Q5")
