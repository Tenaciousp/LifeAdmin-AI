// Concatenated after BillPhotoFields.swift. Foundation only, so this runs on macOS CI and on Linux.
// Every name, number and address below is invented. Never add details from a real bill.
func check(_ actual: [String: String], _ expected: [String: String], _ name: String) {
    for (key, value) in expected where (actual[key] ?? "") != value {
        fatalError("\(name): \(key) expected '\(value)', got '\(actual[key] ?? "missing")'")
    }
}
func check(_ condition: Bool, _ name: String) { guard condition else { fatalError(name) } }

// Two columns share each row, as on a supplier PDF: charges on the left, tariff box on the right.
let gasBill = [
    "1 Sample Street, Sampletown, ZZ1 1ZZ   £1,200.50 a year for electricity",
    "£800.25 a year for gas",
    "On 2 Mar 2026 your previous balance was £20.00 DR",
    "Gas   1 Mar 2026 - 3 Mar 2026   £9.00 DR",
    "Gas   4 Mar 2026 - 31 Mar 2026   £91.00 DR",
    "Direct Debit collection   5 Mar 2026   £140.00 CR",
    "On 1 Apr 2026 your new balance was £20.00 DR   could save £64.00 a year by switching to this.",
    "Gas   Meter point reference   9999999999",
    "Sample Fixed V1 (1st March 2026 - 3rd March 2026)   Product type   Fixed",
    "Gas charges for meter SAMPLE123   Unit rate   5.100p/kWh",
    "Energy used* 150.0 kWh @ 5.100p/kWh £7.65   Price guaranteed until   4 March 2026",
    "Standing charge 3 days @ 30.000p/day £0.90   Early exit fee   None",
    "Gas   Meter point reference   9999999999",
    "Sample Fixed V2 (4th March 2026 - 31st March 2026)   Product type   Fixed",
    "Energy used* 1000.0 kWh @ 7.250p/kWh £72.50   Price guaranteed until   4 March 2027",
    "Standing charge 28 days @ 28.500p/day £7.98   Early exit fee   None",
    "Subtotal of charges before VAT £80.48   Estimated annual usage*   9000 kWh",
    "Total charges for bill £100.00",
    "E.ON Next Energy Limited Registered Office: Sample House",
]
let gas = BillPhotoFields.extract(rows: gasBill)
check(gas, ["provider": "E.ON Next", "fuel": "Gas", "bill_charge": "100.00", "amount": "140.00", "annual_estimate": "800.25",
            "bill_period": "1 Mar 2026 to 31 Mar 2026", "unit_rate": "7.250p/kWh", "standing_charge": "28.500p/day",
            "annual_usage": "9000 kWh", "contract_end_date": "2027-03-04", "exit_fee": "None", "tariff": "Fixed",
            "rate_change": "5.100p/kWh to 7.250p/kWh from 4 Mar 2026", "rates_from": "2026-03-04"], "Gas bill")

let electricityBill = [
    "£1,200.50 a year for electricity", "£800.25 a year for gas",
    "Electricity   Supply number   00 0000 821",
    "Sample Fixed V1 (1st March 2026 - 3rd March 2026)   Product type   Fixed",
    "4.000p/kWh 5.0 kWh £0.20   Price guaranteed until   4 March 2026",
    "25.000p/kWh 20.0 kWh £5.00   Early exit fee   None",
    "Total consumption 25.0kWh @ 20.80p/kWh £5.20   Estimated annual usage   2400 kWh",
    "Standing charge 3 days @ 55.000p/day £1.65   (day)",
    "Estimated annual usage   3500 kWh",
    "(night)",
    "Sample Fixed V2 (4th March 2026 - 31st March 2026)   Product type   Fixed",
    "9.000p/kWh 300.0 kWh £27.00   Price guaranteed until   4 March 2027",
    "35.500p/kWh 180.0 kWh £63.90   Early exit fee   None",
    "Total consumption 480.0kWh @ 18.94p/kWh £90.90   Estimated annual usage   2400 kWh",
    "Standing charge 28 days @ 55.000p/day £15.40   (day)",
    "Estimated annual usage   3500 kWh",
    "(night)",
    "Total charges for bill £113.15",
    "E.ON Next Energy Limited",
]
let electricity = BillPhotoFields.extract(rows: electricityBill)
check(electricity, ["fuel": "Electricity", "amount": "", "bill_charge": "113.15", "annual_estimate": "1200.50",
                    "unit_rate": "9.000p/kWh and 35.500p/kWh", "standing_charge": "55.000p/day",
                    "annual_usage": "2400 kWh day and 3500 kWh night",
                    "rate_change": "4.000p/kWh and 25.000p/kWh to 9.000p/kWh and 35.500p/kWh from 4 Mar 2026"], "Electricity bill")

