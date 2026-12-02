#!/usr/bin/env python3
"""Renders the 20 test documents of test/fixtures/corpus (JPEG) and corpus.json.

Every document is one page of text (an invoice, a contract, a lab report, a boarding pass, an error
screenshot, ...). Four of them are rendered as rough scans (skewed, blurred, noisy, grey paper), the
others as clean pages. Three are PDF files (see PDF below), the others JPEG. The images are committed, so this runs only to change a document.
Needs rsvg-convert and ffmpeg. Run: python3 scripts/make-test-corpus.py
"""
import json, os, shutil, subprocess, tempfile
from xml.sax.saxutils import escape

OUT = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "corpus")

# These documents are PDF files, not images: "vector" is a page of vector text, "scan" is a rough scan
# as the only content of the page (an image in a PDF, no text layer).
PDF = {"invoice-design": "vector", "contract-lease": "vector", "lab-report": "scan"}

# id, issue summary, kind (page = A4 text page, screen = wide error screenshot), rough scan?, lines
DOCS = [
    ("invoice-hosting", "See attached", "page", True, [
        "INVOICE", "Invoice No. 2026-0417", "Date: 14 October 2026", "",
        "Bill to: Northwind Logistics Ltd, 18 Harbour Street, Dublin", "",
        "Description Qty Amount",
        "Cloud hosting, monthly plan 1 480.00 USD",
        "Premium support, 24x7 1 620.00 USD",
        "Payment gateway integration 1 150.00 USD", "",
        "Total amount due: 1250.00 USD",
        "Payment is due within 30 days of the invoice date.",
        "Bank transfer reference: INV-2026-0417"]),
    ("invoice-design", "Design invoice", "page", False, [
        "INVOICE", "Invoice No. 2026-0388", "Date: 2 September 2026", "",
        "Bill to: Bluebird Coffee Roasters, 7 Mill Lane, Cork", "",
        "Description Qty Amount",
        "Logo and brand identity design 1 900.00 EUR",
        "Landing page design, five screens 1 1400.00 EUR",
        "Social media templates 12 25.00 EUR", "",
        "Total amount due: 2600.00 EUR",
        "Payment is due within 14 days. Thank you for your business."]),
    ("invoice-catering", "Catering for the team event", "page", False, [
        "CATERING INVOICE", "Invoice No. C-9921", "Event: Annual team lunch, 21 June 2026", "",
        "Hot buffet for 40 guests 40 18.50 EUR",
        "Vegetarian platters 10 12.00 EUR",
        "Soft drinks and coffee 1 160.00 EUR",
        "Service staff, 4 hours 2 90.00 EUR", "",
        "Total: 1180.00 EUR including VAT", "Please pay by bank transfer within 7 days."]),
    ("contract-maintenance", "Maintenance agreement", "page", False, [
        "SERVICE AGREEMENT", "",
        "This Service Agreement is made between the Supplier and the Customer.",
        "1. The Supplier shall provide software maintenance services.",
        "2. The Customer shall pay the fees set out in Schedule A.",
        "3. Either party may terminate this agreement with 60 days written notice.",
        "4. All confidential information must be protected by both parties.",
        "5. This agreement is governed by the laws of Ireland.", "",
        "Signed on behalf of the Supplier: ______________________",
        "Signed on behalf of the Customer: ______________________"]),
    ("contract-lease", "Office lease", "page", False, [
        "OFFICE LEASE AGREEMENT", "",
        "Landlord: Harbour Properties Ltd. Tenant: Northwind Logistics Ltd.",
        "Premises: Suite 4, 18 Harbour Street, Dublin, floor area 120 square metres.",
        "Term: three years starting 1 January 2027.",
        "Monthly rent: 3200 EUR, payable on the first day of each month.",
        "Security deposit: 6400 EUR, refunded within 30 days after the lease ends.",
        "The tenant may not sublet the premises without written consent.", "",
        "Signed: ______________________ Date: ______________"]),
    ("nda", "NDA for the partner", "page", False, [
        "NON-DISCLOSURE AGREEMENT", "",
        "The parties wish to exchange confidential information about a possible partnership.",
        "1. Confidential information means any technical or business data marked as confidential.",
        "2. The receiving party shall not disclose confidential information to third parties.",
        "3. The obligations of confidentiality last for five years after the date of signing.",
        "4. This agreement does not grant any license to the disclosed information.", "",
        "Disclosing party: ______________________",
        "Receiving party: ______________________"]),
    ("job-offer", "Offer for the new developer", "page", False, [
        "OFFER OF EMPLOYMENT", "",
        "Dear Ms. Alvarez,",
        "We are pleased to offer you the position of Senior Software Engineer.",
        "Your annual gross salary will be 78000 EUR, paid monthly.",
        "Your start date will be Monday, 4 January 2027.",
        "You are entitled to 25 days of paid annual leave and a probation period of six months.", "",
        "Please sign and return this letter by 15 December 2026.",
        "Sincerely, Human Resources"]),
    ("resume", "Candidate CV", "page", False, [
        "MARIA ALVAREZ", "Senior Software Engineer", "",
        "Experience",
        "2021-2026  Lead developer, Fintech Labs, Madrid",
        "2017-2021  Backend developer, CloudWorks, Barcelona", "",
        "Skills: Java, TypeScript, Kubernetes, PostgreSQL, distributed systems",
        "Education: MSc Computer Science, University of Valencia, 2017",
        "Languages: Spanish, English, French"]),
    ("lab-report", "Lab results for the check-up", "page", False, [
        "LABORATORY REPORT", "Patient: John Miller   Date: 3 November 2026", "",
        "Test Result Reference range",
        "Hemoglobin 14.2 g/dL 13.0 - 17.0",
        "Total cholesterol 5.9 mmol/L below 5.2",
        "LDL cholesterol 3.8 mmol/L below 3.0",
        "Fasting glucose 5.1 mmol/L 3.9 - 5.6", "",
        "Comment: cholesterol is slightly elevated, a follow-up in six months is advised."]),
    ("prescription", "Prescription", "page", False, [
        "PRESCRIPTION", "Dr. Helen Brooks, General Practice", "Patient: John Miller", "",
        "Amoxicillin 500 mg, one capsule three times a day for seven days.",
        "Ibuprofen 400 mg, one tablet when needed, maximum three per day.", "",
        "Take the capsules with food. Do not drink alcohol during the treatment.",
        "Date: 12 November 2026"]),
    ("boarding-pass", "Trip to Dublin", "page", True, [
        "BOARDING PASS", "",
        "Passenger: ALVAREZ / MARIA",
        "Flight: EI 3281   From: Madrid (MAD)   To: Dublin (DUB)",
        "Date: 12 December 2026   Departure: 07:45",
        "Gate: B14   Seat: 12A   Boarding time: 07:10", "",
        "Please be at the gate 20 minutes before departure."]),
    ("hotel-booking", "Hotel for the conference", "page", False, [
        "BOOKING CONFIRMATION", "Hotel Atlantic, 22 Quay Street, Dublin", "",
        "Guest: Maria Alvarez",
        "Check-in: 12 December 2026   Check-out: 15 December 2026",
        "Room: double room with breakfast, 3 nights", "",
        "Price per night: 140 EUR   Total: 420 EUR",
        "Free cancellation until 10 December 2026."]),
    ("bank-statement", "Statement for the audit", "page", False, [
        "ACCOUNT STATEMENT", "Account: IE29 AIBK 9311 5212 3456 78   Period: October 2026", "",
        "Opening balance 12450.00 EUR",
        "03 Oct  Salary payment            + 3200.00",
        "07 Oct  Office rent               - 3200.00",
        "15 Oct  Card payment, supermarket -   64.20",
        "28 Oct  Transfer to savings       -  500.00", "",
        "Closing balance 11885.80 EUR"]),
    ("utility-bill", "Electricity bill", "page", True, [
        "ELECTRICITY BILL", "Customer: Harbour Properties Ltd.   Account 48-221-007", "",
        "Billing period: 1 September to 30 September 2026",
        "Electricity used: 1840 kWh at 0.28 EUR per kWh",
        "Standing charge: 24.00 EUR", "",
        "Amount due: 539.20 EUR",
        "Please pay by 20 October 2026 to avoid a late fee."]),
    ("insurance-policy", "Car insurance renewal", "page", False, [
        "MOTOR INSURANCE POLICY", "Policy number: MI-77-40219", "",
        "Insured: John Miller   Vehicle: Toyota Corolla, 2021",
        "Cover: comprehensive, including windscreen and theft",
        "Excess: 250 EUR   Annual premium: 640 EUR",
        "Policy period: 1 February 2027 to 31 January 2028", "",
        "Claims: call 1800 555 010, available 24 hours a day."]),
    ("receipt-grocery", "Receipt", "page", False, [
        "FRESH MARKET", "Receipt No. 55012   14 November 2026", "",
        "Bread 2.40", "Milk 1.80", "Apples 3.20", "Cheese 5.60", "Orange juice 2.90", "",
        "TOTAL 15.90 EUR", "Paid by card. Thank you for shopping with us."]),
    ("error-502", "Site is down", "screen", True, [
        "502 Bad Gateway", "",
        "nginx/1.24.0", "",
        "The server received an invalid response from the upstream server.",
        "Request ID: 7f3a9c12   Time: 2026-11-18 09:42:17"]),
    ("error-stacktrace", "Checkout crashes", "screen", False, [
        "Unhandled exception in checkout service", "",
        "java.lang.NullPointerException: Cannot invoke Payment.getAmount()",
        "    at com.acme.checkout.PaymentService.charge(PaymentService.java:88)",
        "    at com.acme.checkout.OrderController.submit(OrderController.java:41)",
        "    at org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:883)"]),
    ("error-timeout", "Reports do not load", "screen", False, [
        "Connection timed out", "",
        "Could not connect to the database server at db-primary.internal:5432",
        "The operation timed out after 30000 ms. Retry later or contact the administrator.",
        "Error code: DB_CONNECT_TIMEOUT"]),
    ("meeting-minutes", "Budget meeting notes", "page", False, [
        "MEETING MINUTES", "Q4 budget review, 5 November 2026", "",
        "Attendees: Maria, John, Helen, Peter", "",
        "1. The marketing budget is increased by 10 percent for the new campaign.",
        "2. The cloud infrastructure costs must be reduced by the end of the quarter.",
        "3. Peter will prepare the hiring plan for the support team.", "",
        "Action items: Maria sends the revised budget on Friday."]),
]


