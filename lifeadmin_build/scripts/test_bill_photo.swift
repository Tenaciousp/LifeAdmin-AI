// Concatenated after BillPhotoFields.swift and executed on the macOS CI runner.
import AppKit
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
let size = NSSize(width: 1600, height: 1000)
let image = NSImage(size: size)
image.lockFocus()
NSColor.white.setFill()
NSRect(origin: .zero, size: size).fill()
let attributes: [NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize:42), .foregroundColor:NSColor.black]
(fixture as NSString).draw(in: NSRect(x:60,y:100,width:1480,height:800), withAttributes:attributes)
image.unlockFocus()
var rect = NSRect(origin:.zero,size:size)
guard let cgImage = image.cgImage(forProposedRect:&rect,context:nil,hints:nil) else { fatalError("Generate synthetic image") }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-GB"]
request.usesLanguageCorrection = true
try VNImageRequestHandler(cgImage:cgImage,options:[:]).perform([request])
let recognized = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n")
require(BillPhotoFields.extract(recognized) == expected, "Real Vision recognizes synthetic bill image and extracts safe fields")
let png = NSBitmapImageRep(cgImage:cgImage).representation(using:.png,properties:[:])!
let folder = ProcessInfo.processInfo.environment["RUNNER_TEMP"] ?? NSTemporaryDirectory()
try png.write(to:URL(fileURLWithPath:folder).appendingPathComponent("homeadmin-synthetic-bill.png"))
print("Bill photo field checks and real Vision synthetic image recognition passed; no OCR text logged.")