let dual = BillPhotoFields.extract(rows: Array(gasBill.dropLast(2)) + Array(electricityBill.dropFirst(2).dropLast(2)) + ["Total charges for bill £213.15", "Octopus Energy Limited"])
check(dual, ["provider": "Octopus Energy", "fuel": "Dual fuel", "bill_charge": "213.15", "annual_estimate": "2000.75",
             "unit_rate": "Electricity 9.000p/kWh and 35.500p/kWh; Gas 7.250p/kWh",
             "standing_charge": "Electricity 55.000p/day; Gas 28.500p/day"], "Dual fuel bill")

// Scanned text often loses spaces.
check(BillPhotoFields.extract(rows: ["Direct Debit collection 5Mar 2026 £140.00 CR", "Energy used 10.0 kWh @ 7.250p/kWh £0.73"]),
      ["amount": "140.00", "unit_rate": ""], "Rates need a dated section; the payment does not")
// Conflicts and private details never become values.
check(BillPhotoFields.extract(rows: gasBill + ["Direct Debit collection 20 Mar 2026 £99.00 CR", "Total charges for bill £101.00", "British Gas Trading Limited"]),
      ["amount": "", "bill_charge": "", "provider": ""], "Conflicting values stay blank")
check(!gas.values.contains { $0.contains("Sample") || $0.contains("9999") || $0.contains("ZZ1") }, "No address, meter or tariff name leaves the reader")
check(BillPhotoFields.extract("Provider: Sky\nMonthly price: £89.00") == ["provider": "Sky", "amount": "89.00", "contract_end_date": "", "one_off_fee": ""], "Other bills keep the original four fields")
check(BillPhotoFields.extract("Sky\nTotal charges for bill £50.00")["bill_charge"] == nil, "Energy rules apply to energy bills only")

// A long file with pages of terms still reads; the limit stays well above a real bill.
let terms = Array(repeating: String(repeating: "x", count: 99), count: 300)
check(BillPhotoFields.extract(rows: gasBill + terms)["bill_charge"] == "100.00", "Pages of terms do not hide the bill")
check(BillPhotoFields.extract(rows: gasBill + terms + terms)["bill_charge"] == nil, "Text stays bounded")
// Scanned lines keep their own layout for other bills, even when two columns share a row.
check(BillPhotoFields.extract(rows: ["Provider: Sky  Monthly price: £89.00"], lines: ["Provider: Sky", "Monthly price: £89.00"]),
      ["provider": "Sky", "amount": "89.00"], "Other bills read line by line")

// Scanner boxes: same baseline joins left to right, a slight photo tilt is corrected, separate lines stay apart.
func box(_ text: String, _ x: Double, _ y: Double, slope: Double = 0) -> BillTextBox { BillTextBox(text: text, x: x, y: y + slope * x, height: 20, slope: slope) }
for slope in [0.0, 0.04] {
    let rows = BillPhotoFields.rows([box("£9.00 DR", 700, 100, slope: slope), box("Gas", 80, 101, slope: slope), box("1 Mar 2026 - 3 Mar 2026", 300, 99, slope: slope), box("Next line", 80, 130, slope: slope)])
    check(rows == ["Gas  1 Mar 2026 - 3 Mar 2026  £9.00 DR", "Next line"], "Row grouping at slope \(slope): \(rows)")
}
print("Energy bill field checks passed with invented bills.")
