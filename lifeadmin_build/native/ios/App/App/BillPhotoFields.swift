import Foundation

// Only these candidates cross the bridge. Raw OCR, addresses and references stay local.
enum BillPhotoFields {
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
        return String(format: "%.2f", locale: Locale(identifier: "en_GB"), number)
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
