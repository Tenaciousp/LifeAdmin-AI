// Concatenated after BillPhotoFields.swift and executed on the macOS CI runner.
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
print("Bill photo field checks and real Vision recognition passed for the full fixture and two distinct synthetic pages; no OCR text logged.")
