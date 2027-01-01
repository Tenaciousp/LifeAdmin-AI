import Foundation

// One piece of scanned text. x and y are in pixels from the top left; slope is the tilt of the text line.
struct BillTextBox {
    let text: String
    let x: Double
    let y: Double
    let height: Double
    let slope: Double
}

// Only these candidates cross the bridge. Raw OCR, addresses and references stay local.
enum BillPhotoFields {
    /// Rebuilds the printed rows, so a label and the figure beside it can be read together.
    static func rows(_ boxes: [BillTextBox]) -> [String] {
        let slopes = boxes.map(\.slope).sorted()
        let tilt = slopes.isEmpty ? 0 : slopes[slopes.count / 2]
        let level = boxes.map { (box: $0, y: $0.y - tilt * $0.x) }.sorted { $0.y < $1.y }
        var rows: [(y: Double, boxes: [BillTextBox])] = []
        for item in level {
            if let last = rows.last, abs(item.y - last.y) < 0.5 * min(item.box.height, last.boxes[0].height) {
                rows[rows.count - 1].boxes.append(item.box)
            } else { rows.append((item.y, [item.box])) }
        }
        return rows.map { $0.boxes.sorted { $0.x < $1.x }.map(\.text).joined(separator: "  ") }
    }

    /// Reads printed rows in page order. Energy bills add more fields; other bills keep the original four.
    /// Scanned text also passes its separate lines, because a label can share a row with another column.
    static func extract(rows: [String], lines: [String]? = nil) -> [String: String] {
        let base = extract((lines ?? rows).joined(separator: "\n"))
        guard rows.reduce(0, { $0 + $1.count + 1 }) <= 60000, let energy = energyFields(rows) else { return base }
        return base.merging(energy) { original, found in original.isEmpty ? found : original }
    }

    private struct Tariff {
        let fuel: String
        let start: String
        let end: String
        var rates: [String] = []
        var standing = ""
    }

