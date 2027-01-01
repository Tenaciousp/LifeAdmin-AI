// Concatenated after BillPhotoFields.swift and BillTextReader.swift, then executed on the macOS CI runner.
import AppKit
import ImageIO
import UniformTypeIdentifiers
import Vision

func require(_ condition: @autoclosure () -> Bool, _ description: String) {
    guard condition() else { fatalError(description) }
}
let fixture = """
Provider: Sky
Monthly price: £89.00
Contract end date: 31 January 2027
One-off fee: £20.00
Account reference: SYNTHETIC-PRIVATE-12345
Address: SYNTHETIC PRIVATE ADDRESS
"""
let expected = ["provider":"Sky", "amount":"89.00", "contract_end_date":"2027-01-31", "one_off_fee":"20.00"]
require(BillPhotoFields.extract(fixture) == expected, "Explicit bill fields")
for ambiguous in ["Monthly price: £89 or £99", "Monthly price: £89\nMonthly price: £99", "Total £89", "Monthly price: $89", "Monthly price: £-89"] {
    require(BillPhotoFields.extract(ambiguous)["amount"] == "", "Reject ambiguous price")
}
require(BillPhotoFields.extract("Contract end date: 31 February 2027")["contract_end_date"] == "", "Reject impossible date")
require(BillPhotoFields.extract("Contract end date: 01/02/2027")["contract_end_date"] == "", "Do not infer numeric date")
require(BillPhotoFields.extract("Sky\nMonthly cost: £89 per month")["provider"] == "Sky", "Exact provider heading")
require(BillPhotoFields.extract("PRIVATE ADDRESS\nAccount reference: ABC123").values.allSatisfy({ $0.isEmpty }), "No identifiers guessed as provider")
require(BillPhotoFields.extract(String(repeating: "x", count: 20001)).values.allSatisfy({ $0.isEmpty }), "Bound raw text")
func recognizeAndWrite(_ text: String, expectedFields: [String:String], filename: String, captureYear: Int? = nil) throws {
    let size = NSSize(width: 900, height: 560)
    let image = NSImage(size: size)
    image.lockFocus()
    NSColor.white.setFill()
    NSRect(origin: .zero, size: size).fill()
    let attributes: [NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize: 26), .foregroundColor:NSColor.black]
    (text as NSString).draw(in: NSRect(x:35,y:50,width:830,height:460), withAttributes:attributes)
    image.unlockFocus()
    var rect = NSRect(origin:.zero,size:size)
    guard let cgImage = image.cgImage(forProposedRect:&rect,context:nil,hints:nil) else { fatalError("Generate synthetic image") }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-GB"]
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage:cgImage,options:[:]).perform([request])
    let recognized = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n")
    require(BillPhotoFields.extract(recognized) == expectedFields, "Real Vision extracts the expected synthetic bill fields for \(filename)")
    let folder = ProcessInfo.processInfo.environment["RUNNER_TEMP"] ?? NSTemporaryDirectory()
    let url = URL(fileURLWithPath:folder).appendingPathComponent(filename)
    if let year = captureYear {
        let stamp = "\(year):06:15 12:00:00"
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { fatalError("Create dated bill fixture") }
        CGImageDestinationAddImage(dest, cgImage, [kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: stamp, kCGImagePropertyExifDateTimeDigitized: stamp]] as CFDictionary)
        require(CGImageDestinationFinalize(dest), "Write dated bill fixture")
    } else {
        try NSBitmapImageRep(cgImage:cgImage).representation(using:.png,properties:[:])!.write(to:url)
    }
}
try recognizeAndWrite(fixture, expectedFields:expected, filename:"homeadmin-synthetic-bill.png")
let pageOne = """
Provider: Sky
Monthly price: £89.00
Total due: £109.00
"""
let pageOneExpected = ["provider":"Sky", "amount":"89.00", "contract_end_date":"", "one_off_fee":""]
require(BillPhotoFields.extract(pageOne) == pageOneExpected, "First synthetic page has only the provider and monthly amount")
try recognizeAndWrite(pageOne, expectedFields:pageOneExpected, filename:"homeadmin-synthetic-bill-page-1.jpg", captureYear:1991)
let pageTwo = """
Provider: Sky
Monthly price: £89.00
Contract end date: 31 March 2027
One-off fee: £15.00
"""
let pageTwoExpected = ["provider":"Sky", "amount":"89.00", "contract_end_date":"2027-03-31", "one_off_fee":"15.00"]
require(BillPhotoFields.extract(pageTwo) == pageTwoExpected, "Second synthetic page contains the missing date and fee")
try recognizeAndWrite(pageTwo, expectedFields:pageTwoExpected, filename:"homeadmin-synthetic-bill-page-2.jpg", captureYear:1992)