def svg(kind, lines):
    if kind == "screen":
        w, h, size, step, x, y0 = 1600, 700, 38, 62, 80, 150
        font = "Courier New, monospace"
    else:
        w, h, size, step, x, y0 = 1240, 1754, 32, 52, 100, 170
        font = "Times New Roman, serif"
    body = ""
    for i, line in enumerate(lines):
        big = i == 0
        body += (f'<text x="{x}" y="{y0 + i * step}" font-family="{font}" '
                 f'font-size="{size + (22 if big else 0)}" font-weight="{700 if big else 400}" '
                 f'fill="#111" xml:space="preserve">{escape(line)}</text>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}">'
            f'<rect width="{w}" height="{h}" fill="#fff"/>{body}</svg>')


def run(*cmd):
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    os.makedirs(OUT, exist_ok=True)
    tmp = tempfile.mkdtemp()
    manifest = []
    for n, (doc_id, summary, kind, rough, lines) in enumerate(DOCS, start=1):
        src, png, jpg = (os.path.join(tmp, f"{doc_id}.{e}") for e in ("svg", "png", "jpg"))
        with open(src, "w") as f:
            f.write(svg(kind, lines))
        run("rsvg-convert", src, "-o", png)
        kind_of_pdf = PDF.get(doc_id)
        if kind_of_pdf == "scan":
            rough = True
        if rough:  # skewed, blurred, noisy, grey paper
            run("ffmpeg", "-y", "-i", png, "-vf",
                "rotate=1.8*PI/180:fillcolor=0xdddddd:ow=iw:oh=ih,gblur=sigma=1.2,noise=alls=16:allf=t,"
                "eq=contrast=0.88:brightness=-0.05", "-q:v", "10", jpg)
        else:
            run("ffmpeg", "-y", "-i", png, "-q:v", "4", jpg)
        if kind_of_pdf == "vector":
            file = f"{doc_id}.pdf"
            run("rsvg-convert", "-f", "pdf", src, "-o", os.path.join(OUT, file))
        elif kind_of_pdf == "scan":
            file = f"{doc_id}.pdf"
            wrapper = os.path.join(tmp, f"{doc_id}-image.svg")
            with open(wrapper, "w") as f:
                f.write('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
                        'width="1240" height="1754"><image xlink:href="%s.jpg" width="1240" height="1754"/></svg>' % doc_id)
            run("rsvg-convert", "-f", "pdf", wrapper, "-o", os.path.join(OUT, file))
        else:
            file = f"{doc_id}.jpg"
            shutil.copy(jpg, os.path.join(OUT, file))
        manifest.append({"id": doc_id, "file": file, "issueKey": f"KEY-{n}", "summary": summary,
                         "kind": kind, "roughScan": rough, "text": "\n".join(lines)})
    with open(os.path.join(OUT, "corpus.json"), "w") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"{len(manifest)} documents in {os.path.normpath(OUT)}")


if __name__ == "__main__":
    main()