    private static func energyFields(_ rows: [String]) -> [String: String]? {
        let text = rows.joined(separator: "\n")
        guard text.range(of: #"p/kWh|a year for (?:gas|electricity)"#, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        let day = #"([0-9]{1,2})(?:st|nd|rd|th)?\s*([A-Za-z]{3,9})\s*(20[0-9]{2})"#
        let pounds = #"£\s*([0-9][0-9,]*\.[0-9]{2})"#
        var fuel = ""
        var tariffs: [Tariff] = []
        var charged: [(fuel: String, start: String, end: String)] = []
        var payments: [String] = [], totals: [String] = [], priceEnds: [String] = [], exitFees: [String] = [], types: [String] = []
        var estimates: [String: [String]] = [:]
        var usage: [String: [(label: String, value: String)]] = [:]
        for (index, row) in rows.enumerated() {
            if let found = groups(row, #"\b(gas|electricity)\b\s+(?:meter point reference|supply number|charges for meter)"#) { fuel = found[0].capitalized }
            if let found = groups(row, #"^(gas|electricity)\s+"# + day + #"\s*-\s*"# + day + #"\s+£"#) {
                let start = iso(Array(found[1...3])), end = iso(Array(found[4...6]))
                if !start.isEmpty, !end.isEmpty { charged.append((found[0].capitalized, start, end)) }
            }
            if !fuel.isEmpty, let found = groups(row, #"\("# + day + #"\s*-\s*"# + day + #"\)"#) {
                let start = iso(Array(found[0...2])), end = iso(Array(found[3...5]))
                if !start.isEmpty, !end.isEmpty { tariffs.append(Tariff(fuel: fuel, start: start, end: end)) }
            }
            // The "total consumption" rate is an average across rates, not a price.
            if let last = tariffs.indices.last, row.range(of: "total consumption", options: .caseInsensitive) == nil,
               let found = groups(row, #"^([0-9]{1,3}\.[0-9]{1,4})\s*p/kWh\s+[0-9]"#) ?? groups(row, #"kWh\s*@\s*([0-9]{1,3}\.[0-9]{1,4})\s*p/kWh"#) {
                tariffs[last].rates.append(found[0] + "p/kWh")
            }
            if let last = tariffs.indices.last, let found = groups(row, #"days?\s*@\s*([0-9]{1,3}\.[0-9]{1,4})\s*p/day"#) { tariffs[last].standing = found[0] + "p/day" }
            if let found = groups(row, #"direct debit (?:collection|payment)\s+"# + day + #"\s+"# + pounds) { payments.append(pence(found[3])) }
            if let found = groups(row, #"total charges for (?:this )?bill\s+"# + pounds) { totals.append(pence(found[0])) }
            if let found = groups(row, pounds + #"\s*a year for (gas|electricity)"#) { estimates[found[1].capitalized, default: []].append(pence(found[0])) }
            if let found = groups(row, #"price guaranteed until\s+"# + day) { priceEnds.append(iso(found)) }
            if let found = groups(row, #"exit fee\s+(none|£\s*[0-9]+(?:\.[0-9]{2})?)"#) { exitFees.append(found[0].lowercased() == "none" ? "None" : found[0]) }
            if let found = groups(row, #"product type\s+(fixed|variable|standard variable|tracker)\b"#) { types.append(found[0].lowercased()) }
            if !fuel.isEmpty, let found = groups(row, #"estimated annual usage\*?\s+([0-9][0-9,]*)\s*kWh"#) {
                var label = ""
                for next in rows[(index + 1)...].prefix(2) {
                    if next.range(of: "estimated annual usage", options: .caseInsensitive) != nil { break }
                    if let period = groups(next, #"\((day|night)\)"#) { label = " " + period[0].lowercased(); break }
                }
                usage[fuel, default: []].append((label, found[0].replacingOccurrences(of: ",", with: "")))
            }
        }
        let fuels = ["Electricity", "Gas"].filter { name in charged.contains { $0.fuel == name } || tariffs.contains { $0.fuel == name } }
        var result: [String: String] = [:]
        func put(_ key: String, _ value: String) { if !value.isEmpty { result[key] = value } }
        func perFuel(_ value: (String) -> String) -> String {
            let found = fuels.map { (fuel: $0, value: value($0)) }.filter { !$0.value.isEmpty }
            return fuels.count > 1 ? found.map { $0.fuel + " " + $0.value }.joined(separator: "; ") : found.first?.value ?? ""
        }
        func current(_ name: String) -> Tariff? { tariffs.filter { $0.fuel == name && !$0.rates.isEmpty }.max { $0.start < $1.start } }

        put("provider", supplier(text))
        put("fuel", fuels.count > 1 ? "Dual fuel" : fuels.first ?? "")
        put("amount", agreed(payments))
        put("bill_charge", agreed(totals))
        let yearly = fuels.map { agreed(estimates[$0] ?? []) }
        if !yearly.isEmpty, !yearly.contains("") { put("annual_estimate", String(format: "%.2f", yearly.compactMap(Double.init).reduce(0, +))) }
        let starts = charged.map(\.start) + tariffs.map(\.start), ends = charged.map(\.end) + tariffs.map(\.end)
        if let first = starts.min(), let last = ends.max() { put("bill_period", readable(first) + " to " + readable(last)) }
        put("unit_rate", perFuel { unique(current($0)?.rates ?? []).joined(separator: " and ") })
        put("standing_charge", perFuel { current($0)?.standing ?? "" })
        put("rates_from", fuels.compactMap { current($0)?.start }.max() ?? "")
        put("rate_change", perFuel { name in
            guard let now = current(name),
                  let before = tariffs.filter({ $0.fuel == name && !$0.rates.isEmpty && $0.start < now.start }).max(by: { $0.start < $1.start }),
                  unique(before.rates) != unique(now.rates) else { return "" }
            return unique(before.rates).joined(separator: " and ") + " to " + unique(now.rates).joined(separator: " and ") + " from " + readable(now.start)
        })
        put("annual_usage", perFuel { name in
            var parts: [String] = []
            for label in ["", " day", " night"] {
                let values = (usage[name] ?? []).filter { $0.label == label }.map(\.value)
                if values.isEmpty { continue }
                if agreed(values).isEmpty { return "" }
                parts.append(values[0] + " kWh" + label)
            }
            return parts.joined(separator: " and ")
        })
        put("contract_end_date", priceEnds.contains("") ? "" : priceEnds.max() ?? "")
        put("exit_fee", agreed(exitFees))
        put("tariff", ["fixed": "Fixed", "variable": "Standard variable", "standard variable": "Standard variable", "tracker": "Tracker"][agreed(types)] ?? "")
        return result
    }

    // Registered company names printed on the bill. Two different suppliers leave the field blank.
    private static func supplier(_ text: String) -> String {
        let names = [("E.ON Next", #"E\.?\s?ON\s+Next\s+Energy"#), ("Octopus Energy", #"Octopus\s+Energy"#), ("British Gas", #"British\s+Gas(?:\s+Trading)?"#),
                     ("EDF Energy", #"EDF\s+Energy(?:\s+Customers)?"#), ("OVO Energy", #"OVO\s+Energy"#), ("ScottishPower", #"Scottish\s?Power(?:\s+Energy\s+Retail)?"#)]
        let found = names.filter { text.range(of: #"\b"# + $0.1 + #"\s+(?:Limited|Ltd|plc)\b"#, options: [.regularExpression, .caseInsensitive]) != nil }
        return found.count == 1 ? found[0].0 : ""
    }
    private static func agreed(_ values: [String]) -> String {
        guard let first = values.first, values.allSatisfy({ $0 == first }) else { return "" }
        return first
    }
    private static func unique(_ values: [String]) -> [String] {
        values.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }
    private static func pence(_ value: String) -> String { money(value.replacingOccurrences(of: ",", with: "")) }
    private static func iso(_ parts: [String]) -> String {
        date(parts[0].drop { $0 == "0" } + " " + parts[1] + " " + parts[2])
    }
    private static func readable(_ iso: String) -> String {
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        return "\(parts[2]) \(months[parts[1] - 1]) \(parts[0])"
    }
    private static func groups(_ line: String, _ pattern: String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else { return nil }
        return (1..<match.numberOfRanges).map { Range(match.range(at: $0), in: line).map { String(line[$0]) } ?? "" }
    }

    static func extract(_ text: String) -> [String: String] {
        let empty = ["provider": "", "amount": "", "contract_end_date": "", "one_off_fee": ""]
        guard text.count <= 20000 else { return empty }
        let lines = text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }
        var candidates: [String: [String]] = [:]
        func add(_ key: String, _ value: String) { candidates[key, default: []].append(value) }
        for line in lines {
            // Require an explicit label and currency; never guess a monthly price from a total.
            if let value = capture(line, #"^(?:provider|supplier)\s*:\s*(.+)$"#) {
                add("provider", safeProvider(value))
            }
            if let value = capture(line, #"^(?:your )?(?:monthly price|monthly amount|monthly payment|monthly direct debit|monthly cost)\s*(?::|is)?\s+(.+)$"#) {
                let gbp = capture(value, #"^£\s*([0-9]+(?:\.[0-9]{1,2})?)\s*(?:per month|a month|/month|/ month|/mo)?$"#)
                add("amount", money(gbp ?? ""))
            }
            if let value = capture(line, #"^(?:contract end date|contract ends|minimum term ends|minimum term end date)\s*:?\s*(.+)$"#) {
                add("contract_end_date", date(value))
            }
            if let value = capture(line, #"^(?:one-off fee|one off fee|setup fee|installation fee)\s*:?\s*£\s*([0-9]+(?:\.[0-9]{1,2})?)$"#) {
                add("one_off_fee", money(value))
            }
        }
        // Exact brand headings only. Do not treat an arbitrary first line as a provider.
        if candidates["provider"] == nil {
            let brands = ["British Gas", "Octopus Energy", "EDF Energy", "E.ON Next", "ScottishPower", "OVO Energy", "Sky", "BT", "EE", "Virgin Media", "TalkTalk", "Vodafone", "Three", "O2", "Plusnet", "NOW", "Netflix", "Spotify", "United Utilities", "Severn Trent", "Thames Water"]
            for line in lines.prefix(12) {
                if let brand = brands.first(where: { $0.caseInsensitiveCompare(line) == .orderedSame }) { add("provider", brand) }
            }
        }
        var result = empty
        for key in empty.keys {
            let values = candidates[key] ?? []
            if let first = values.first, !first.isEmpty, values.allSatisfy({ $0 == first }) { result[key] = first }
        }
        return result
    }

    private static func capture(_ line: String, _ pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
              let range = Range(match.range(at: 1), in: line) else { return nil }
        return String(line[range]).trimmingCharacters(in: .whitespaces)
    }
    private static func safeProvider(_ value: String) -> String {
        guard value.range(of: #"^[A-Za-z][A-Za-z0-9 &.'()-]{1,79}$"#, options: .regularExpression) != nil,
              value.range(of: "account|reference|password|address|email", options: [.regularExpression, .caseInsensitive]) == nil else { return "" }
        return value
    }
    private static func money(_ value: String) -> String {
        guard value.range(of: #"^(?:0|[1-9][0-9]{0,6})(?:\.[0-9]{1,2})?$"#, options: .regularExpression) != nil,
              let number = Double(value) else { return "" }
        return String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), number)
    }
    private static func date(_ value: String) -> String {
        let output = DateFormatter()
        output.calendar = Calendar(identifier: .gregorian)
        output.locale = Locale(identifier: "en_GB")
        output.timeZone = TimeZone(secondsFromGMT: 0)
        output.dateFormat = "yyyy-MM-dd"
        for format in ["yyyy-MM-dd", "d MMMM yyyy", "d MMM yyyy"] {
            let parser = DateFormatter()
            parser.calendar = output.calendar
            parser.locale = output.locale
            parser.timeZone = output.timeZone
            parser.isLenient = false
            parser.dateFormat = format
            if let parsed = parser.date(from: value), parser.string(from: parsed).caseInsensitiveCompare(value) == .orderedSame {
                let iso = output.string(from: parsed)
                if iso.hasPrefix("20") { return iso }
            }
        }
        return ""
    }
}