// A two-column energy bill with invented figures, read as an image, as a PDF, and as a PDF that needs a password.
let energyRows: [(String, String)] = [
    ("Gas", "Meter point reference 0000000000"),
    ("Sample Fixed V2 (4th March 2026 - 31st March 2026)", "Product type Fixed"),
    ("Energy used 800.0 kWh @ 7.250p/kWh", "Price guaranteed until 4 March 2027"),
    ("Standing charge 28 days @ 28.500p/day", "Early exit fee None"),
    ("Total charges for bill £100.00", "Estimated annual usage 9000 kWh"),
    ("Direct Debit collection 5 Mar 2026 £140.00 CR", "£800.25 a year for gas"),
    ("E.ON Next Energy Limited", ""),
]
let energyExpected = ["provider":"E.ON Next", "fuel":"Gas", "amount":"140.00", "bill_charge":"100.00", "annual_estimate":"800.25", "unit_rate":"7.250p/kWh",
                      "standing_charge":"28.500p/day", "annual_usage":"9000 kWh", "contract_end_date":"2027-03-04"]
func drawEnergyBill(_ context: CGContext, in page: CGRect) {
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    NSColor.white.setFill()
    page.fill()
    let attributes: [NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize: 11), .foregroundColor:NSColor.black]
    for (index, row) in energyRows.enumerated() {
        let y = page.height - 80 - CGFloat(index) * 30
        (row.0 as NSString).draw(at: NSPoint(x: 40, y: y), withAttributes: attributes)
        (row.1 as NSString).draw(at: NSPoint(x: 350, y: y), withAttributes: attributes)
    }
    NSGraphicsContext.restoreGraphicsState()
}
func requireEnergy(_ result: BillTextReader.Result, _ name: String) {
    guard case .recognized(let fields) = result else { fatalError("\(name) must be readable") }
    for (key, value) in energyExpected { require(fields[key] == value, "\(name): \(key) expected \(value), got \(fields[key] ?? "missing")") }
}
var a4 = CGRect(x: 0, y: 0, width: 595, height: 842)
let energyImage = CGContext(data:nil,width:Int(a4.width)*4,height:Int(a4.height)*4,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
energyImage.scaleBy(x: 4, y: 4)
drawEnergyBill(energyImage, in: a4)
requireEnergy(BillTextReader.read(image: energyImage.makeImage()!), "Energy bill photo")
func writeEnergyPDF(_ name: String, options: CFDictionary? = nil) -> URL {
    let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(name)
    guard let pdf = CGContext(url as CFURL, mediaBox: &a4, options) else { fatalError("Create synthetic PDF") }
    pdf.beginPDFPage(nil)
    drawEnergyBill(pdf, in: a4)
    pdf.endPDFPage()
    pdf.closePDF()
    return url
}
requireEnergy(BillTextReader.read(pdf: writeEnergyPDF("homeadmin-synthetic-energy.pdf")), "Energy bill PDF")
let lockedOptions = [kCGPDFContextUserPassword: "synthetic", kCGPDFContextOwnerPassword: "synthetic"] as CFDictionary
guard case .locked = BillTextReader.read(pdf: writeEnergyPDF("homeadmin-synthetic-locked.pdf", options: lockedOptions)) else { fatalError("A PDF with a password must be reported as locked") }
guard case .unreadable = BillTextReader.read(pdf: URL(fileURLWithPath: "/nonexistent.pdf")) else { fatalError("A missing PDF must be unreadable") }
print("Bill photo field checks and real Vision recognition passed for the full fixture and two distinct synthetic pages; no OCR text logged.")
